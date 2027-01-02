import { ZEC_ZCASH_ASSET } from '@/config/intents'
import type { EvmNetworkConfig } from '@/config/networks'
import { ZEC_DECIMALS } from '@/config/wallet'
import { Eip1193ProviderError } from '@/core/dapp/eip1193'
import type { SwapToken } from '@/core/services/intents-api'
import {
  isDeprecatedIntentsToken,
  resolveIntentsEvmAssets,
  resolveIntentsEvmChainId
} from '@/core/services/intents-evm-assets'
import type { TaskFundingAsset } from '@/core/services/task-funding/task-funding-model'
import {
  ZCASH_PAYMENT_RETENTION_MS,
  zcashPaymentStorageKey,
  type ZcashPaymentRecord,
  type ZcashPaymentStore
} from './evm-dapp-zcash-payment-store'
import type { ZcashFundingScope } from './task-funding-loop'
import { InsufficientZecError, ZecNotSentError } from './task-zcash-funding'
import type { ZecPaymentBalances, ZecPaymentPort, ZecPaymentSource } from './zec-payment-sources'

const DEFAULT_SLIPPAGE_BPS = 100
// Halved once the ZEC arrived, when the site is seconds away from being paid.
const DEFAULT_POLL_MS = 3_000
const DEFAULT_WAIT_MS = 30 * 60_000
// Long after a quote expires, ZEC that never arrived can no longer be mined.
const UNPAID_AFTER_MS = 60 * 60_000
// 1Click refuses to deliver less than about a dollar to an EVM chain.
const MINIMUM_FUNDING_USD = 2
// Beyond fees, slippage and slightly old prices, the quote is bad.
const MAXIMUM_COST_RATIO = 1.15
const MAXIMUM_COST_MARGIN_USD = 1
// A quote shown again must leave time to read it and pay.
const MINIMUM_QUOTE_LIFE_MS = 5 * 60_000

interface Quoted {
  readonly source: ZecPaymentSource
  readonly quoteId: string | null
  readonly expiresAt: number
  readonly approvalData: Readonly<Record<string, unknown>>
}

export interface EvmDAppZcashPaymentInput {
  // `funding` tops up the user's own account for a contract call that follows.
  readonly purpose: 'payment' | 'funding'
  readonly origin: string
  readonly scope: ZcashFundingScope
  readonly chainId: string
  // null is the chain's native coin.
  readonly tokenContract: string | null
  readonly recipient: string
  readonly amountRaw: string
}

export interface EvmDAppZcashPayment {
  readonly approvalData: () => Readonly<Record<string, unknown>>
  readonly select: (source: ZecPaymentSource) => Promise<void>
  /** Sends the ZEC of the quote the user approved. Rejects only when nothing was sent. */
  readonly send: (quoteId: unknown) => Promise<void>
  readonly settle: () => Promise<string>
  /** Ends the review and resolves with whether ZEC was sent. Nothing can be sent afterwards. */
  readonly close: () => Promise<boolean>
}

type EarlierZcashPayment =
  | { readonly state: 'pending'; readonly settle: () => Promise<string> }
  | {
      readonly state: 'delivered'
      readonly destinationHash: string
      readonly approvalData: Readonly<Record<string, unknown>>
    }

export interface EvmDAppZcashPaymentPort {
  /** The same payment, already sent, that the site never got an answer for. */
  readonly resume: (input: EvmDAppZcashPaymentInput) => Promise<EarlierZcashPayment | null>
  /** Quotes a payment, or resolves with null when the wallet has no ZEC route or no ZEC for it. */
  readonly prepare: (input: EvmDAppZcashPaymentInput) => Promise<EvmDAppZcashPayment | null>
  /** The site has its answer: the same request is a new payment from now on. */
  readonly answered: (input: EvmDAppZcashPaymentInput) => Promise<void>
  readonly recover: () => Promise<void>
}

