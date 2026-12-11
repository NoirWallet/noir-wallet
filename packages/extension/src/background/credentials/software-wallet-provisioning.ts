import { isZcashHardwareKeySource } from '@/core/wallet/hardware-wallet-data'
import { validateMnemonic } from '@scure/bip39'
import { wordlist } from '@scure/bip39/wordlists/english'
import { backgroundZcashWalletRuntime } from '@/background/network/zcash/zcash-wallet-runtime'
import { type MnemonicWordCount } from '@/config/wallet'
import { rehydrateWalletStore, useWalletStore } from '@/store/wallet-store'
import { generateCanonicalMnemonic } from '@/infrastructure/keyring/multichain/canonical-mnemonic-generator'
import { BackgroundMultichainTransport } from '@/infrastructure/keyring/multichain/background-transport'
import { credentialLifecycle } from '@/background/credentials/credential-lifecycle'
import { credentialSession } from '@/background/wallet/session/credential-session'
import { syncScheduler } from '@/background/network/zcash/sync-scheduler'
import { normalizeAccountName } from '@/core/wallet/account-name'
import {
  parseSelectedNetworkFamilies,
  type AccountNetworkFamily
} from '@/core/wallet/account-network-selection'
import { isNewWalletFamilyEnabled } from '@/core/chains/feature-runtime-policy'
import type { ChainFeatureFlagValue } from '@/config/multichain-feature-flags'
import { MnemonicGenerator } from '@/core/wallet/mnemonic'
import { mapWasmAccountAddresses } from '@/core/zcash/account-addresses'
import {
  createBuildAddressGatedChainRegistry,
  createInitialProductChainRegistry,
  getBitcoinChainId,
  getZcashChainId
} from '@/core/chains/registry'
import {
  getEvmNetworkConfig,
  getNearNetworkConfig,
  getSolanaNetworkConfig
} from '@/config/networks'
import { nearImplicitAccountIdFromPublicKey, parseNearPublicKey } from '@/core/chains/near'
import {
  nearImportPreviewCandidate,
  parseNearYoctoBalance,
  shouldSyncImportedSoftwareWallet,
  takeNearMnemonicImportChoice,
  type NearImportPreviewCandidate
} from '@/core/chains/near/mnemonic-import'
import {
  createConfiguredNearRpcClient,
  discoverNearAccountCandidates
} from '@/infrastructure/chains/near'
import type { NearReadRpc } from '@/infrastructure/chains/near/near-rpc-types'
import { prepareImportedMnemonicNearAccount } from '@/background/network/near/near-mnemonic-import'
import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import {
  parseCredentialGenerationId,
  parseGlobalUnlockEpoch,
  parseSessionKeyDomainId,
  type KeyringCommandBinding,
  type KeyringCommandPayload
} from '@/core/keyring/ports'
import { MultichainCommandClient } from '@/infrastructure/keyring/multichain/command-client'
import { prepareMnemonicNearAccount } from '@/background/network/near/near-mnemonic-create'
import { takeNearMnemonicCreateKind } from '@/core/chains/near/mnemonic-create'
import {
  parseRawEncryptedVault,
  parseRawNearMlDsaAccessKey,
  readRecord
} from '@/infrastructure/keyring/multichain/raw-wallet-engine'

export type SoftwareWalletProvisioningMode = 'create' | 'import'

export interface AddSoftwareWalletInput {
  readonly mode: SoftwareWalletProvisioningMode
  readonly mnemonic: string
  readonly accountName: string
  readonly birthdayHeight?: number
  readonly selectedNetworkFamilies?: readonly AccountNetworkFamily[]
}

export interface AddSoftwareWalletResult {
  readonly walletId: string
  readonly credentialStatus: string
  readonly nearCreateRoute: 'named' | 'congratulations'
  readonly reimportedAccountId?: string
}

export interface ProvisionPrimarySoftwareWalletInput {
  readonly mode: SoftwareWalletProvisioningMode
  readonly mnemonic: string
  readonly password: string
  readonly accountName: string
  readonly birthdayHeight?: number
  readonly selectedNetworkFamilies?: readonly AccountNetworkFamily[]
}

