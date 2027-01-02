import {
  getEvmNetworkConfigs,
  getNearNetworkConfig,
  getSolanaNetworkConfig
} from '@/config/networks'
import { SIGNING_ACCOUNT_INDEX } from '@/config/wallet'
import { parseZcashAddress } from '@/core/address-book/address-book'
import { supportsEvmPrivateExecution } from '@/core/chains/evm'
import {
  getEvmExecutionCapabilities,
  requiresSigningInteraction
} from '@/core/chains/evm/execution-capability'
import { getBitcoinChainId } from '@/core/chains/registry'
import { isAccountNetworkEnabled } from '@/core/wallet/account-network-selection'
import { readActiveStorageV2Snapshot } from '@/core/keyring/application/active-storage-v2-snapshot'
import type { KeyDomainId } from '@/core/keyring/domain'
import type { PreparedSigningCommand, SigningCommandId, SigningResult } from '@/core/keyring/ports'
import type { OneClickViewer } from '@/core/transactions/one-click-order'
import { isRetryableWalletRpcError } from '@/core/zcash/wallet-rpc-errors'
import type { ZcashWalletCore } from '@/infrastructure/zcash/wallet-core'
import { detectBitcoinAddressType } from '@/infrastructure/chains/bitcoin/bitcoin-transaction-model'
import { findEvmIdentityContext } from '@/infrastructure/chains/evm/evm-account-identity'
import { BitcoinMultichainSigningClient } from '@/infrastructure/keyring/multichain/bitcoin-signing-client'
import { EvmMultichainSigningClient } from '@/infrastructure/keyring/multichain/evm-signing-client'
import { NearMultichainSigningClient } from '@/infrastructure/keyring/multichain/near-signing-client'
import { SolanaMultichainSigningClient } from '@/infrastructure/keyring/multichain/solana-signing-client'
import { IndexedDbStorageV2Repository } from '@/infrastructure/persistence/repositories'
import { DEFAULT_NETWORK } from '@/infrastructure/chains/runtime-network'
import {
  readWalletMetadata,
  withUndeletedWalletAccountMetadata
} from '@/lib/wallet-metadata-storage'
import { credentialSession } from '../../wallet/credential-session'
import { createNearSigner } from '../../chains/native/native-signing'
import { getAccountExecutionCapabilities } from '@/core/wallet/execution-capability'
import { nearFundingSource } from '@/core/accounts/confidential-identity'
import { createEvmMessageExecution } from '../../chains/evm/evm-signing'
import { EvmMessageExecution } from '@/infrastructure/keyring/evm-message-signing'
import { ChromeTaskPeaStore } from '../../task/task-pea'
import {
  readZcashOneClickRuntime,
  readZcashOneClickSync
} from '../../chains/zcash/zcash-one-click-access'
import type {
  OneClickAccount,
  OneClickTokenScope
} from '@/services/clients/near-intents/one-click/status-client'
import {
  OneClickUnsupportedWalletError,
  type OneClickChallenge
} from '@/services/clients/near-intents/one-click/status-api'
import { chooseConfidentialOneClickViewer } from '@/services/clients/crosschain-dex/protocol'
import { loadConfidentialViewerChoice } from '../../confidential/confidential-viewer-choice'
import type { AccountData, FundingSource, WalletItem } from '@/types/wallet'

const NEAR_IMPLICIT_ACCOUNT = /^[0-9a-f]{64}$/

export function nearOneClickSigningAccount({
  mainAccountId,
  peaAddress,
  walletAddress
}: {
  readonly mainAccountId: string
  readonly peaAddress: string
  readonly walletAddress: string
}): 'main' | 'incognito' | null {
  if (walletAddress === mainAccountId) return 'main'
  if (
    peaAddress.toLowerCase() === mainAccountId.toLowerCase() ||
    !NEAR_IMPLICIT_ACCOUNT.test(peaAddress) ||
    !NEAR_IMPLICIT_ACCOUNT.test(walletAddress) ||
    peaAddress.toLowerCase() !== walletAddress.toLowerCase()
  ) {
    return null
  }
  return 'incognito'
}

