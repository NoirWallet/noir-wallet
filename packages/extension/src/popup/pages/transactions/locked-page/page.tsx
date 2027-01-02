import { useNavigate } from '@/popup/provider/Router'
import { NetworkFee } from '@/popup/pages/gas-station/gas-panel'
import { NetworkFeeTierPicker } from '@/popup/components/transaction/NetworkFeeTierPicker'
import type { EvmFeeSelection } from '@/core/chains/evm/fee-selection'
import { formatBaseUnitDecimalAmount } from '@/lib/number-format'
import { loadQuoteDepositEvmFeePreviews } from '@/services/swap/quote-deposit-transfer-client'
import { useLockedQuoteApproval } from '@/popup/pages/transactions/locked-page/hooks/use-locked-quote-approval'
import { useIncognitoTransfer } from './hooks/use-incognito-transfer'
import { LockedQuoteShell } from './components/shell'

export function IncognitoTransferPage() {
  const { goBack } = useNavigate()
  const transfer = useIncognitoTransfer()
  const approval = useLockedQuoteApproval(transfer.flow)
  const { flow } = transfer
  const { state, walletOwnedSource: source, feeRaw, feeControls, feeSelection } = flow
  const { review, pendingApproval, preparedTransfer, tokenIn } = state
  const feeAsset = source?.networkFeeAsset
  const changeFee = (selection: EvmFeeSelection) =>
    flow.review({ feeEdit: { approval: Boolean(pendingApproval), selection } })
  const loadTierPreviews =
    preparedTransfer?.family === 'evm'
      ? () =>
          loadQuoteDepositEvmFeePreviews(preparedTransfer, flow.sourceMode, flow.reviewedFeeTier)
      : undefined
  const feeControl =
    flow.managedFee && source && feeAsset && feeRaw && review ? (
      <NetworkFee
        ref={flow.feeRef}
        transaction={{
          intentKey: review.quoteHandle,
          chainId: source.chain.chain.id,
          family: source.family,
          sourceDomain: flow.sourceMode === 'private' ? 'private' : 'public',
          assetKind: source.asset.asset.kind,
          amountRaw: review.amountIn,
          action:
            source.family === 'near'
              ? { kind: 'rhea-swap', quoteHandle: review.quoteHandle }
              : null,
          sourceAddress: source.refundAddress,
          nativeAvailableRaw: feeAsset.balance.availableRaw,
          nativePrincipalRaw: flow.nativePrincipalRaw,
          nativeSymbol: feeAsset.metadata.symbol,
          nativeDecimals: feeAsset.metadata.decimals,
          requestedPayer: transfer.requestedPayer
        }}
        fee={{
          raw: feeRaw,
          symbol: feeAsset.metadata.symbol,
          decimals: feeAsset.metadata.decimals,
          details: feeControls.details
        }}
        feeSelection={feeSelection}
        onFeeSelectionChange={changeFee}
        onStateChange={flow.setFeeState}
        loading={state.preparing || state.sending}
        loadTierPreviews={loadTierPreviews}
        fallback={
          feeControls.picker && flow.reviewedFeeTier ? (
            <NetworkFeeTierPicker
              chainFamily={feeControls.picker}
              tier={flow.reviewedFeeTier}
              selection={feeSelection}
              amount={formatBaseUnitDecimalAmount(feeRaw, feeAsset.metadata.decimals)}
              symbol={feeAsset.metadata.symbol}
              feeModel={feeControls.details?.transactionType ?? 'eip1559'}
              customDefaults={feeControls.details}
              onSelectionChange={changeFee}
              onTierChange={tier => flow.review({ feeTier: tier })}
              loadTierPreviews={loadTierPreviews}
              disabled={state.preparing || state.sending}
            />
          ) : undefined
        }
      />
    ) : undefined
  const cancel = () => {
    if (transfer.flow.readState().sending) return
    transfer.flow.returnToInput()
    goBack()
  }

  return (
    <LockedQuoteShell
      flow={transfer.flow}
      title={transfer.title}
      sourceAccountName={transfer.accountName}
      onBack={cancel}
      onApprovalClose={goBack}
      sourceNetworkFee={transfer.sourceNetworkFee}
      sourceFeeControl={feeControl}
      approvalDetails={
        pendingApproval && tokenIn
          ? {
              spender: pendingApproval.approval.spender,
              amount: formatBaseUnitDecimalAmount(
                pendingApproval.approval.amountRaw,
                tokenIn.decimals
              ),
              symbol: tokenIn.symbol
            }
          : undefined
      }
      insufficient={transfer.flow.state.insufficient || transfer.flow.preparedFeeUnaffordable}
      insufficientSymbol={transfer.flow.reviewBalanceSymbol}
      onContinueApproval={approval.continueAfterApproval}
    />
  )
}