export interface SoftwareWalletAddressPreview {
  readonly family: AccountNetworkFamily
  readonly chainId: string
  readonly address: string
  readonly nearCandidates?: readonly NearImportPreviewCandidate[]
  readonly nearCandidatesTruncated?: boolean
  /** Liquid balance of the derived implicit account. Null means that read failed. */
  readonly nearImplicitBalanceYocto?: string | null
  /** Index-0 ML-DSA is Full Access on the derived implicit account. */
  readonly nearImplicitMlDsaFullAccess?: boolean
}

export type SoftwareWalletAddressPreviewResult =
  | { readonly status: 'duplicate'; readonly walletId: string }
  | { readonly status: 'ready'; readonly addresses: readonly SoftwareWalletAddressPreview[] }

export function softwareWalletAddressPreviewMessage(
  result: SoftwareWalletAddressPreviewResult
):
  | readonly SoftwareWalletAddressPreview[]
  | Extract<SoftwareWalletAddressPreviewResult, { readonly status: 'duplicate' }> {
  return result.status === 'duplicate' ? result : result.addresses
}

export interface SoftwareWalletPreviewDependencies {
  readonly matchExistingMnemonic?: (
    mnemonic: string
  ) => Promise<{ readonly walletId: string } | null>
  readonly deriveNearPreviewKeys?: (input: {
    readonly wordCount: 12 | 24
    readonly chainId: string
  }) => Promise<{ readonly ed25519PublicKey: string; readonly mlDsaPublicKey?: string }>
  readonly discoverNearAccountCandidates?: typeof discoverNearAccountCandidates
  readonly rpc?: Pick<NearReadRpc, 'getAccount' | 'getAccessKey'>
  readonly fetchImpl?: typeof fetch
  readonly importedAccountIds?: ReadonlySet<string>
}

function parsePreviewAddress(
  value: unknown,
  chainId: string
): { readonly address: string; readonly publicKey: string | null } {
  const account = readRecord(value, 'Preview account')
  if (
    account.chainId !== chainId ||
    !Array.isArray(account.addresses) ||
    account.addresses.length !== 1
  ) {
    throw new Error('Invalid preview account')
  }
  const address = readRecord(account.addresses[0], 'Preview address')
  if (
    typeof address.value !== 'string' ||
    address.value.length === 0 ||
    address.value.length > 256
  ) {
    throw new Error('Invalid preview address')
  }
  if (account.publicKey !== undefined && typeof account.publicKey !== 'string') {
    throw new Error('Invalid preview account')
  }
  return {
    address: address.value,
    publicKey: typeof account.publicKey === 'string' ? account.publicKey : null
  }
}

