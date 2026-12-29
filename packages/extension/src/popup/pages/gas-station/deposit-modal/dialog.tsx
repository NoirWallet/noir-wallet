import { useTranslation } from '@/i18n'
import { formatFiatAmount } from '@/lib/number-format'
import { localizeGasStationMessage } from '@/services/gas-station/localize'
import { useDeposit } from '../hooks/use-deposit'
import { HistoryLoadingIcon } from '../icons/history-loading'
import { GasStationDepositReview } from './review'
import { Dialog, DialogContent, DialogTitle } from '../../../components/ui/dialog'
import { GasStationDepositAmount } from './amount'
import { GasStationDepositPresets } from './presets'
import { GasStationDepositTokenSelector } from './token-selector'

interface GasStationDepositDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  onUpdate?: () => void
}

export function GasStationDepositDialog({
  open,
  onOpenChange,
  onUpdate
}: GasStationDepositDialogProps) {
  const { t } = useTranslation()
  const deposit = useDeposit({ open, onOpenChange, onUpdate })
  const {
    amount,
    amountDecimals,
    invalidAmount,
    amountUnit,
    selectedAmount,
    pickerOpen,
    setPickerOpen,
    asset,
    selectedAsset,
    tokenAmount,
    usdAmount,
    price,
    quoteLoading,
    shownQuote,
    quoteError,
    quoteKey,
    ownedSelection,
    boundSource,
    network,
    busy,
    pendingReport,
    reviewActive,
    sendError,
    prepare,
    confirm
  } = deposit
  const amountError = invalidAmount
    ? t('swap.invalidAmount')
    : quoteError?.key === quoteKey
      ? localizeGasStationMessage(quoteError.message, t)
      : null

  return (
    <>
      <Dialog
        open={open}
        onOpenChange={value => {
          if (!value && !deposit.canClose) return
          onOpenChange(value)
        }}
      >
        <DialogContent
          position="bottom"
          scroll="body"
          showCloseButton={false}
          className="gap-0 rounded-none border-0 bg-[#1E1E27] px-4 pb-[19px] pt-[18px] text-white shadow-none"
        >
          <div className="flex h-[34px] items-start justify-between px-1">
            <DialogTitle className="text-lg font-medium leading-[23px]">
              {reviewActive ? t('send.confirmDeposit') : t('gasStation.gasDeposit')}
            </DialogTitle>
            <button
              type="button"
              onClick={() => {
                if (deposit.canClose) onOpenChange(false)
              }}
              className="flex size-6 items-center justify-center text-white focus-visible:outline-2 focus-visible:outline-[#00D18A]"
              aria-label={t('gasStation.closeDeposit')}
            >
              <svg aria-hidden="true" width="12" height="12" viewBox="0 0 12 12" fill="none">
                <path
                  d="M1 1 11 11M11 1 1 11"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                />
              </svg>
            </button>
          </div>
          <div className="mt-[18px]">
            {!reviewActive && (
              <>
                <GasStationDepositAmount
                  amount={amount}
                  amountDecimals={amountDecimals}
                  amountUnit={amountUnit}
                  asset={asset}
                  tokenAmount={tokenAmount}
                  usdAmount={usdAmount}
                  price={price}
                  onSelectAsset={() => setPickerOpen(true)}
                  onAmountChange={deposit.changeAmount}
                  onToggleAmountUnit={deposit.toggleAmountUnit}
                  onMax={() => void deposit.selectMax()}
                  maxDisabled={deposit.maxDisabled}
                />
                <GasStationDepositPresets
                  amountUnit={amountUnit}
                  selectedAmount={selectedAmount}
                  toTokenAmount={deposit.presetTokenAmount}
                  onSelect={deposit.selectPreset}
                />
              </>
            )}
          </div>
          {!reviewActive && (
            <>
              <div className="mt-[13px] flex items-center justify-between text-sm leading-[18px]">
                <span className="text-[#A7A9AF]">{t('gasStation.estReceive')}</span>
                <span className="font-medium">
                  {quoteLoading ? (
                    <span
                      role="status"
                      aria-label={t('gasStation.loadingDepositQuote')}
                      className="inline-flex items-center justify-end"
                    >
                      <HistoryLoadingIcon />
                    </span>
                  ) : shownQuote ? (
                    formatFiatAmount(shownQuote.amountOutUsd ?? shownQuote.amountOutFormatted, {
                      showSign: true
                    })
                  ) : (
                    '—'
                  )}
                </span>
              </div>
              {selectedAsset && !ownedSelection && (
                <p role="alert" className="mt-3 text-sm text-[#FFB5B5]">
                  {t('gasStation.switchAccountBeforeDeposit')}
                </p>
              )}
              {amountError && (
                <p role="alert" className="mt-3 text-sm text-[#FFB5B5]">
                  {amountError}
                </p>
              )}
              <button
                type="button"
                disabled={
                  busy ||
                  quoteLoading ||
                  !!pendingReport ||
                  !shownQuote ||
                  !boundSource ||
                  !ownedSelection ||
                  network !== 'mainnet'
                }
                onClick={() => void prepare()}
                className="mt-[47px] flex h-[45px] w-full items-center justify-center rounded-lg bg-[#00D18A] text-base font-semibold text-black disabled:cursor-not-allowed disabled:opacity-50"
              >
                {busy
                  ? t('gasStation.preparing')
                  : quoteLoading
                    ? t('gasStation.loadingQuote')
                    : t('portfolio.deposit')}
              </button>
            </>
          )}
          {reviewActive && (
            <GasStationDepositReview
              prepared={reviewActive}
              quote={reviewActive.quote}
              recipient={reviewActive.recipient}
              busy={busy}
              error={sendError ? localizeGasStationMessage(sendError, t) : sendError}
              onConfirm={() => void confirm()}
              onCancel={deposit.cancelReview}
            />
          )}
          {sendError && !reviewActive && (
            <p role="alert" className="mt-3 text-sm text-[#FFB5B5]">
              {localizeGasStationMessage(sendError, t)}
            </p>
          )}
        </DialogContent>
      </Dialog>
      <GasStationDepositTokenSelector
        open={pickerOpen}
        onOpenChange={setPickerOpen}
        onSelect={deposit.selectAsset}
      />
    </>
  )
}
