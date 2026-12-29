import { useMemo } from 'react'
import { useLocation, useSearchParams } from 'react-router-dom'
import { useWalletStore } from '@/store/wallet-store'
import { getAccountDisplayName } from '@/lib/format'
import { useActiveAccountNetworks } from '@/popup/hooks/useActiveAccountNetworks'
import { resolveCrossChainPrivateWithdrawRoute } from '@/services/workflows/private-balance-transfer'
import { getNearBatchNetworkFee, getPreparedSwapNetworkFee } from '@/services/swap/swap-page-model'
import { useLockedQuoteFlow } from '@/popup/pages/transactions/locked-page/hooks/use-locked-quote-flow'
import { readIncognitoTransferRoute, readTransferFeeState } from '../route'

export function useIncognitoTransfer() {
  const [params] = useSearchParams()
  const { state } = useLocation()
  const carried = useMemo(() => readTransferFeeState(state), [state])
  const activityDomain = state?.activityDomain
  const route = readIncognitoTransferRoute(params)
  const currentNetwork = useWalletStore(state => state.currentNetwork)
  const accountDisplayNames = useWalletStore(state => state.accountDisplayNames)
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
  const destinationMode = crossChainWithdraw || privateTransfer ? 'main' : 'private'
  const destinationMatch =
    privateDestination ||
    privateFundingRequestId ||
    crossChainWithdraw ||
    (privateTransfer && balanceTransfer && destinationChain === 'near')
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
      activityDomain:
        balanceTransfer && (activityDomain === 'public' || activityDomain === 'private')
          ? activityDomain
          : undefined,
      allowGasStation: balanceTransfer && carried.gasPayer === 'station',
      initialGasPayer: balanceTransfer ? carried.gasPayer : null,
      initialFeeSelection: balanceTransfer ? carried.feeSelection : null,
      privateFundingRequestId,
      minimumOutputRaw: route.minimumOutputRaw,
      filterConfidentialFunding: Boolean(privateDestination || privateFundingRequestId),
      resultActionName: 'Transfer',
      allowCombinedApproval: false
    }),
    [
      activityDomain,
      balanceTransfer,
      carried,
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
  const { signingReview, preparedTransfer } = flow.state
  const sourceNetworkFee =
    (signingReview?.kind === 'batch' || signingReview?.kind === 'exchange') &&
    flow.walletOwnedSource
      ? getNearBatchNetworkFee(
          signingReview.review.networkFeeYocto,
          flow.walletOwnedSource.networkFeeAsset.metadata
        )
      : getPreparedSwapNetworkFee(preparedTransfer)
  const title = privateFundingRequestId
    ? 'Add gas'
    : balanceTransfer
      ? privateTransfer
        ? 'Withdraw'
        : 'Deposit'
      : 'Send'

  return {
    flow,
    accountName: activeAccount
      ? getAccountDisplayName(
          activeAccount.walletId,
          activeAccount.accountId,
          activeAccount.accountDisplayName,
          accountDisplayNames
        )
      : undefined,
    sourceNetworkFee,
    title
  }
}