const storage = new IndexedDbStorageV2Repository()
const evmSigner = new EvmMultichainSigningClient({ credentials: credentialSession })
const messages = createEvmMessageExecution(evmSigner)
const nearSigner = new NearMultichainSigningClient({ credentials: credentialSession })
const solanaSigner = new SolanaMultichainSigningClient({ credentials: credentialSession })
const bitcoinSigner = new BitcoinMultichainSigningClient({ credentials: credentialSession })

export async function loadOneClickWallet(scope: OneClickAccount) {
  const snapshot = await readWalletMetadata()
  if (snapshot?.state.currentNetwork !== scope.network) return null
  const wallet = snapshot.state.wallets.find(candidate => candidate.id === scope.walletId)
  const account = wallet?.accounts.find(candidate => candidate.id === scope.accountId)
  return wallet && account ? { wallet, account } : null
}

export async function hasOneClickWalletAccount(scope: OneClickAccount): Promise<boolean> {
  if (scope.network !== DEFAULT_NETWORK) return false
  if (await loadOneClickWallet(scope)) return true
  return withUndeletedWalletAccountMetadata(
    scope.walletId,
    scope.accountId,
    scope.network,
    async () => {
      const snapshot = await readActiveStorageV2Snapshot(storage)
      return Boolean(
        snapshot?.keyDomains.some(wallet => wallet.id === scope.walletId) &&
        snapshot.accounts.some(
          account => account.id === scope.accountId && account.keyDomainId === scope.walletId
        )
      )
    }
  )
}

function zcashP2pkh(address: string, scope: OneClickAccount): boolean {
  try {
    return parseZcashAddress(address, scope.network).scheme === 'zcash-transparent-p2pkh'
  } catch {
    return false
  }
}

function canSignZcashOneClick(
  wallet: WalletItem,
  account: AccountData,
  network: OneClickAccount['network']
): boolean {
  return (
    getAccountExecutionCapabilities(undefined, wallet.keySource ?? 'software').zcash
      .messageSigning &&
    !wallet.privateKeyScope &&
    isAccountNetworkEnabled(account, network, 'zcash')
  )
}

async function restoreZcashOneClickCore(scope: OneClickAccount): Promise<ZcashWalletCore | null> {
  const runtime = readZcashOneClickRuntime()
  const ready = runtime.getReadyAccountCore(scope.walletId, scope.accountId)
  if (ready) return ready
  if (!(await credentialSession.bindZcashCredential(scope.walletId))) return null
  if (!(await runtime.restoreFromCredentialSession(scope.walletId, scope.accountId))) return null
  const restored = runtime.getReadyAccountCore(scope.walletId, scope.accountId)
  if (restored) return restored
  const core = await runtime.getWalletCore(scope.walletId, scope.accountId)
  return core.isReady() ? core : null
}

async function runZcashOneClickIdentity<T>(
  scope: OneClickAccount,
  operation: (core: ZcashWalletCore) => Promise<T>,
  timeoutMs?: number
): Promise<T> {
  const { walletId, accountId } = scope
  await credentialSession.getCredentialBinding(walletId)
  const runtime = readZcashOneClickRuntime()
  const core = runtime.getReadyAccountCore(walletId, accountId)
  if (core) return operation(core)

  return readZcashOneClickSync().withTxSyncPause(
    walletId,
    async () => {
      await credentialSession.getCredentialBinding(walletId)
      const restored = await restoreZcashOneClickCore(scope)
      if (!restored) throw new Error('Zcash 1Click signer is unavailable')
      return operation(restored)
    },
    timeoutMs
  )
}