export async function previewSoftwareWalletAddresses(
  input: {
    readonly mnemonic: string
    readonly selectedNetworkFamilies: readonly AccountNetworkFamily[]
  },
  dependencies: SoftwareWalletPreviewDependencies = {}
): Promise<SoftwareWalletAddressPreviewResult> {
  const mnemonic = normalizeMnemonic(input.mnemonic)
  const families = importNetworkFamilies(input.selectedNetworkFamilies)
  if (!families) throw new Error('Select at least one supported network')
  const matched = await (dependencies.matchExistingMnemonic ?? matchExistingSoftwareMnemonic)(
    mnemonic
  )
  if (matched) return { status: 'duplicate', walletId: matched.walletId }
  const network = DEFAULT_NETWORK
  const available = previewAvailableFamilies(network)
  if (!families.every(family => available.has(family))) {
    throw new Error('Selected network is unavailable')
  }
  const result: SoftwareWalletAddressPreview[] = []

  if (families.includes('zcash')) {
    const addresses = mapWasmAccountAddresses(
      await MnemonicGenerator.toAddresses(mnemonic, 0, network)
    )
    if (!addresses.transparent) throw new Error('Unable to derive Zcash transparent address')
    result.push({
      family: 'zcash',
      chainId: getZcashChainId(network),
      address: addresses.transparent
    })
  }

  const multichainFamilies = families.filter(family => family !== 'zcash')
  const wordCount = mnemonicWordCount(mnemonic)
  if (dependencies.deriveNearPreviewKeys && multichainFamilies.includes('near')) {
    result.push(
      await nearPreviewRow({
        network,
        chainId: getNearNetworkConfig(network).chainId,
        wordCount,
        keys: await dependencies.deriveNearPreviewKeys({
          wordCount,
          chainId: getNearNetworkConfig(network).chainId
        }),
        dependencies
      })
    )
  }
  const sessionFamilies = dependencies.deriveNearPreviewKeys
    ? multichainFamilies.filter(family => family !== 'near')
    : multichainFamilies
  if (sessionFamilies.length === 0) return { status: 'ready', addresses: result }

  const nonce = crypto.randomUUID()
  const password = crypto.randomUUID()
  const binding: Extract<KeyringCommandBinding, { readonly kind: 'credential' }> = {
    kind: 'credential',
    keyDomainId: parseSessionKeyDomainId(`wallet:mnemonic-preview:${nonce}`),
    credentialGenerationId: parseCredentialGenerationId(
      `credential-generation:mnemonic-preview:${nonce}`
    ),
    globalUnlockEpoch: parseGlobalUnlockEpoch(`global-unlock:${nonce}`)
  }
  const client = new MultichainCommandClient(new BackgroundMultichainTransport(), {
    defaultTimeoutMs: 120_000,
    maxTimeoutMs: 120_000
  })
  let operationError: unknown
  try {
    const vault = await client.execute(
      { operation: 'credential.import', binding, payload: { mnemonic, password } },
      parseRawEncryptedVault
    )
    await client.execute(
      { operation: 'credential.unlock', binding, payload: { vault, password } },
      value => value
    )
    for (const family of sessionFamilies) {
      const chainId =
        family === 'evm'
          ? getEvmNetworkConfig(network).chainId
          : family === 'bitcoin'
            ? getBitcoinChainId(network)
            : family === 'solana'
              ? getSolanaNetworkConfig(network === 'mainnet' ? 'mainnet' : 'devnet').chainId
              : family === 'near'
                ? getNearNetworkConfig(network).chainId
                : null
      if (!chainId) throw new Error('Selected network is unavailable')
      const payload: KeyringCommandPayload =
        family === 'evm'
          ? { family: 'evm', chainId, addressIndex: 0 }
          : family === 'bitcoin'
            ? {
                family: 'bitcoin',
                chainId,
                addressType: 'p2wpkh',
                accountIndex: 0,
                change: false,
                addressIndex: 0
              }
            : { family, chainId, accountIndex: 0 }
      const derived = await client.execute(
        { operation: 'account.derive-public', binding, payload },
        value => parsePreviewAddress(value, chainId)
      )
      if (family === 'near') {
        if (derived.publicKey === null) throw new Error('Invalid preview account')
        const publicKey = parseNearPublicKey(derived.publicKey)
        if (nearImplicitAccountIdFromPublicKey(publicKey) !== derived.address) {
          throw new Error('Invalid preview account')
        }
        let mlDsaPublicKey: string | undefined
        if (wordCount === 24) {
          const mlDsa = await client.execute(
            {
              operation: 'account.derive-public',
              binding,
              payload: { family: 'near-ml-dsa-65', chainId, accountIndex: 0 }
            },
            parseRawNearMlDsaAccessKey
          )
          if (mlDsa.chainId !== chainId) throw new Error('Invalid preview account')
          mlDsaPublicKey = mlDsa.publicKey
        }
        result.push(
          await nearPreviewRow({
            network,
            chainId,
            wordCount,
            keys: { ed25519PublicKey: publicKey, mlDsaPublicKey },
            dependencies
          })
        )
        continue
      }
      result.push({ family, chainId, address: derived.address })
    }
    return { status: 'ready', addresses: result }
  } catch (error) {
    operationError = error
    throw error
  } finally {
    let cleanupError: unknown
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        await client.execute({ operation: 'credential.lock', binding, payload: {} }, value => value)
        cleanupError = undefined
        break
      } catch (error) {
        cleanupError = error
      }
    }
    await client.destroy()
    if (cleanupError !== undefined && operationError === undefined) throw cleanupError
  }
}