interface ZcashPaymentAsset extends TaskFundingAsset {
  readonly iconUrl?: string
}

interface EvmDAppZcashPaymentDeps {
  readonly zcash: ZecPaymentPort
  readonly store: ZcashPaymentStore
  readonly resolveAsset: (chainId: string, tokenContract: string | null) => ZcashPaymentAsset | null
  readonly readPrice: (protocolAssetId: string) => Promise<number | null>
  readonly pollMs?: number
  readonly waitMs?: number
}

function usdValue(raw: string, decimals: number, price: number | null): number | null {
  const value = (Number(raw) / 10 ** decimals) * (price ?? 0)
  return Number.isFinite(value) && value > 0 ? value : null
}

function rawForUsd(asset: TaskFundingAsset, price: number | null, usd: number): string | null {
  const units = (usd / (price ?? 0)) * 1e9
  return Number.isFinite(units) && units >= 1
    ? ((BigInt(Math.ceil(units)) * 10n ** BigInt(asset.decimals)) / 10n ** 9n).toString()
    : null
}

/** The 1Click asset for a site's token or native coin, or null when 1Click does not deliver it. */
export function resolveZcashPaymentAsset(
  tokens: readonly SwapToken[],
  networks: readonly EvmNetworkConfig[],
  chainId: string,
  tokenContract: string | null
): ZcashPaymentAsset | null {
  if (tokenContract !== null) {
    const assetId = `${chainId}/erc20:${tokenContract.toLowerCase()}`
    const asset = resolveIntentsEvmAssets(tokens, networks).find(item => item.assetId === assetId)
    return asset
      ? Object.freeze({
          assetId,
          protocolAssetId: asset.protocolAssetId,
          chainName: asset.blockchain,
          symbol: asset.symbol,
          decimals: asset.decimals,
          mint: asset.contractAddress,
          ...(asset.iconUrl ? { iconUrl: asset.iconUrl } : {})
        })
      : null
  }
  const currency = networks.find(network => network.chainId === chainId)?.nativeCurrency
  if (!currency) return null
  const token = tokens.find(
    item =>
      !item.contractAddress &&
      !isDeprecatedIntentsToken(item) &&
      item.symbol === currency.symbol &&
      item.decimals === currency.decimals &&
      resolveIntentsEvmChainId(item.blockchain, networks) === chainId
  )
  return token
    ? Object.freeze({
        assetId: `${chainId}/slip44:${currency.slip44Reference}`,
        protocolAssetId: token.assetId,
        chainName: token.blockchain,
        symbol: currency.symbol,
        decimals: currency.decimals,
        mint: null,
        ...(token.icon ? { iconUrl: token.icon } : {})
      })
    : null
}

export interface ZcashPaymentReviewHandlers {
  readonly onZecSourceChange: (source: ZecPaymentSource) => Promise<unknown>
  readonly onSubmit: (quoteId: unknown) => Promise<unknown>
}

/** Shows the payment window until it is paid or closed. Resolves with whether ZEC was sent. */
export async function reviewZcashPayment(input: {
  readonly payment: EvmDAppZcashPayment
  readonly data: Readonly<Record<string, unknown>>
  readonly show: (
    data: Readonly<Record<string, unknown>>,
    handlers: ZcashPaymentReviewHandlers
  ) => Promise<unknown>
  readonly beforeSend: () => Promise<void>
}): Promise<boolean> {
  const { payment, data, show, beforeSend } = input
  const review = () => ({ ...data, ...payment.approvalData() })
  let sent = false
  try {
    await show(review(), {
      onZecSourceChange: async source => {
        await payment.select(source)
        return review()
      },
      onSubmit: async quoteId => {
        await beforeSend()
        await payment.send(quoteId)
        // An undefined answer would not reach the window.
        return null
      }
    })
  } finally {
    // Only sent ZEC counts: a window that closes while sending still paid.
    sent = await payment.close()
  }
  return sent
}

