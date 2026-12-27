import { useMemo } from 'react'
import { useSearchParams } from 'react-router-dom'
import { useWalletStore } from '@/store/wallet-store'
import { useActiveAccountNetworks } from '@/popup/hooks/useActiveAccountNetworks'
import { resolveCrossChainPrivateWithdrawRoute } from '@/services/workflows/private-balance-transfer'
import { useLockedQuoteFlow } from '@/popup/pages/transactions/locked-page/hooks/use-locked-quote-flow'
import { readIncognitoTransferRoute } from '../route'

export function useIncognitoTransfer() {
  const [params] = useSearchParams()
  const route = readIncognitoTransferRoute(params)
  const currentNetwork = useWalletStore(state => state.currentNetwork)
  const { activeAccount } = useActiveAccountNetworks({ retryOnError: true })
  const {
    privateTransfer,
    crossChainWithdraw,
    privateDestination,
    privateFundingRequestId,
    balanceTransfer,
    destinationChain,
    destinationAsset,
    sourceAssetId
  } = route
  const withdrawRoute =
    crossChainWithdraw && activeAccount
      ? resolveCrossChainPrivateWithdrawRoute(params, activeAccount, currentNetwork === 'mainnet')
      : null
  const purpose = crossChainWithdraw
    ? ('private-cross-chain-withdraw' as const)
    : privateFundingRequestId
      ? ('confidential-funding' as const)
      : privateDestination
        ? ('public-private-move' as const)
        : ('private-transfer' as const)
  const sourceMode = privateDestination || privateFundingRequestId ? 'main' : 'private'
  const destinationMode = crossChainWithdraw
    ? 'main'
    : privateTransfer && !balanceTransfer
      ? 'main'
      : 'private'
  const destinationMatch =
    privateDestination || privateFundingRequestId || crossChainWithdraw
      ? ('confidential-funding' as const)
      : ('same-source' as const)
  const config = useMemo(
    () => ({
      purpose,
      sourceMode: sourceMode as 'main' | 'private',
      destinationMode: destinationMode as 'main' | 'private',
      sourceAssetId,
      destinationAssetId:
        withdrawRoute?.destinationAssetId ??
        destinationAsset ??
        (privateTransfer ? sourceAssetId : null),
      destinationChain: withdrawRoute?.destinationApiChainId ?? destinationChain,
      destinationMatch,
      recipient: crossChainWithdraw ? (withdrawRoute?.recipient ?? '') : (route.recipient ?? ''),
      amount: route.amount,
      autoReview: route.autoReview,
      maximum: route.maximum,
      customRecipient: crossChainWithdraw || Boolean(privateTransfer && route.recipient),
      allowRecipientEdit:
        privateTransfer &&
        !balanceTransfer &&
        !crossChainWithdraw &&
        !privateDestination &&
        !privateFundingRequestId,
      quoteBlocked: crossChainWithdraw && !withdrawRoute,
      confidentiality: 'basic' as const,
      privateTransfer,
      privateBalanceTransfer: balanceTransfer,
      privateFundingRequestId,
      minimumOutputRaw: route.minimumOutputRaw,
      filterConfidentialFunding: Boolean(privateDestination || privateFundingRequestId),
      resultActionName: privateTransfer ? 'Transfer' : 'Transfer',
      allowCombinedApproval: false
    }),
    [
      balanceTransfer,
      destinationAsset,
      destinationChain,
      destinationMatch,
      destinationMode,
      privateDestination,
      privateFundingRequestId,
      privateTransfer,
      purpose,
      route.amount,
      route.autoReview,
      route.maximum,
      route.minimumOutputRaw,
      route.recipient,
      sourceAssetId,
      sourceMode,
      withdrawRoute
    ]
  )
  const flow = useLockedQuoteFlow(config)
  const title = privateFundingRequestId
    ? 'Add gas'
    : balanceTransfer
      ? privateTransfer
        ? 'Withdraw'
        : 'Deposit'
      : 'Send'

  return {
    flow,
    title
  }
}
