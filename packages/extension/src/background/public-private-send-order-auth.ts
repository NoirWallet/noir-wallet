import { getConfidentialFundingNetworkConfig } from '@/config/intents'
import { supportsEvmConfidentialShield } from '@/core/chains/evm'
import { parseChainId } from '@/core/chains/registry'
import type { ChainAccount } from '@/core/accounts/domain'
import {
  publicConfidentialRefundViewer,
  type PrivateQuotePurpose
} from '@/core/services/rhea-swap/rhea-swap-model'
import { isRheaSwapQuoteFresh } from '@/core/services/rhea-swap/rhea-swap-quote-validity'
import {
  parseOneClickViewer,
  type OneClickViewer
} from '@/core/services/near-intents/one-click-order'
import { loadActiveEvmPortfolioContext, parseEvmAccountBinding } from '@/infrastructure/chains/evm'
import { HardwareEvmSigningContextResolver } from '@/infrastructure/keyring/hardware-evm-signing-context'
import {
  IndexedDbCredentialRepository,
  IndexedDbStorageV2Repository
} from '@/infrastructure/persistence/repositories'
import { recoverEvmSigner } from '@/lib/ledger/evm-signature'
import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import { hashMessage, toHex, type Hex } from 'viem'
import { credentialSession } from './credential-session'
import { digestLedgerPayload, ledgerEvmPersonalSummary } from './ledger-evm-dapp-review'
import { requestLedgerSignature } from './ledger-signing-coordinator'
import { requestKeystoneEvmPersonalSignature } from './keystone-evm-message-signing'
import { authorizeOneClickOrderOwner } from './one-click-status'
import type { OneClickAccount, OneClickTokenScope } from './one-click-status-client'
import { oneClickStatusTokens } from './one-click-status-tokens'
import { createBackgroundRheaSwapService } from './rhea-swap'
import type { RheaSwapQuoteSessionRecord } from './rhea-swap-service'
import { scheduleRheaSwapTransactionMonitorRetry } from './rhea-swap-transaction-monitor'
import type { OneClickChallenge } from '@/services/swap/one-click-status-api'

const AUTHORIZATION_UNAVAILABLE = 'Public Send privately order authorization is unavailable'

export interface PublicPrivateSendHardwareAccount {
  readonly network: OneClickAccount['network']
  readonly walletId: string
  readonly accountId: string
  readonly chainId: string
  readonly address: string
  readonly vendor: 'ledger' | 'keystone'
  readonly chainAccount: ChainAccount
}

export interface PublicPrivateSendOrderAuthDeps {
  readonly endpoint: string
  readonly readSession: (quoteHandle: string) => Promise<RheaSwapQuoteSessionRecord>
  readonly readHardwareAccount: (
    chainId: string
  ) => Promise<PublicPrivateSendHardwareAccount | null>
  readonly readToken: (scope: OneClickTokenScope) => Promise<string | null>
  readonly authorizeOwner: (
    scope: OneClickAccount & { readonly viewer: OneClickViewer },
    sign: (challenge: OneClickChallenge) => Promise<Record<string, string>>
  ) => Promise<void>
  readonly signPersonalMessage: (input: {
    readonly account: PublicPrivateSendHardwareAccount
    readonly message: string
    readonly expiresAt: number
    readonly validate: () => Promise<void>
  }) => Promise<string>
  readonly recoverSigner: (message: string, signature: string) => string | undefined
  readonly scheduleMonitor: () => Promise<void>
  readonly now?: () => number
}

interface EligiblePublicPrivateSendOrder {
  readonly record: RheaSwapQuoteSessionRecord
  readonly account: PublicPrivateSendHardwareAccount
  readonly viewer: OneClickViewer
  readonly tokenScope: OneClickTokenScope
}

function evmChainId(fromChain: string): string | null {
  return /^[1-9]\d*$/.test(fromChain) ? `eip155:${fromChain}` : null
}

function publicEvmViewer(
  record: RheaSwapQuoteSessionRecord,
  purpose: PrivateQuotePurpose | undefined
): OneClickViewer | null {
  if (!record.build) return null
  const deposit = record.build.raw.deposit
  const rawDeposit =
    deposit && typeof deposit === 'object' && !Array.isArray(deposit)
      ? (deposit as { viewer?: unknown })
      : undefined
  let viewer: OneClickViewer | undefined
  if (rawDeposit?.viewer !== undefined) {
    try {
      viewer = parseOneClickViewer(rawDeposit.viewer)
    } catch {
      return null
    }
  } else {
    viewer = publicConfidentialRefundViewer(
      record.request.fromChain,
      record.request.sender,
      purpose
    )
  }
  if (
    viewer?.chainFamily !== 'evm' ||
    viewer.signingMode !== 'public' ||
    viewer.walletAddress.toLowerCase() !== record.request.sender.toLowerCase()
  ) {
    return null
  }
  return viewer
}