export async function resolveZcashOneClickViewer(
  scope: OneClickAccount,
  refundTo: string,
  fundingSource: FundingSource
): Promise<OneClickViewer | undefined> {
  const owner = await loadOneClickWallet(scope)
  if (!owner || !canSignZcashOneClick(owner.wallet, owner.account, scope.network)) {
    return undefined
  }
  if (fundingSource === 'transparent') {
    const addresses = owner.account.networkAddresses?.[scope.network] ?? owner.account.addresses
    return addresses.transparent === refundTo && zcashP2pkh(refundTo, scope)
      ? { chainFamily: 'zcash', walletAddress: refundTo, signingMode: 'transparent' }
      : undefined
  }
  const identity = await credentialSession.getZcashPublicKey(
    scope.walletId,
    scope.network,
    SIGNING_ACCOUNT_INDEX
  )
  if (!zcashP2pkh(identity.address, scope))
    throw new Error('Zcash 1Click signing address is invalid')
  return { chainFamily: 'zcash', walletAddress: identity.address, signingMode: 'derived' }
}

async function resolveZcashSigningTarget(scope: OneClickTokenScope) {
  const owner = await loadOneClickWallet(scope)
  if (!owner || !canSignZcashOneClick(owner.wallet, owner.account, scope.network)) return null
  const addresses = owner.account.networkAddresses?.[scope.network] ?? owner.account.addresses
  const derived = scope.viewer.signingMode === 'derived'
  if (
    !zcashP2pkh(scope.viewer.walletAddress, scope) ||
    (!derived && addresses.transparent !== scope.viewer.walletAddress)
  ) {
    return null
  }
  return {
    accountIndex: derived ? SIGNING_ACCOUNT_INDEX : owner.account.derivationIndex,
    addressIndex: derived ? undefined : addresses.transparentAddressIndex
  }
}

async function resolveZcashSigner(scope: OneClickTokenScope) {
  if (!(await resolveZcashSigningTarget(scope))) return null
  return async (challenge: OneClickChallenge) => {
    return runZcashOneClickIdentity(
      scope,
      async core => {
        const target = await resolveZcashSigningTarget(scope)
        if (!target) throw new Error('1Click order wallet is unavailable')
        const { accountIndex, addressIndex } = target
        const identity = await credentialSession.getZcashPublicKey(
          scope.walletId,
          scope.network,
          accountIndex,
          addressIndex
        )
        if (identity.address !== scope.viewer.walletAddress)
          throw new Error('Wrong 1Click Zcash signer')
        if (Date.now() >= challenge.expiresAt) throw new Error('1Click signing challenge expired')
        const signed = await core.signMessage(challenge.message, accountIndex, addressIndex)
        if (signed.address !== scope.viewer.walletAddress)
          throw new Error('Wrong 1Click Zcash signer')
        return { signature: signed.signature }
      },
      Math.min(20_000, challenge.expiresAt - Date.now())
    ).catch(error => {
      if (
        readZcashOneClickSync().isWalletSyncNotIdleError(error) ||
        (error instanceof Error &&
          (isRetryableWalletRpcError(error.message) ||
            error.message === 'Wallet not unlocked' ||
            error.message === 'Zcash 1Click signer is unavailable'))
      )
        return null
      throw error
    })
  }
}