async function matchExistingSoftwareMnemonic(
  mnemonic: string
): Promise<{ readonly walletId: string } | null> {
  return (await backgroundZcashWalletRuntime.findMatchingUnlockedMnemonic(mnemonic)) ?? null
}

function mnemonicWordCount(mnemonic: string): 12 | 24 {
  return mnemonic.split(' ').length === 24 ? 24 : 12
}

async function nearPreviewRow(input: {
  readonly network: typeof DEFAULT_NETWORK
  readonly chainId: string
  readonly wordCount: 12 | 24
  readonly keys: { readonly ed25519PublicKey: string; readonly mlDsaPublicKey?: string }
  readonly dependencies: SoftwareWalletPreviewDependencies
}): Promise<SoftwareWalletAddressPreview> {
  const publicKey = parseNearPublicKey(input.keys.ed25519PublicKey)
  const address = nearImplicitAccountIdFromPublicKey(publicKey)
  const publicKeys = [publicKey]
  const mlDsaPublicKey = input.wordCount === 24 ? input.keys.mlDsaPublicKey : undefined
  if (input.wordCount === 24) {
    if (!mlDsaPublicKey) throw new Error('Invalid preview account')
    publicKeys.push(mlDsaPublicKey)
  }
  const rpc =
    input.dependencies.rpc ??
    createConfiguredNearRpcClient({
      chainId: input.chainId,
      rpcUrl: getNearNetworkConfig(input.network).rpcUrl
    })
  const mlDsaFullAccess = new Set<string>()
  const recordingRpc = recordMlDsaFullAccess(rpc, mlDsaPublicKey ?? null, mlDsaFullAccess)
  const discover = input.dependencies.discoverNearAccountCandidates ?? discoverNearAccountCandidates
  const discovered = await discover({
    network: input.network,
    publicKeys,
    flow: 'mnemonic',
    importedAccountIds: input.dependencies.importedAccountIds ?? new Set<string>(),
    rpc: recordingRpc,
    ...(input.dependencies.fetchImpl ? { fetchImpl: input.dependencies.fetchImpl } : {})
  })
  const nearImplicitBalanceYocto = await readImplicitBalanceYocto(rpc, address)
  if (mlDsaPublicKey) {
    try {
      await recordingRpc.getAccessKey(address, mlDsaPublicKey)
    } catch {
      // A failed lookup leaves the implicit ML-DSA flag unset.
    }
  }
  return {
    family: 'near',
    chainId: input.chainId,
    address,
    nearImplicitBalanceYocto,
    nearImplicitMlDsaFullAccess: mlDsaPublicKey !== undefined && mlDsaFullAccess.has(address),
    nearCandidates: discovered.candidates.flatMap(candidate => {
      const preview = nearImportPreviewCandidate({
        accountId: candidate.accountId,
        kind: candidate.kind,
        balanceYocto: candidate.balanceYocto,
        keySchemes: candidate.keySchemes,
        fullAccess: candidate.fullAccess,
        alreadyImported: candidate.alreadyImported,
        mlDsaFullAccess: mlDsaFullAccess.has(candidate.accountId)
      })
      return preview ? [preview] : []
    }),
    nearCandidatesTruncated: discovered.truncated
  }
}

async function readImplicitBalanceYocto(
  rpc: Pick<NearReadRpc, 'getAccount'>,
  address: string
): Promise<string | null> {
  try {
    const account = await rpc.getAccount(address)
    if (account === null) return '0'
    if (account.accountId !== address) return null
    return parseNearYoctoBalance(account.amountRaw)
  } catch {
    return null
  }
}