function quoteIsFresh(record: RheaSwapQuoteSessionRecord, now: number): boolean {
  return isRheaSwapQuoteFresh({ receivedAt: record.receivedAt, expiresAt: record.expiresAt }, now)
}

export function recoverPublicPrivateSendOrderSigner(
  message: string,
  signature: string
): string | undefined {
  const signatureHex = (signature.startsWith('0x') ? signature : `0x${signature}`) as Hex
  return recoverEvmSigner(
    hashMessage({ raw: toHex(new TextEncoder().encode(message)) }),
    signatureHex
  )
}

export function createPublicPrivateSendOrderAuth(deps: PublicPrivateSendOrderAuthDeps) {
  const now = deps.now ?? Date.now

  async function loadEligible(quoteHandle: string): Promise<EligiblePublicPrivateSendOrder | null> {
    let record: RheaSwapQuoteSessionRecord
    try {
      record = await deps.readSession(quoteHandle)
    } catch {
      return null
    }
    const scope = record.privateSwapScope
    const purpose = scope?.purpose
    const chainId = evmChainId(record.request.fromChain)
    if (
      !scope ||
      purpose !== 'public-private-send' ||
      !record.build ||
      !chainId ||
      (!quoteIsFresh(record, now()) && !record.submission)
    ) {
      return null
    }
    const viewer = publicEvmViewer(record, purpose)
    if (!viewer) return null
    const account = await deps.readHardwareAccount(chainId)
    if (
      !account ||
      account.network !== 'mainnet' ||
      account.walletId !== scope.walletId ||
      account.accountId !== scope.accountId ||
      account.chainId !== chainId ||
      account.address.toLowerCase() !== record.request.sender.toLowerCase()
    ) {
      return null
    }
    return {
      record,
      account,
      viewer,
      tokenScope: {
        endpoint: deps.endpoint,
        network: account.network,
        walletId: account.walletId,
        accountId: account.accountId,
        viewer
      }
    }
  }

  async function requireEligible(quoteHandle: string): Promise<EligiblePublicPrivateSendOrder> {
    const eligible = await loadEligible(quoteHandle)
    if (!eligible) throw new Error(AUTHORIZATION_UNAVAILABLE)
    return eligible
  }

  async function assertUnchanged(expected: EligiblePublicPrivateSendOrder): Promise<void> {
    const current = await requireEligible(expected.record.quoteHandle)
    if (
      current.account.walletId !== expected.account.walletId ||
      current.account.accountId !== expected.account.accountId ||
      current.account.address.toLowerCase() !== expected.account.address.toLowerCase() ||
      current.viewer.walletAddress.toLowerCase() !== expected.viewer.walletAddress.toLowerCase()
    ) {
      throw new Error('Public Send privately account changed')
    }
  }

  return {
    async needsAuth(quoteHandle: string): Promise<boolean> {
      const eligible = await loadEligible(quoteHandle)
      if (!eligible) return false
      return (await deps.readToken(eligible.tokenScope)) === null
    },

    async authorize(quoteHandle: string): Promise<void> {
      const eligible = await requireEligible(quoteHandle)
      await deps.authorizeOwner(
        {
          network: eligible.account.network,
          walletId: eligible.account.walletId,
          accountId: eligible.account.accountId,
          viewer: eligible.viewer
        },
        async challenge => {
          await assertUnchanged(eligible)
          const signature = await deps.signPersonalMessage({
            account: eligible.account,
            message: challenge.message,
            expiresAt: challenge.expiresAt,
            validate: () => assertUnchanged(eligible)
          })
          const recovered = deps.recoverSigner(challenge.message, signature)
          if (!recovered || recovered.toLowerCase() !== eligible.account.address.toLowerCase()) {
            throw new Error(
              'Public Send privately status signature does not match the active EVM account'
            )
          }
          await assertUnchanged(eligible)
          return { signature: signature.startsWith('0x') ? signature : `0x${signature}` }
        }
      )
      await deps.scheduleMonitor()
    }
  }
}

const storage = new IndexedDbStorageV2Repository()
const hardware = new HardwareEvmSigningContextResolver({
  storageRepository: storage,
  credentialRepository: new IndexedDbCredentialRepository(),
  credentials: credentialSession,
  network: DEFAULT_NETWORK
})