export async function readInteractiveOneClickAccount() {
  if (DEFAULT_NETWORK !== 'mainnet') return null
  const snapshot = await readActiveStorageV2Snapshot(storage)
  const active = snapshot?.manifest.activeAccount
  if (!snapshot || !active) return null
  const source = snapshot.keyDomains.find(domain => domain.id === active.keyDomainId)?.source
  if (!source || !requiresSigningInteraction(source)) return null
  const generationId = snapshot.manifest.generationId
  return {
    active,
    generationId,
    async owns(chainId: string, viewer: OneClickViewer) {
      const mode = viewer.signingMode === 'private' ? 'private' : 'main'
      const candidates = snapshot.chainAccounts.filter(
        ({ scope }) =>
          scope.chainId === chainId &&
          scope.keyDomainId === active.keyDomainId &&
          scope.accountId === active.accountId
      )
      if (
        viewer.chainFamily === 'near' &&
        chainId === getNearNetworkConfig(DEFAULT_NETWORK).chainId
      ) {
        const identity = candidates[0]?.identity
        const account = snapshot.accounts.find(
          item => item.id === active.accountId && item.keyDomainId === active.keyDomainId
        )
        if (
          !account ||
          candidates.length !== 1 ||
          identity.kind !== 'account-identifier' ||
          !nearFundingSource(source, account.accountIndex)
        )
          return false
        if (identity.value === viewer.walletAddress)
          return viewer.signingMode === undefined || viewer.signingMode === 'public'
        if (viewer.signingMode !== undefined && viewer.signingMode !== 'private') return false
        const bound = await createNearSigner()
          .deriveNearPea(active.keyDomainId, account.accountIndex)
          .catch(() => null)
        return bound?.address === viewer.walletAddress
      }
      if (
        viewer.chainFamily !== 'evm' ||
        (viewer.signingMode !== 'public' && viewer.signingMode !== 'private') ||
        candidates.length !== 1
      )
        return false
      const address = await messages.resolveAddress(
        { generationId, chainAccount: candidates[0], keyDomainSource: source },
        mode
      )
      return (
        address.toLowerCase() === viewer.walletAddress.toLowerCase() &&
        getEvmExecutionCapabilities(source, {
          network: DEFAULT_NETWORK,
          mode,
          bound: mode === 'private'
        }).personalSign
      )
    }
  }
}

export async function prepareOneClickOrderSigner(
  owner: OneClickAccount & { chainId: string; generationId: string; viewer: OneClickViewer },
  validateOrder: () => Promise<void>,
  execution = messages
) {
  const epoch = await credentialSession.getUnlockEpoch()
  if (!epoch) throw new Error('Wallet is locked')
  const validate = async () => {
    await validateOrder()
    if ((await credentialSession.getUnlockEpoch()) !== epoch)
      throw new Error('1Click authorization session changed')
  }
  if (owner.viewer.chainFamily === 'near') {
    await validate()
    const sign = await resolveNativeSigner(owner, validate)
    if (!sign) throw new Error('Invalid 1Click NEAR viewer')
    return sign
  }
  if (owner.viewer.chainFamily !== 'evm') throw new Error('Invalid 1Click EVM viewer')
  return async (challenge: OneClickChallenge) => {
    await validate()
    const request = {
      chainId: owner.chainId,
      mode: owner.viewer.signingMode === 'private' ? 'private' : 'main',
      address: owner.viewer.walletAddress,
      message: new TextEncoder().encode(challenge.message),
      expiresAt: challenge.expiresAt,
      purpose: 'confidential-order-status'
    } as const
    const review = await execution.prepare(request)
    try {
      if (
        review.scope.keyDomainId !== owner.walletId ||
        review.scope.accountId !== owner.accountId ||
        review.generationId !== owner.generationId
      )
        throw new Error('1Click order account changed')
      if (
        review.summary.schema !== 'evm.personal-message.v1' ||
        review.summary.review.level === 'blocked'
      )
        throw new Error('1Click signing challenge cannot be signed')
      return { signature: await execution.confirm(request, review, validate) }
    } catch (error) {
      await execution.cancel(review).catch(() => {})
      throw error
    }
  }
}