function recordMlDsaFullAccess(
  rpc: Pick<NearReadRpc, 'getAccount' | 'getAccessKey'>,
  mlDsaPublicKey: string | null,
  found: Set<string>
): Pick<NearReadRpc, 'getAccount' | 'getAccessKey'> {
  return {
    getAccount: (accountId, signal) => rpc.getAccount(accountId, signal),
    async getAccessKey(accountId, publicKey, signal) {
      const snapshot = await rpc.getAccessKey(accountId, publicKey, signal)
      if (
        mlDsaPublicKey !== null &&
        publicKey === mlDsaPublicKey &&
        snapshot !== null &&
        snapshot.accountId === accountId &&
        snapshot.publicKey === mlDsaPublicKey &&
        snapshot.permission.kind === 'full-access'
      ) {
        found.add(accountId)
      }
      return snapshot
    }
  }
}

function previewAvailableFamilies(network: typeof DEFAULT_NETWORK): Set<AccountNetworkFamily> {
  if (typeof __ENABLED_CHAIN_FEATURE_FLAGS__ === 'undefined') {
    const flags = enabledChainFeatureFlags()
    return new Set(
      (['zcash', 'evm', 'bitcoin', 'solana', 'near'] as const).filter(family =>
        isNewWalletFamilyEnabled(family, flags)
      )
    )
  }
  return new Set(
    createBuildAddressGatedChainRegistry(createInitialProductChainRegistry(network))
      .list()
      .map(chain => chain.family)
  )
}

function enabledChainFeatureFlags(): readonly ChainFeatureFlagValue[] {
  if (typeof __ENABLED_CHAIN_FEATURE_FLAGS__ !== 'undefined') return __ENABLED_CHAIN_FEATURE_FLAGS__
  const runtimeFlags = (globalThis as { __ENABLED_CHAIN_FEATURE_FLAGS__?: unknown })
    .__ENABLED_CHAIN_FEATURE_FLAGS__
  if (!Array.isArray(runtimeFlags)) return []
  return runtimeFlags.filter(
    (flag): flag is ChainFeatureFlagValue => typeof flag === 'string' && flag.startsWith('chain.')
  )
}

function importNetworkFamilies(
  value: readonly AccountNetworkFamily[] | undefined
): readonly AccountNetworkFamily[] | undefined {
  if (value === undefined) return undefined
  const families = parseSelectedNetworkFamilies(value)
  if (!families.every(family => isNewWalletFamilyEnabled(family, enabledChainFeatureFlags()))) {
    throw new Error('Selected network is unavailable')
  }
  return families
}

function normalizeMnemonic(value: string): string {
  const mnemonic = value.trim().split(/\s+/).join(' ')
  const wordCount = mnemonic.split(' ').length
  if ((wordCount !== 12 && wordCount !== 24) || !validateMnemonic(mnemonic, wordlist)) {
    throw new Error('Invalid seed phrase')
  }
  return mnemonic
}

function validateBirthdayHeight(value: number | undefined): number | undefined {
  if (value === undefined) return undefined
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error('Invalid birthday height')
  }
  return value
}

async function requireProvisioningPassword(): Promise<string> {
  if (!(await credentialSession.hasUnlockSession())) {
    throw new Error('Wallet is locked. Please unlock and try again.')
  }
  return credentialSession.getProvisioningPassword()
}

async function ensureBackgroundPassword(password: string): Promise<void> {
  await rehydrateWalletStore()
  await backgroundZcashWalletRuntime.initialize()
  if (backgroundZcashWalletRuntime.getSessionPassword() !== null) return

  if (useWalletStore.getState().wallets.length === 0) {
    backgroundZcashWalletRuntime.establishProvisioningPasswordForEmptyRetainedInventory(password)
    return
  }

  const unlocked = await backgroundZcashWalletRuntime.unlock(password, {
    skipFailCount: true,
    allowMissingCredentialRecovery: true
  })
  if (!unlocked.success) {
    throw new Error('Wallet provisioning session is invalid')
  }
}