async function readHardwareAccount(
  chainId: string
): Promise<PublicPrivateSendHardwareAccount | null> {
  const context = await loadActiveEvmPortfolioContext(storage, chainId)
  if (!context || !supportsEvmConfidentialShield(context.keyDomainSource)) return null
  if (context.keyDomainSource.kind !== 'hardware') return null
  const vendor = context.keyDomainSource.vendor
  if (vendor !== 'ledger' && vendor !== 'keystone') return null
  const binding = parseEvmAccountBinding(context.chainAccount, context.chainAccount.scope.chainId)
  return {
    network: DEFAULT_NETWORK,
    walletId: context.chainAccount.scope.keyDomainId,
    accountId: context.chainAccount.scope.accountId,
    chainId: context.chainAccount.scope.chainId,
    address: binding.address,
    vendor,
    chainAccount: context.chainAccount
  }
}

async function signHardwarePersonalMessage(input: {
  readonly account: PublicPrivateSendHardwareAccount
  readonly message: string
  readonly expiresAt: number
  readonly validate: () => Promise<void>
}): Promise<string> {
  const bytes = new TextEncoder().encode(input.message)
  const messageHex = toHex(bytes)
  const loadBinding = async () => {
    await input.validate()
    const expiresAt = Math.min(input.expiresAt, Date.now() + 5 * 60_000)
    if (!Number.isSafeInteger(expiresAt) || expiresAt <= Date.now()) {
      throw new Error('Public Send privately hardware signing request expired')
    }
    const binding = await hardware.resolve(input.account.chainAccount)
    if (binding.address.toLowerCase() !== input.account.address.toLowerCase()) {
      throw new Error('Public Send privately device does not match the active EVM account')
    }
    return { binding, expiresAt }
  }
  const { binding, expiresAt } = await loadBinding()
  const fingerprint = 'masterFingerprintHex' in binding ? binding.masterFingerprintHex : undefined
  const validate = async () => {
    const current = await loadBinding()
    if (
      current.binding.derivationPath !== binding.derivationPath ||
      current.binding.address !== binding.address ||
      ('masterFingerprintHex' in current.binding
        ? current.binding.masterFingerprintHex
        : undefined) !== fingerprint
    ) {
      throw new Error('Public Send privately device binding changed')
    }
  }
  const signingBinding = {
    scope: {
      keyDomainId: input.account.walletId,
      accountId: input.account.accountId,
      chainId: input.account.chainId
    },
    payloadFingerprint: {
      algorithm: 'sha256' as const,
      digestHex: await digestLedgerPayload(bytes)
    },
    expiresAt,
    purpose: 'confidential-order-status' as const,
    summary: await ledgerEvmPersonalSummary(
      parseChainId(input.account.chainId).id,
      input.account.address,
      bytes
    ),
    validate
  }
  let signed
  if (input.account.vendor === 'ledger') {
    signed = await requestLedgerSignature(
      {
        kind: 'personal-sign',
        derivationPath: binding.derivationPath,
        expectedAddress: binding.address,
        messageHex
      },
      signingBinding
    )
  } else {
    if (!fingerprint) throw new Error('Keystone account fingerprint unavailable')
    signed = await requestKeystoneEvmPersonalSignature(
      {
        kind: 'personal-sign',
        derivationPath: binding.derivationPath,
        address: binding.address,
        masterFingerprintHex: fingerprint,
        messageHex
      },
      signingBinding
    )
  }
  await validate()
  return signed.signatureHex
}

let productionAuth: ReturnType<typeof createPublicPrivateSendOrderAuth> | undefined

function getProductionAuth() {
  if (productionAuth) return productionAuth
  const config = getConfidentialFundingNetworkConfig(DEFAULT_NETWORK)
  if (!config) throw new Error(AUTHORIZATION_UNAVAILABLE)
  productionAuth = createPublicPrivateSendOrderAuth({
    endpoint: config.oneClickApiUrl,
    readSession: async quoteHandle => {
      const service = createBackgroundRheaSwapService()
      if (!service) throw new Error('RHEA Swap is unavailable')
      return service.readQuoteSession(quoteHandle)
    },
    readHardwareAccount,
    readToken: scope => oneClickStatusTokens.read(scope),
    authorizeOwner: authorizeOneClickOrderOwner,
    signPersonalMessage: signHardwarePersonalMessage,
    recoverSigner: recoverPublicPrivateSendOrderSigner,
    scheduleMonitor: scheduleRheaSwapTransactionMonitorRetry
  })
  return productionAuth
}

export async function authorizePublicPrivateSendOrderStatus(quoteHandle: string): Promise<void> {
  await getProductionAuth().authorize(quoteHandle)
}

export async function needsPublicPrivateSendOrderStatusAuth(quoteHandle: string): Promise<boolean> {
  return getProductionAuth().needsAuth(quoteHandle)
}