async function resolveEvmSigner(scope: OneClickTokenScope) {
  const expected = scope.viewer.walletAddress.toLowerCase()
  if (
    !/^0x[0-9a-f]{40}$/.test(expected) ||
    (scope.viewer.signingMode !== undefined &&
      scope.viewer.signingMode !== 'public' &&
      scope.viewer.signingMode !== 'private')
  )
    return null
  const snapshot = await readActiveStorageV2Snapshot(storage)
  if (!snapshot || scope.network !== DEFAULT_NETWORK) return null
  const keyDomain = snapshot.keyDomains.find(candidate => candidate.id === scope.walletId)
  if (
    !keyDomain ||
    requiresSigningInteraction(keyDomain.source) ||
    !supportsEvmPrivateExecution(keyDomain.source)
  )
    return null
  const networkChains = new Set<string>(
    getEvmNetworkConfigs(scope.network).map(chain => chain.chainId)
  )
  const account = snapshot.accounts.find(
    candidate => candidate.id === scope.accountId && candidate.keyDomainId === keyDomain.id
  )
  if (!account) return null
  const owner = { keyDomainId: keyDomain.id, accountId: account.id }
  const context = findEvmIdentityContext(snapshot, owner, networkChains)
  if (!context) return null
  const { chainId } = context.chainAccount.scope
  const privateMode = scope.viewer.signingMode === 'private'
  if (privateMode) {
    // A task leg owns the deposits it sweeps into Shield, so it answers their status challenge.
    const leg = (
      await new ChromeTaskPeaStore().listTasks({
        network: scope.network,
        ...owner,
        accountIndex: account.accountIndex
      })
    )
      .flatMap(task => task.legs)
      .find(candidate => candidate.family === 'evm' && candidate.address.toLowerCase() === expected)
    if (leg) {
      return async (challenge: OneClickChallenge) => {
        if (!(await hasOneClickWalletAccount(scope)))
          throw new Error('1Click order wallet is unavailable')
        // EVM task legs derive under the PEA v1 parent at the account index.
        const prepared = await evmSigner.prepare(keyDomain.id, {
          kind: 'pea-evm-personal-message',
          chainId,
          addressIndex: account.accountIndex,
          appId: leg.appId,
          message: new TextEncoder().encode(challenge.message)
        })
        return confirmTaskViewerSignature(keyDomain.id, prepared, challenge, expected)
      }
    }
  }
  const polling = new EvmMessageExecution({
    signer: evmSigner,
    loadContext: async () => {
      const current = await readActiveStorageV2Snapshot(storage)
      if (current?.manifest.generationId !== context.generationId) return null
      return findEvmIdentityContext(current, owner, networkChains)
    }
  })
  const address = await polling.resolveAddress(context, privateMode ? 'private' : 'main')
  if (address.toLowerCase() !== expected) return null
  return prepareOneClickOrderSigner(
    { ...scope, chainId, generationId: context.generationId },
    async () => {
      if (!(await hasOneClickWalletAccount(scope)))
        throw new Error('1Click order wallet is unavailable')
    },
    polling
  )
}

async function confirmTaskViewerSignature(
  keyDomainId: KeyDomainId,
  prepared: PreparedSigningCommand,
  challenge: OneClickChallenge,
  expected: string
): Promise<{ signature: string }> {
  let consumed = false
  try {
    if (
      prepared.execution.kind !== 'internal' ||
      prepared.summary.schema !== 'evm.personal-message.v1' ||
      prepared.summary.fields.signer.toLowerCase() !== expected ||
      Date.now() >= Math.min(challenge.expiresAt, prepared.expiresAt) ||
      prepared.summary.review.level === 'blocked'
    ) {
      throw new Error('1Click signing challenge cannot be signed')
    }
    const signed = await evmSigner.confirm(keyDomainId, prepared.commandId)
    consumed = true
    if (
      signed.kind !== 'signature' ||
      signed.signature.encoding !== 'hex' ||
      signed.address?.toLowerCase() !== expected
    ) {
      throw new Error('Wrong 1Click EVM signer')
    }
    return { signature: signed.signature.value }
  } finally {
    if (!consumed) await evmSigner.cancel(keyDomainId, prepared.commandId).catch(() => {})
  }
}

export async function resolveOneClickSigner(scope: OneClickTokenScope) {
  if (!(await credentialSession.getCredentialBinding(scope.walletId).catch(() => null))) return null
  if (scope.viewer.chainFamily === 'evm') return resolveEvmSigner(scope)
  if (scope.viewer.chainFamily === 'zcash') return resolveZcashSigner(scope)
  if (scope.viewer.chainFamily === 'near') {
    try {
      const choice = await loadConfidentialViewerChoice({
        walletId: scope.walletId,
        accountId: scope.accountId,
        nearAccountId: scope.viewer.walletAddress
      })
      const allowed = chooseConfidentialOneClickViewer(scope.viewer, {
        ...choice,
        evmViewer: null
      })
      if (!allowed) throw new OneClickUnsupportedWalletError()
    } catch (error) {
      if (error instanceof OneClickUnsupportedWalletError) throw error
    }
  }
  return resolveNativeSigner(scope)
}

