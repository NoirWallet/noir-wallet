import { isAddress } from 'viem'
import type { EvmNetworkConfig } from '@/config/networks'
import type {
  PagePaymentAsset,
  PagePaymentRequest,
  PagePaymentView
} from '@/config/page-zec-payment'
import type { SwapToken } from '@/core/services/intents-api'
import { resolveIntentsEvmAssets } from '@/core/services/intents-evm-assets'
import type { PagePaymentRead } from '@/lib/page-payment'
import {
  resolveZcashPaymentAsset,
  reviewZcashPayment,
  type EvmDAppZcashPaymentPort,
  type ZcashPaymentReviewHandlers
} from './evm-dapp-zcash-payment'
import type { ZcashFundingScope } from './task-funding-loop'

const STABLECOINS = new Set(['USDT', 'USDC'])

interface PagePaymentTab {
  readonly id: number
  readonly origin: string
  readonly windowId?: number
  readonly favIconUrl?: string
  readonly read: () => Promise<PagePaymentRead | null>
}

interface PageZecPaymentDeps {
  readonly port: Pick<EvmDAppZcashPaymentPort, 'prepare' | 'resume'>
  readonly networks: () => readonly EvmNetworkConfig[]
  readonly tokens: () => readonly SwapToken[]
  // A tab by its ID, or the one the user is looking at. Null when it is not a web page.
  readonly readTab: (id?: number) => Promise<PagePaymentTab | null>
  // The unlocked software account whose ZEC pays, and its own EVM addresses.
  readonly readAccount: () => Promise<Readonly<{
    scope: ZcashFundingScope
    addresses: readonly string[]
  }> | null>
  readonly getCode: (network: EvmNetworkConfig, address: string) => Promise<string>
  readonly requestApproval: (
    tab: PagePaymentTab,
    data: Readonly<Record<string, unknown>>,
    handlers: ZcashPaymentReviewHandlers
  ) => Promise<unknown>
}

/** Pays the address a page shows, for sites that never ask the wallet to pay them. */
export function createPageZecPayments(deps: PageZecPaymentDeps) {
  const listAssets = (): readonly PagePaymentAsset[] => {
    const networks = deps.networks()
    const tokens = deps.tokens()
    const stablecoins = resolveIntentsEvmAssets(tokens, networks).filter(asset =>
      STABLECOINS.has(asset.symbol)
    )
    return networks.flatMap(network =>
      [
        ...stablecoins
          .filter(asset => asset.chainId === network.chainId)
          .map(asset => asset.contractAddress.toLowerCase()),
        null
      ].flatMap(tokenContract => {
        const asset = resolveZcashPaymentAsset(tokens, networks, network.chainId, tokenContract)
        return asset
          ? [
              {
                chainId: network.chainId,
                chainName: network.displayName,
                iconChain: network.iconChain,
                tokenContract,
                assetId: asset.assetId,
                symbol: asset.symbol,
                decimals: asset.decimals,
                ...(asset.iconUrl ? { iconUrl: asset.iconUrl } : {})
              }
            ]
          : []
      })
    )
  }

  /** The one payment a page asks for, or null when it shows none, or several addresses. */
  const readFound = async (
    tab: PagePaymentTab,
    ownAddresses: readonly string[]
  ): Promise<PagePaymentView['found']> => {
    const assets = listAssets()
    const page = await tab.read().catch(() => null)
    const known = new Set(
      [...ownAddresses, ...assets.map(asset => asset.tokenContract ?? '')].map(address =>
        address.toLowerCase()
      )
    )
    // A mixed-case address carries its own checksum, which isAddress verifies.
    const candidates = (page?.candidates ?? []).filter(
      ({ recipient }) => isAddress(recipient) && !known.has(recipient.toLowerCase())
    )
    const [payment] = candidates
    // An address with no amount beside it may have nothing to do with a payment.
    if (candidates.length !== 1 || payment.symbol === null) return null
    return {
      recipient: payment.recipient,
      amount: payment.amount,
      asset:
        (payment.amount &&
          assets.find(
            asset => asset.chainId === page?.chainId && asset.symbol === payment.symbol
          )) ||
        null
    }
  }

  const describe = (found: PagePaymentView['found']) =>
    JSON.stringify(found && [found.recipient, found.amount, found.asset?.assetId])

  // What the user compared with the page. An invoice that changes since then must be read again.
  let shown: Readonly<{ tabId: number; payment: string }> | null = null

  return {
    async read(): Promise<PagePaymentView | null> {
      const [tab, account] = await Promise.all([deps.readTab(), deps.readAccount()])
      if (!tab || !account) return null
      const found = await readFound(tab, account.addresses)
      shown = { tabId: tab.id, payment: describe(found) }
      return {
        origin: tab.origin,
        host: new URL(tab.origin).host,
        favicon: tab.favIconUrl ?? '',
        assets: listAssets(),
        found
      }
    },

    async pay(request: PagePaymentRequest): Promise<boolean> {
      const checked = shown
      const account = await deps.readAccount()
      if (!account) throw new Error('This account cannot pay with ZEC.')
      const requireSamePage = async (): Promise<PagePaymentTab> => {
        const tab = checked && (await deps.readTab(checked.tabId))
        if (
          tab?.origin !== request.origin ||
          describe(await readFound(tab, account.addresses)) !== checked?.payment
        ) {
          throw new Error('The page changed. Read it again before paying.')
        }
        return tab
      }
      const tab = await requireSamePage()
      const network = deps.networks().find(item => item.chainId === request.chainId)
      const asset = listAssets().find(
        item => item.chainId === request.chainId && item.tokenContract === request.tokenContract
      )
      if (!network || !asset) throw new Error('ZEC cannot pay in this currency.')
      const { recipient } = request
      if (
        !isAddress(recipient) ||
        /^0x0{40}$/i.test(recipient) ||
        listAssets().some(item => item.tokenContract === recipient.toLowerCase())
      ) {
        throw new Error('This is not an address that can be paid.')
      }
      // A contract may refuse coins sent on their own.
      if (asset.tokenContract === null && (await deps.getCode(network, recipient)) !== '0x') {
        throw new Error('This address belongs to a contract. Pay it from its own site.')
      }
      const input = Object.freeze({
        purpose: 'payment' as const,
        origin: request.origin,
        scope: account.scope,
        chainId: request.chainId,
        tokenContract: request.tokenContract,
        recipient,
        amountRaw: request.amountRaw
      })
      // Shops give an address for one payment: a second one would be lost.
      const earlier = await deps.port.resume(input)
      if (earlier) {
        throw new Error(
          earlier.state === 'pending'
            ? 'This payment is already on its way.'
            : 'You already paid this amount to this address today.'
        )
      }
      const payment = await deps.port.prepare(input)
      if (!payment) throw new Error('There is no ZEC to pay with.')
      return reviewZcashPayment({
        payment,
        data: {
          chainName: network.displayName,
          iconChain: network.iconChain,
          ...(tab.favIconUrl ? { favicon: tab.favIconUrl } : {}),
          faviconPageUrl: tab.origin
        },
        show: (data, handlers) => deps.requestApproval(tab, data, handlers),
        beforeSend: async () => {
          const current = await deps.readAccount()
          if (
            current?.scope.keyDomainId !== account.scope.keyDomainId ||
            current.scope.accountId !== account.scope.accountId
          ) {
            throw new Error('The active account changed. Try again.')
          }
          await requireSamePage()
        }
      })
    }
  }
}
