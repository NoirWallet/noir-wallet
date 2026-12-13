import { DEFAULT_FEE_TIER } from '@/config/fee'
import { ZEC_DECIMALS } from '@/config/wallet'
import { isAccountNetworkEnabled } from '@/core/wallet/account-network-selection'
import { isBonsaiEnabled } from '@/infrastructure/chains/rpc-endpoints'
import { marginalFeeForTier } from '@/core/zcash/fee-policy'
import { formatBaseUnitDecimalAmount } from '@/lib/number-format'
import { parseSendAmount } from '@/popup/services/send-transfer-model'
import type { SendTransactionParams } from '@/popup/hooks/useTransaction'
import { captureActiveAccountScope } from '@/popup/lib/active-account-scope'
import { zcashWalletRuntimeClient } from '@/popup/services/zcash-wallet-runtime-client'
import { useWalletStore } from '@/store/wallet-store'
import type { AccountData, Network, Nu8PaymentReview, WalletItem } from '@/types/wallet'

export type MigrationSource = 'transparent' | 'shielded'

export function unshieldDestinations(legacy: string, migration: MigrationContext) {
  return [
    { source: 'bonsai', address: migration.to, migration },
    { source: 'transparent', address: legacy, migration: null }
  ] as const
}

export function migrationPath(source: MigrationSource) {
  return `/quantum-safe?source=${source}`
}

export type MigrationDraft = Readonly<{ kind: 'exact' | 'max'; amount: string }>

export function migrationEntryState(
  backgroundLocation: { pathname: string; search: string },
  draft: MigrationDraft = { kind: 'exact', amount: '' }
) {
  return { backgroundLocation, ...draft }
}

export function readMigrationSource(params: URLSearchParams): MigrationSource | null {
  const [source, duplicate] = params.getAll('source')
  return duplicate === undefined && (source === 'transparent' || source === 'shielded')
    ? source
    : null
}

export function migrationAddresses(
  network: Network,
  wallet: WalletItem | null | undefined,
  account: AccountData | null | undefined,
  source: MigrationSource
): MigrationContext | null {
  if (
    !wallet ||
    wallet.privateKeyScope ||
    (wallet.keySource ?? 'software') !== 'software' ||
    !account ||
    !isAccountNetworkEnabled(account, network, 'zcash') ||
    !isBonsaiEnabled(network)
  )
    return null
  const addresses = account.networkAddresses?.[network] ?? account.addresses
  const from = addresses[source]
  const to = addresses.bonsai
  return from && to && from !== to
    ? { network, walletId: wallet.id, accountId: account.id, source, from, to }
    : null
}

export interface MigrationContext {
  readonly network: Network
  readonly walletId: string
  readonly accountId: string
  readonly source: MigrationSource
  readonly from: string
  readonly to: string
}

export interface MigrationQuote {
  readonly recipient: string
  readonly amountZats: string
  readonly nu8: Nu8PaymentReview
  readonly marginalFeeZats: number
  readonly feeQuoteId: string
  readonly expiresAt: number
}

export function parseMigrationAmount(value: string): string | null {
  const amount = parseSendAmount(value, ZEC_DECIMALS)
  return amount && amount.length <= 16 ? amount : null
}

function assertMigrationScope(context: MigrationContext) {
  const active = captureActiveAccountScope()
  const store = useWalletStore.getState()
  const addresses = migrationAddresses(
    context.network,
    store.getCurrentWallet(),
    store.getCurrentAccount(),
    context.source
  )
  if (
    !active ||
    active.network !== context.network ||
    active.walletId !== context.walletId ||
    active.accountId !== context.accountId ||
    addresses?.from !== context.from ||
    addresses.to !== context.to
  ) {
    throw new Error('Active account changed. Open migration again.')
  }
  return active.accountKey
}

export async function quoteMigration(
  context: MigrationContext,
  draft: MigrationDraft | { kind: 'max' }
): Promise<MigrationQuote> {
  assertMigrationScope(context)
  const feeQuote = await zcashWalletRuntimeClient.getFeeQuote()
  assertMigrationScope(context)
  const marginalFeeZats = marginalFeeForTier(DEFAULT_FEE_TIER, feeQuote.standardMarginalFeeZats)
  const { amountZats, nu8 } = await zcashWalletRuntimeClient.quoteReceiverTransfer({
    amount: draft.kind === 'exact' ? draft.amount : undefined,
    intent: 'migration',
    sourceAddress: context.from,
    to: context.to,
    fundingSource: context.source,
    marginalFeeZats,
    feeQuote
  })
  assertMigrationScope(context)
  assertMigrationQuoteCurrent(feeQuote.expiresAt)
  return {
    recipient: context.to,
    amountZats,
    nu8,
    marginalFeeZats,
    feeQuoteId: feeQuote.id,
    expiresAt: feeQuote.expiresAt
  }
}

function assertMigrationQuoteCurrent(expiresAt: number) {
  if (expiresAt <= Date.now()) throw new Error('The quote expired. Review a new quote.')
}

export function migrationSubmissionParams(
  context: MigrationContext,
  quote: MigrationQuote,
  acknowledged: boolean
): SendTransactionParams {
  const accountKey = assertMigrationScope(context)
  assertMigrationQuoteCurrent(quote.expiresAt)
  if (context.source === 'shielded' && !acknowledged) {
    throw new Error('Confirm that the migrated amount will be public.')
  }
  const { nu8 } = quote
  if (
    nu8.intent !== 'migration' ||
    nu8.sourceAddress !== context.from ||
    quote.recipient !== context.to
  ) {
    throw new Error('Migration accounts changed. Review again.')
  }
  return {
    expectedAccountKey: accountKey,
    to: context.to,
    from: context.from,
    fromType: context.source,
    amount: formatBaseUnitDecimalAmount(quote.amountZats, ZEC_DECIMALS),
    fee: formatBaseUnitDecimalAmount(nu8.feeZats, ZEC_DECIMALS),
    marginalFeeZats: quote.marginalFeeZats,
    feeQuoteId: quote.feeQuoteId,
    feeTier: DEFAULT_FEE_TIER,
    nu8
  }
}
