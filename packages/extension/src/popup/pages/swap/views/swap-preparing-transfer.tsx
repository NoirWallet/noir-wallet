import { formatSymbol } from '@/lib/format'
import { useNavigate } from '../../../provider/Router'
import { TransactionNotice } from '../../../components/transaction/TransactionNotice'
import { Skeleton } from '../../../components/ui/skeleton'
import { TransactionReviewView } from '@/popup/components/transaction/TransactionReviewView'
import { TransactionReviewParty } from '@/popup/components/transaction/TransactionReviewParty'
import { isRheaSwapQuoteFresh } from '@/popup/pages/swap/model/page-model'
import { readSwapPageRefs, readSwapPageView, setSwapPageState } from '../swap-page-store'
import type { SwapPageSources } from '../types'

export function SwapPreparingTransfer({
  actions,
  session,
  transferPreparationStatusError
}: SwapPageSources) {
  const { goBack } = useNavigate()
  const {
    isPrivateFunding,
    privateBalanceTransferRequested,
    publicPrivacySendRequested,
    quoteResult,
    resolvedRecipientAddress,
    reviewLiveQuote,
    swap,
    transferPreparationError,
    walletDestinationTarget
  } = readSwapPageView()
  const {
    accountDisplayName,
    balanceAction,
    privateFundingAmount,
    privateTransferAmount,
    privateTransferRecipient,
    walletOwnedSource
  } = session
  const { returnFromPublicPrivacySend } = actions
  const { autoReviewStartedScope } = readSwapPageRefs()
  return (
    <TransactionReviewView
      title={`Review ${publicPrivacySendRequested ? 'Send' : (balanceAction ?? 'Transfer')}`}
      showTitle={false}
      variant="figma"
      asset={
        swap.tokenIn
          ? {
              assetId: swap.tokenIn.assetId,
              symbol: formatSymbol(swap.tokenIn.symbol),
              icon: swap.tokenIn.icon ?? swap.tokenIn.coingeckoIcon ?? undefined,
              blockchain: swap.tokenIn.blockchain,
              nativeChain:
                swap.tokenIn.contractAddress == null ? swap.tokenIn.blockchain : undefined
            }
          : null
      }
      amount={swap.amountIn || privateFundingAmount || privateTransferAmount}
      network={walletOwnedSource?.chain.chain.displayName ?? ''}
      rows={[
        {
          label: publicPrivacySendRequested ? 'Send from' : 'From',
          content: walletOwnedSource ? (
            <TransactionReviewParty
              accountName={accountDisplayName}
              domain={isPrivateFunding || publicPrivacySendRequested ? 'public' : 'private'}
              address={walletOwnedSource.refundAddress}
              chain={walletOwnedSource.chain.chain}
            />
          ) : (
            <Skeleton className="h-4 w-32" />
          )
        },
        ...(privateBalanceTransferRequested
          ? [
              {
                label: 'To',
                content: (
                  <TransactionReviewParty
                    accountName={accountDisplayName}
                    domain={isPrivateFunding ? 'private' : 'public'}
                    address={resolvedRecipientAddress || privateTransferRecipient}
                    chain={walletDestinationTarget?.chain ?? walletOwnedSource?.chain.chain}
                  />
                )
              }
            ]
          : []),
        ...(!privateBalanceTransferRequested
          ? [
              {
                label: publicPrivacySendRequested
                  ? 'Recipient'
                  : balanceAction
                    ? 'Address'
                    : 'Send To',
                content:
                  resolvedRecipientAddress || privateTransferRecipient ? (
                    <TransactionReviewParty
                      address={resolvedRecipientAddress || privateTransferRecipient}
                      chain={walletDestinationTarget?.chain}
                    />
                  ) : (
                    <Skeleton className="h-4 w-32" />
                  )
              }
            ]
          : []),
        { label: 'You receive', content: <Skeleton className="h-4 w-24" /> },
        { label: 'Network fee', content: <Skeleton className="h-8 w-28" /> }
      ]}
      error={
        transferPreparationStatusError ? (
          <TransactionNotice
            message={transferPreparationStatusError}
            className="mt-3"
            onRetry={
              transferPreparationError || swap.quoteError || swap.catalogError
                ? () => {
                    setSwapPageState({ transferPreparationError: null })
                    autoReviewStartedScope.current = null
                    if (swap.catalogError) swap.retryTokenCatalog()
                    else if (quoteResult && isRheaSwapQuoteFresh(quoteResult))
                      void reviewLiveQuote()
                    else {
                      setSwapPageState(state => ({
                        quoteResult: null,
                        liveQuoteKey: null,
                        quoteRefreshTick: state.quoteRefreshTick + 1
                      }))
                    }
                  }
                : undefined
            }
          />
        ) : undefined
      }
      preparing={!transferPreparationStatusError}
      confirmLabel={balanceAction ? `Confirm ${balanceAction}` : 'Confirm'}
      confirmDisabled
      onCancel={publicPrivacySendRequested ? returnFromPublicPrivacySend : goBack}
      onConfirm={() => {}}
    />
  )
}