async function resolveNativeSigner(
  scope: Omit<OneClickTokenScope, 'endpoint'>,
  validate?: () => Promise<void>
) {
  const { chainFamily, walletAddress } = scope.viewer
  const chain =
    chainFamily === 'btc'
      ? getBitcoinChainId(scope.network)
      : chainFamily === 'near'
        ? getNearNetworkConfig(scope.network).chainId
        : getSolanaNetworkConfig(scope.network).chainId
  const snapshot = await readActiveStorageV2Snapshot(storage)
  const keyDomain = snapshot?.keyDomains.find(candidate => candidate.id === scope.walletId)
  const account = snapshot?.accounts.find(
    candidate => candidate.id === scope.accountId && candidate.keyDomainId === scope.walletId
  )
  const chainAccount = snapshot?.chainAccounts.find(
    candidate =>
      candidate.scope.keyDomainId === scope.walletId &&
      candidate.scope.accountId === scope.accountId &&
      candidate.scope.chainId === chain
  )
  if (
    !account ||
    !chainAccount ||
    !keyDomain ||
    (validate
      ? chainFamily !== 'near' || !requiresSigningInteraction(keyDomain.source)
      : requiresSigningInteraction(keyDomain.source))
  )
    return null
  const nearClient = validate ? createNearSigner() : nearSigner

  const chainId = chainAccount.scope.chainId
  const accountIndex = account.accountIndex
  const key = keyDomain.id
  const ownAddress =
    chainAccount.identity.kind === 'account-identifier' &&
    chainAccount.identity.value === walletAddress
  let nearSigningAccount: 'main' | 'incognito' | null = null
  if (chainFamily === 'near') {
    if (chainAccount.identity.kind !== 'account-identifier') return null
    const mainAccountId = chainAccount.identity.value
    if (walletAddress === mainAccountId) {
      nearSigningAccount = 'main'
    } else {
      let peaAddress: string
      try {
        peaAddress = (await nearClient.deriveNearPea(key, accountIndex)).address
      } catch {
        return null
      }
      nearSigningAccount = nearOneClickSigningAccount({
        mainAccountId,
        peaAddress,
        walletAddress
      })
      if (nearSigningAccount === null) return null
    }
  } else if (chainFamily === 'solana' && !ownAddress) {
    // A task leg owns the deposits it sweeps into Shield, so it answers their status challenge.
    const leg = (
      await new ChromeTaskPeaStore().listTasks({
        network: scope.network,
        keyDomainId: scope.walletId,
        accountId: scope.accountId,
        accountIndex
      })
    )
      .flatMap(task => task.legs)
      .find(candidate => candidate.family === 'solana' && candidate.address === walletAddress)
    if (!leg) return null
    return async (challenge: OneClickChallenge): Promise<Record<string, string>> => {
      if (!(await hasOneClickWalletAccount(scope)))
        throw new Error('1Click order wallet is unavailable')
      const prepared = await solanaSigner.preparePeaMessage(key, {
        kind: 'pea-solana-message',
        chainId,
        accountIndex,
        appId: leg.appId,
        message: new TextEncoder().encode(challenge.message)
      })
      const signature = await confirmNativeOneClickSignature(
        solanaSigner,
        key,
        prepared,
        challenge,
        walletAddress,
        'utf8'
      )
      return { signature: signature.value }
    }
  }

  const btcAddressType =
    chainFamily === 'btc' ? detectBitcoinAddressType(walletAddress, chainId) : undefined
  if (btcAddressType === 'p2pkh' || btcAddressType === 'p2sh-p2wpkh') return null
  return async (challenge: OneClickChallenge): Promise<Record<string, string>> => {
    if (!(await hasOneClickWalletAccount(scope)))
      throw new Error('1Click order wallet is unavailable')
    const message = new TextEncoder().encode(challenge.message)
    if (chainFamily === 'near' && challenge.near) {
      await validate?.()
      const nearRequest = {
        chainId,
        accountIndex,
        accountId: walletAddress,
        message: challenge.message,
        recipient: challenge.near.recipient,
        nonce: Array.from(challenge.near.nonce),
        state: null,
        callbackUrl: null
      }
      const prepared = await nearClient.prepare(key, {
        kind: nearSigningAccount === 'incognito' ? 'pea-near-message' : 'near-nep413-message',
        chainId,
        accountIndex,
        request: nearRequest
      })
      const check = async () => {
        await validate?.()
        if (Date.now() >= challenge.expiresAt || prepared.execution.kind !== 'external')
          throw new Error('1Click authorization changed')
      }
      const signature = await confirmNativeOneClickSignature(
        validate
          ? {
              confirm: (domain, id) =>
                nearClient.confirm(
                  domain,
                  id,
                  undefined,
                  { validate: check },
                  prepared.execution,
                  undefined,
                  'confidential-order-status'
                ),
              cancel: (domain, id) => nearClient.cancel(domain, id)
            }
          : nearClient,
        key,
        prepared,
        challenge,
        walletAddress,
        'base64'
      )
      if (validate) await check()
      return {
        accountId: walletAddress,
        publicKey: signature.publicKey,
        signature: signature.value
      }
    }
    if (chainFamily === 'solana') {
      const prepared = await solanaSigner.prepare(key, {
        kind: 'solana-message',
        chainId,
        accountIndex,
        message
      })
      const signature = await confirmNativeOneClickSignature(
        solanaSigner,
        key,
        prepared,
        challenge,
        walletAddress,
        'utf8'
      )
      return { signature: signature.value }
    }
    if (chainFamily === 'btc' && btcAddressType) {
      const address = snapshot?.addresses.find(
        candidate =>
          candidate.chainAccountId === chainAccount.id && candidate.value === walletAddress
      )
      const path = /\/([01])\/(0|[1-9][0-9]*)$/.exec(address?.derivation?.path ?? '')
      const prepared = await bitcoinSigner.prepare(key, {
        kind: 'bitcoin-bip322-message',
        chainId,
        accountIndex,
        message,
        addressType: btcAddressType,
        change: path?.[1] === '1',
        addressIndex: Number(path?.[2] ?? 0)
      })
      const signature = await confirmNativeOneClickSignature(
        bitcoinSigner,
        key,
        prepared,
        challenge,
        walletAddress,
        'utf8'
      )
      return { signature: signature.value, signatureType: 'bip322-simple' }
    }
    throw new Error('1Click challenge does not match its signing wallet')
  }
}

