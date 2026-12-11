import { resolveEvmAddressRole } from '@/core/accounts/evm-address-role'
import { isNearIncognitoQuoteSender } from '@/core/chains/near/near-incognito-move'
import type { AccountContextPorts, AccountNetworksCatalog } from '@/ports/runtime/account-context'
import type { RheaSwapQuoteView } from '@/services/swap/providers/rhea'
import type { RheaSwapService } from '@/services/swap/providers/rhea/service'
import {
  assertPrivateQuoteRoute,
  parseRheaSwapQuoteRequest,
  type PrivateQuotePurpose
} from '@/services/swap/providers/rhea/model'

type QuoteService = Pick<RheaSwapService, 'quote'>

export interface AccountSwapQuoteInput {
  readonly request: unknown
  readonly purpose: PrivateQuotePurpose | undefined
  readonly zcashFundingSource?: unknown
  readonly catalog: AccountNetworksCatalog | null
  readonly service: QuoteService
}

/**
 * Validates the active account and starts a RHEA quote without taking the
 * account-operation lock. Callers that already hold the lock, such as best-price
 * selection, use this directly. The lock is not re-entrant.
 */
export function resolveAccountSwapQuote(
  options: AccountSwapQuoteInput
): Promise<RheaSwapQuoteView> {
  const request = parseRheaSwapQuoteRequest(options.request)
  const { catalog } = options
  if (!catalog && /^[1-9]\d*$/.test(request.fromChain)) {
    throw new Error('Wallet accounts are unavailable')
  }
  const account = catalog?.accounts.find(candidate => candidate.active) ?? null
  const privateSender =
    catalog &&
    resolveEvmAddressRole(request.sender, `eip155:${request.fromChain}`, catalog.accounts) ===
      'confidential'
  const nearPrivateSender = isNearIncognitoQuoteSender(request, account)
  const { purpose, zcashFundingSource } = options
  if (
    zcashFundingSource !== undefined &&
    ((purpose !== 'wallet-swap' && purpose !== 'private-swap') ||
      request.fromChain !== 'zcash' ||
      (zcashFundingSource !== 'transparent' && zcashFundingSource !== 'shielded') ||
      (purpose === 'private-swap' && zcashFundingSource !== 'shielded'))
  ) {
    throw new Error('Swap funding source is invalid.')
  }
  if (!purpose) throw new Error('Swap quote requires a reviewed route.')
  const privateZcashSource = purpose === 'private-swap' && request.fromChain === 'zcash'
  switch (purpose) {
    case 'wallet-swap':
    case 'public-cross-chain-send':
    case 'confidential-funding':
    case 'public-private-move':
      if (privateSender || nearPrivateSender) throw new Error('Swap source mode changed.')
      break
    case 'public-private-send':
      if (privateSender) throw new Error('Public Confidential Send requires Public funds.')
      break
    default:
      if (!privateSender && !privateZcashSource && !nearPrivateSender) {
        throw new Error('Private quote needs a reviewed route.')
      }
  }
  const fundingSource = privateZcashSource
    ? 'shielded'
    : purpose === 'wallet-swap' && request.fromChain === 'zcash'
      ? zcashFundingSource === 'shielded'
        ? 'shielded'
        : 'transparent'
      : undefined
  const scope = {
    walletId: account?.walletId ?? '',
    accountId: account?.accountId ?? '',
    purpose,
    ...(fundingSource && { zcashFundingSource: fundingSource })
  } satisfies NonNullable<Parameters<RheaSwapService['quote']>[2]>
  assertPrivateQuoteRoute(request, account, purpose, scope)
  return options.service.quote(request, undefined, scope)
}

/**
 * Quotes under the account-operation lock. A wallet swap releases the lock once
 * the quote has started so an account switch is not blocked on the provider.
 */
export function quoteAccountSwap(
  options: Omit<AccountSwapQuoteInput, 'catalog'> & {
    readonly readCatalog: () => Promise<AccountNetworksCatalog | null>
    readonly runActiveOperation: AccountContextPorts['runActiveOperation']
  }
): Promise<RheaSwapQuoteView> {
  return options
    .runActiveOperation(async () => {
      const quote = resolveAccountSwapQuote({
        ...options,
        catalog: await options.readCatalog()
      })
      if (options.purpose === 'wallet-swap') return { quote }
      return { quote: await quote }
    })
    .then(pending => pending.quote)
}