async function paymentId(input: EvmDAppZcashPaymentInput): Promise<string> {
  const value = JSON.stringify([
    input.purpose,
    input.origin,
    input.scope.network,
    input.scope.keyDomainId,
    input.scope.accountId,
    input.chainId,
    input.tokenContract?.toLowerCase() ?? null,
    input.recipient.toLowerCase(),
    // What a contract call needs moves with the price of gas.
    input.purpose === 'payment' ? input.amountRaw : null
  ])
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('')
}

/** Pays a site's transfer with ZEC: 1Click delivers the exact amount on the site's chain. */
export function createEvmDAppZcashPaymentPort(
  deps: EvmDAppZcashPaymentDeps
): EvmDAppZcashPaymentPort {
  const { zcash, store, pollMs = DEFAULT_POLL_MS, waitMs = DEFAULT_WAIT_MS } = deps
  const settling = new Map<string, Promise<string>>()
  // One review at a time for each site, by its origin.
  const reviewing = new Set<string>()
  const requireNoReview = (origin: string) => {
    if (reviewing.has(origin)) {
      throw new Eip1193ProviderError(
        -32002,
        'A payment for this site is already open in Noir Wallet.'
      )
    }
  }

  const follow = async (record: ZcashPaymentRecord): Promise<string> => {
    const { id, quoteId, scope } = record
    const deadline = Date.now() + waitMs
    let phase = record.phase
    let seen = record.seen === true
    while (Date.now() < deadline) {
      // A status that cannot be read says nothing about the payment.
      const status = await zcash.status(scope, quoteId).catch(() => null)
      if (status?.state === 'success' && status.destinationHash) {
        await store.update(id, quoteId, {
          phase: 'delivered',
          destinationHash: status.destinationHash
        })
        return status.destinationHash
      }
      const unpaid =
        status?.state === 'pending' &&
        !status.unread &&
        !status.seen &&
        !status.swapping &&
        Date.now() > status.expiresAt + UNPAID_AFTER_MS
      if (status?.state === 'refunded' || status?.state === 'failed' || unpaid) {
        await store.update(id, quoteId, {
          phase: status?.state === 'refunded' ? 'refunded' : 'failed'
        })
        throw new Eip1193ProviderError(
          -32000,
          'The ZEC payment did not go through. Open Activity in Noir Wallet to follow the refund.'
        )
      }
      if (status?.state === 'pending') {
        const next = status.swapping ? 'swapping' : 'confirming'
        const noticed = status.seen === true && !seen
        if (next !== phase || noticed) {
          await store.update(id, quoteId, { phase: next, ...(noticed ? { seen: true } : {}) })
        }
        phase = next
        seen ||= noticed
      }
      await new Promise(resolve => setTimeout(resolve, phase === 'swapping' ? pollMs / 2 : pollMs))
    }
    throw new Eip1193ProviderError(
      -32000,
      'The ZEC payment is still on its way. Open Activity in Noir Wallet before paying again.'
    )
  }

  /** One follower per payment, however many callers wait for it. */
  const settle = (record: ZcashPaymentRecord): Promise<string> => {
    const active = settling.get(record.id)
    if (active) return active
    const operation = follow(record).finally(() => {
      if (settling.get(record.id) === operation) settling.delete(record.id)
    })
    operation.catch(() => {})
    settling.set(record.id, operation)
    return operation
  }

  const isOnItsWay = async (record: ZcashPaymentRecord): Promise<boolean> => {
    if (record.phase === 'confirming' || record.phase === 'swapping') return true
    if (record.phase !== 'sending') return false
    // The browser closed while sending: only the spend record tells whether the ZEC left.
    return zcash.wasSent(record.scope, record.quoteId)
  }

  return {
    async resume(input) {
      const id = await paymentId(input)
      requireNoReview(input.origin)
      const record = await store.get(id)
      if (!record || record.answered) return null
      if (Date.now() - record.createdAt > ZCASH_PAYMENT_RETENTION_MS) {
        await store.remove(id)
        return null
      }
      if (record.phase === 'delivered') {
        return {
          state: 'delivered',
          destinationHash: record.destinationHash!,
          approvalData: record.approvalData
        }
      }
      if (await isOnItsWay(record)) return { state: 'pending', settle: () => settle(record) }
      await store.remove(id)
      return null
    },

    async prepare(input) {
      const asset = deps.resolveAsset(input.chainId, input.tokenContract)
      if (!asset) return null
      const id = await paymentId(input)
      requireNoReview(input.origin)
      reviewing.add(input.origin)
      const { scope } = input
      let amountRaw = input.amountRaw
      let current: Quoted | undefined
      const quotes = new Map<ZecPaymentSource, Quoted>()
      let sent: ZcashPaymentRecord | null = null
      let sending: Promise<void> | null = null
      let closed = false

      /** What the ZEC of a quote is worth. Refuses a quote far above what the payment is worth. */
      const costInUsd = async (amountZats: string): Promise<number | null> => {
        const read = (assetId: string) => deps.readPrice(assetId).catch(() => null)
        const [zecPrice, price] = await Promise.all([
          read(ZEC_ZCASH_ASSET),
          read(asset.protocolAssetId)
        ])
        const cost = usdValue(amountZats, ZEC_DECIMALS, zecPrice)
        const worth = usdValue(amountRaw, asset.decimals, price)
        if (
          cost !== null &&
          worth !== null &&
          cost > worth * MAXIMUM_COST_RATIO + MAXIMUM_COST_MARGIN_USD
        ) {
          throw new Error('This quote costs far more than the payment is worth. Try again later.')
        }
        return cost
      }

      const quote = async (
        source: ZecPaymentSource,
        balances: ZecPaymentBalances
      ): Promise<Quoted> => {
        const shared = {
          purpose: input.purpose,
          recipient: input.recipient,
          amountRaw,
          asset: {
            assetId: asset.assetId,
            symbol: asset.symbol,
            decimals: asset.decimals,
            blockchain: asset.chainName,
            ...(asset.iconUrl ? { iconUrl: asset.iconUrl } : {})
          },
          source,
          balances,
          progressKey: zcashPaymentStorageKey(id)
        }
        try {
          const quoted = await zcash.quote({
            scope,
            recipient: input.recipient,
            exactOutputRaw: amountRaw,
            destination: asset,
            slippageBps: DEFAULT_SLIPPAGE_BPS,
            source
          })
          const amountUsd = await costInUsd(quoted.amountRaw).catch(async error => {
            await zcash.discard(quoted.quoteId).catch(() => {})
            throw error
          })
          return {
            source,
            expiresAt: quoted.expiresAt,
            quoteId: quoted.quoteId,
            approvalData: Object.freeze({
              ...shared,
              quoteId: quoted.quoteId,
              amountZats: quoted.amountRaw,
              ...(amountUsd === null ? {} : { amountUsd }),
              feeZats: quoted.feeRaw,
              expiresAt: quoted.expiresAt
            })
          }
        } catch (error) {
          if (!(error instanceof InsufficientZecError)) throw error
          // Shown rather than hidden: the user learns how much ZEC the payment needs.
          const amountZats = error.requiredZats ?? current?.approvalData.amountZats
          if (amountZats === undefined) throw error
          return {
            source,
            expiresAt: 0,
            quoteId: null,
            approvalData: Object.freeze({ ...shared, amountZats })
          }
        }
      }

      const quoteBest = async (balances: ZecPaymentBalances): Promise<Quoted> => {
        if (BigInt(balances.instant ?? '0') > 0n) {
          const instant = await quote('instant', balances).catch(() => null)
          if (instant?.quoteId) return instant
        }
        const shielded = await quote('shielded', balances)
        return shielded.quoteId === null &&
          BigInt(balances.transparent) >= BigInt(String(shielded.approvalData.amountZats))
          ? quote('transparent', balances)
          : shielded
      }

      try {
        // The same request may have been paid since it was last looked up.
        const earlier = await store.get(id)
        if (earlier && !earlier.answered && (await isOnItsWay(earlier))) {
          throw new Eip1193ProviderError(-32002, 'This ZEC payment is already on its way.')
        }
        if (input.purpose === 'funding') {
          const price = await deps.readPrice(asset.protocolAssetId).catch(() => null)
          const minimum = rawForUsd(asset, price, MINIMUM_FUNDING_USD)
          if (minimum && BigInt(minimum) > BigInt(amountRaw)) amountRaw = minimum
        }
        const balances = await zcash.balances(scope)
        const total = Object.values(balances).reduce((sum, raw) => sum + BigInt(raw), 0n)
        if (total === 0n) {
          reviewing.delete(input.origin)
          return null
        }
        current = await quoteBest(balances)
      } catch (error) {
        reviewing.delete(input.origin)
        throw error
      }

      const send = async (quoteId: string, approvalData: Readonly<Record<string, unknown>>) => {
        const record: ZcashPaymentRecord = {
          schemaVersion: 1,
          id,
          quoteId,
          scope,
          phase: 'sending',
          approvalData,
          createdAt: Date.now()
        }
        // Recorded first: a browser that closes from here on can still find the payment.
        await store.put(record)
        try {
          await zcash.send(scope, quoteId)
        } catch (error) {
          const nothingSent =
            error instanceof ZecNotSentError ||
            !(await zcash.wasSent(scope, quoteId).catch(() => true))
          if (nothingSent) {
            await store.remove(id)
            throw error
          }
        }
        sent = record
        const phase = approvalData.source === 'instant' ? 'swapping' : 'confirming'
        await store.update(id, quoteId, { phase }).catch(() => {})
        void settle({ ...record, phase })
      }

      let selected: Quoted = current
      // A quote whose send failed cannot be sent again.
      const spent = new Set<string>()
      const discardUnused = () =>
        Promise.all(
          [...quotes.values()].map(({ quoteId }) =>
            quoteId && quoteId !== sent?.quoteId ? zcash.discard(quoteId).catch(() => {}) : null
          )
        )
      return {
        approvalData: () => selected.approvalData,
        async select(source) {
          if (selected.quoteId === null || !spent.has(selected.quoteId)) {
            quotes.set(selected.source, selected)
          }
          const known = quotes.get(source)
          const next =
            known && known.expiresAt > Date.now() + MINIMUM_QUOTE_LIFE_MS
              ? known
              : await quote(source, await zcash.balances(scope))
          quotes.set(source, next)
          if (closed || sending) {
            if (closed) await discardUnused()
            throw new Error('The ZEC payment can no longer change')
          }
          selected = next
        },
        send(quoteId) {
          if (closed || sending || selected.quoteId === null || quoteId !== selected.quoteId) {
            return Promise.reject(new Error('This ZEC payment changed; review it again'))
          }
          const used = selected.quoteId
          sending = send(used, selected.approvalData).catch(error => {
            sending = null
            spent.add(used)
            quotes.delete(selected.source)
            throw error
          })
          return sending
        },
        settle: () =>
          sent ? settle(sent) : Promise.reject(new Error('The ZEC payment was not sent')),
        async close() {
          closed = true
          await sending?.catch(() => {})
          quotes.set(selected.source, selected)
          await discardUnused()
          reviewing.delete(input.origin)
          return sent !== null
        }
      }
    },

    async answered(input) {
      const id = await paymentId(input)
      const record = await store.get(id)
      if (record) await store.update(id, record.quoteId, { answered: true })
    },

    async recover() {
      for (const record of await store.list()) {
        if (!record.answered && (await isOnItsWay(record).catch(() => false))) void settle(record)
      }
    }
  }
}