async function lockProvisioningSession(): Promise<void> {
  await Promise.allSettled([backgroundZcashWalletRuntime.lock(), credentialSession.lock()])
}

export async function generateAddWalletMnemonic(wordCount: MnemonicWordCount): Promise<string> {
  const password = await requireProvisioningPassword()
  return generateCanonicalMnemonic(wordCount, password, new BackgroundMultichainTransport())
}

export async function generatePrimaryWalletMnemonic(
  wordCount: MnemonicWordCount,
  password: string
): Promise<string> {
  return generateCanonicalMnemonic(wordCount, password, new BackgroundMultichainTransport())
}

export async function provisionPrimarySoftwareWallet(
  input: ProvisionPrimarySoftwareWalletInput,
  synchronizeNetworkMetadata?: () => Promise<void>
): Promise<AddSoftwareWalletResult> {
  if (input.mode !== 'create' && input.mode !== 'import') {
    throw new Error('Invalid wallet provisioning mode')
  }
  const mnemonic = normalizeMnemonic(input.mnemonic)
  const birthdayHeight = validateBirthdayHeight(input.birthdayHeight)
  const accountName = normalizeAccountName(input.accountName)
  const selectedNetworkFamilies = importNetworkFamilies(input.selectedNetworkFamilies)

  syncScheduler.pauseForTx()
  syncScheduler.abortSync()
  try {
    const stagedKind = await takeNearMnemonicCreateKind()
    const importChoice = input.mode === 'import' ? await takeNearMnemonicImportChoice() : null
    await rehydrateWalletStore()
    await backgroundZcashWalletRuntime.initialize()
    const reimportedAccountId = await backgroundZcashWalletRuntime.importWallet(
      mnemonic,
      input.password,
      accountName,
      birthdayHeight,
      selectedNetworkFamilies,
      input.mode === 'create' ? 'created' : 'imported'
    )

    const credentials = await credentialLifecycle.synchronizeRetainedV1(input.password)
    const descriptor = await credentialSession.unlock(input.password)
    if (!descriptor) throw new Error('Credential provisioning produced an empty session')

    const currentWalletId = useWalletStore.getState().currentWalletId
    const currentWallet = currentWalletId
      ? useWalletStore.getState().getWallet(currentWalletId)
      : null
    if (!currentWalletId || !currentWallet)
      throw new Error('Wallet setup produced no active wallet')
    if (
      !isZcashHardwareKeySource(currentWallet.keySource) &&
      !(await credentialSession.bindZcashCredential(currentWalletId))
    ) {
      throw new Error('Unable to bind the Zcash credential session')
    }
    const nearCreateRoute = await finishSoftwareWalletNearAccount({
      mode: input.mode,
      mnemonic,
      selectedNetworkFamilies,
      duplicate: typeof reimportedAccountId === 'string',
      walletId: currentWalletId,
      stagedKind,
      importChoice,
      synchronizeNetworkMetadata
    })
    return Object.freeze({
      walletId: currentWalletId,
      credentialStatus: credentials.status,
      nearCreateRoute,
      reimportedAccountId
    })
  } catch (error) {
    await lockProvisioningSession()
    throw error
  } finally {
    syncScheduler.resumeAfterTx()
  }
}