async function confirmNativeOneClickSignature(
  signer: {
    confirm(key: KeyDomainId, commandId: SigningCommandId): Promise<SigningResult>
    cancel(key: KeyDomainId, commandId: SigningCommandId): Promise<unknown>
  },
  key: KeyDomainId,
  prepared: PreparedSigningCommand,
  challenge: OneClickChallenge,
  address: string,
  encoding: 'base64' | 'utf8'
): Promise<{ value: string; publicKey: string }> {
  let consumed = false
  try {
    const fields = prepared.summary.fields as Readonly<Record<string, unknown>>
    if (
      Date.now() >= Math.min(challenge.expiresAt, prepared.expiresAt) ||
      prepared.summary.review.level === 'blocked' ||
      (fields.signerId ?? fields.signer ?? fields.address) !== address
    ) {
      throw new Error('1Click signing challenge cannot be signed')
    }
    const result = await signer.confirm(key, prepared.commandId)
    consumed = true
    if (
      result.kind !== 'signature' ||
      result.signature.encoding !== encoding ||
      typeof result.signature.value !== 'string' ||
      result.address !== address
    ) {
      throw new Error('Wrong 1Click order status signer')
    }
    return { value: result.signature.value, publicKey: result.publicKey }
  } finally {
    if (!consumed) await signer.cancel(key, prepared.commandId).catch(() => {})
  }
}
