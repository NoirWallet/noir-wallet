import { resolveEvmAddressRole } from '@/core/accounts/evm-address-role'
import { isNearIncognitoQuoteSender } from '@/core/chains/near/near-incognito-move'
import {
  assertPrivateQuoteRoute,
  parseRheaSwapQuoteRequest,
  type PrivateQuotePurpose
} from '@/core/transactions/rhea-swap/rhea-swap-model'
import type { AccountNetworksCatalog } from './account-networks'
import type { RheaSwapService } from '@/services/swap/providers/rhea/background/service'
import type { AccountContextTransitionCoordinator } from './account-context-transition'

export async function quoteAccountSwap(options: {
  request: unknown
  purpose: PrivateQuotePurpose | undefined
  zcashFundingSource: unknown
  readCatalog: () => Promise<AccountNetworksCatalog | null>
  transition: AccountContextTransitionCoordinator
  service: Pick<RheaSwapService, 'quote'>
}) {
  const { result } = await options.transition.runActiveOperation(async () => {
    const request = parseRheaSwapQuoteRequest(options.request)
    const catalog = await options.readCatalog()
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
    const quote = options.service.quote(request, undefined, scope)
    if (purpose === 'wallet-swap') return { result: quote }
    return { result: await quote }
  })
  return result
}