export async function addSoftwareWallet(
  input: AddSoftwareWalletInput,
  synchronizeNetworkMetadata?: () => Promise<void>
): Promise<AddSoftwareWalletResult> {
  const mnemonic = normalizeMnemonic(input.mnemonic)
  const birthdayHeight = validateBirthdayHeight(input.birthdayHeight)
  const accountName = normalizeAccountName(input.accountName)
  const selectedNetworkFamilies = importNetworkFamilies(input.selectedNetworkFamilies)
  const password = await requireProvisioningPassword()

  syncScheduler.pauseForTx()
  syncScheduler.abortSync()
  try {
    const stagedKind = await takeNearMnemonicCreateKind()
    const importChoice = input.mode === 'import' ? await takeNearMnemonicImportChoice() : null
    await ensureBackgroundPassword(password)
    const knownWalletIds = new Set(useWalletStore.getState().wallets.map(wallet => wallet.id))
    const created =
      input.mode === 'create'
        ? await backgroundZcashWalletRuntime.addNewWallet(
            mnemonic,
            undefined,
            accountName,
            selectedNetworkFamilies
          )
        : await backgroundZcashWalletRuntime.addImportedWallet(
            mnemonic,
            undefined,
            birthdayHeight,
            accountName,
            selectedNetworkFamilies
          )
    const walletId = created.walletId
    const reimportedAccountId =
      'reimportedAccountId' in created ? created.reimportedAccountId : undefined
    const duplicate =
      input.mode === 'create'
        ? knownWalletIds.has(created.walletId)
        : reimportedAccountId !== undefined

    const credentials = await credentialLifecycle.synchronizeRetainedV1(password)

    await backgroundZcashWalletRuntime.lock()
    const descriptor = await credentialSession.unlock(password)
    if (!descriptor) throw new Error('Credential provisioning produced an empty session')

    const unlocked = await backgroundZcashWalletRuntime.unlock(password, { skipFailCount: true })
    if (!unlocked.success) throw new Error('Wallet provisioning could not restore the wallet')

    const currentWalletId = useWalletStore.getState().currentWalletId
    const currentWallet = currentWalletId
      ? useWalletStore.getState().getWallet(currentWalletId)
      : null
    if (
      currentWalletId &&
      !isZcashHardwareKeySource(currentWallet?.keySource) &&
      !(await credentialSession.bindZcashCredential(currentWalletId))
    ) {
      throw new Error('Unable to bind the Zcash credential session')
    }
    const nearCreateRoute = await finishSoftwareWalletNearAccount({
      mode: input.mode,
      mnemonic,
      selectedNetworkFamilies,
      duplicate,
      walletId,
      stagedKind,
      importChoice,
      synchronizeNetworkMetadata
    })
    return Object.freeze({
      walletId,
      credentialStatus: credentials.status,
      nearCreateRoute,
      reimportedAccountId
    })
  } catch (error) {
    await lockProvisioningSession()
    throw error
  } finally {
    syncScheduler.resumeAfterTx()
  }
}

async function finishSoftwareWalletNearAccount(input: {
  readonly mode: SoftwareWalletProvisioningMode
  readonly mnemonic: string
  readonly selectedNetworkFamilies: readonly AccountNetworkFamily[] | undefined
  readonly duplicate: boolean
  readonly walletId: string
  readonly stagedKind: Awaited<ReturnType<typeof takeNearMnemonicCreateKind>>
  readonly importChoice: Awaited<ReturnType<typeof takeNearMnemonicImportChoice>>
  readonly synchronizeNetworkMetadata?: () => Promise<void>
}): Promise<AddSoftwareWalletResult['nearCreateRoute']> {
  if (input.mode === 'import') {
    const nearCreateRoute = input.duplicate
      ? 'congratulations'
      : await prepareImportedMnemonicNearAccount({
          mnemonic: input.mnemonic,
          nearSelected: input.selectedNetworkFamilies?.includes('near') ?? false,
          duplicate: false,
          walletId: input.walletId,
          choice: input.importChoice
        })
    if (shouldSyncImportedSoftwareWallet(input.duplicate)) {
      await input.synchronizeNetworkMetadata?.()
      if (input.selectedNetworkFamilies?.includes('zcash') !== false) syncScheduler.onRequestSync()
    }
    return nearCreateRoute
  }
  const nearAccount = await prepareMnemonicNearAccount({
    mode: input.mode,
    mnemonic: input.mnemonic,
    selectedNetworkFamilies: input.selectedNetworkFamilies,
    duplicate: input.duplicate,
    walletId: input.walletId,
    stagedKind: input.stagedKind
  })
  await input.synchronizeNetworkMetadata?.()
  if (input.selectedNetworkFamilies?.includes('zcash') !== false) syncScheduler.onRequestSync()
  return nearAccount.finish()
}
