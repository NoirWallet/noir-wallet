import { useTranslation } from '@/i18n'
import { useState } from 'react'
import { Icon } from '@iconify/react'
import { Input } from '../ui/input'
import { Button } from '../ui/button'
import { TransactionNotice } from '../transaction/TransactionNotice'
import { DialogFooter } from '../ui/dialog'
import type { RheaSwapQuoteMode } from '@/core/services/rhea-swap'
import { useSwapPreferences, type SwapQuoteSettings } from '@/store/swap-store'
import { openModal } from '@/popup/provider/ModalManager'
import { AmountInput } from '@/popup/components/ui/amount-input'
import { isAmountDraft } from '@/lib/number-format'

interface SwapSettingsOptions {
  readonly onChange?: () => void
  readonly shieldDraft?: { slippageBps: number; onChange: (slippageBps: number) => void }
}

export function useOpenSwapSettings({ onChange, shieldDraft }: SwapSettingsOptions) {
  const { t } = useTranslation()
  return () => {
    const { slippage, quoteMode, setQuoteSettings } = useSwapPreferences.getState()
    void openModal({
      title: shieldDraft ? t('swap.shieldSettingsTitle') : t('swap.settingsTitle'),
      showCloseButton: true,
      body: (_resolve, close) => (
        <SwapSettingsContent
          currentSlippage={shieldDraft ? shieldDraft.slippageBps / 100 : slippage}
          currentQuoteMode={quoteMode}
          slippageOnly={Boolean(shieldDraft)}
          onSave={settings => {
            if (shieldDraft) {
              const next = Math.round(settings.slippage * 100)
              if (next !== shieldDraft.slippageBps) shieldDraft.onChange(next)
              close()
              return
            }
            const current = useSwapPreferences.getState()
            if (
              settings.slippage !== current.slippage ||
              settings.quoteMode !== current.quoteMode
            ) {
              onChange?.()
              setQuoteSettings(settings)
            }
            close()
          }}
        />
      )
    })
  }
}

export function SwapSettingsButton({
  disabled = false,
  ...options
}: SwapSettingsOptions & { readonly disabled?: boolean }) {
  const { t } = useTranslation()
  const label = options.shieldDraft ? t('swap.shieldSettings') : t('swap.settings')
  const openSettings = useOpenSwapSettings(options)
  return (
    <button
      type="button"
      onClick={openSettings}
      disabled={disabled}
      aria-label={label}
      title={label}
      className="wallet-interactive flex size-8 items-center justify-center rounded-lg text-muted hover:bg-accent hover:text-foreground disabled:opacity-40"
    >
      <Icon icon="lucide:settings-2" width={18} height={18} />
    </button>
  )
}

function SwapSettingsContent({
  currentSlippage,
  currentQuoteMode,
  slippageOnly,
  onSave
}: {
  currentSlippage: number
  currentQuoteMode: RheaSwapQuoteMode
  slippageOnly: boolean
  onSave: (settings: SwapQuoteSettings) => void
}) {
  const { t } = useTranslation()
  const [slippage, setSlippage] = useState(currentSlippage.toString())
  const [quoteMode, setQuoteMode] = useState(currentQuoteMode)
  const parsedSlippage = Number(slippage)
  const maxSlippage = slippageOnly ? 100 : 50
  const validSlippage =
    slippage !== '' &&
    isAmountDraft(slippage, 2) &&
    !slippage.endsWith('.') &&
    Number.isFinite(parsedSlippage) &&
    parsedSlippage >= 0 &&
    parsedSlippage <= maxSlippage

  return (
    <div className="py-4">
      {!slippageOnly && (
        <div className="mb-5">
          <div className="mb-2 text-sm font-medium">{t('swap.requestMode')}</div>
          <div
            className="grid grid-cols-2 gap-2"
            role="radiogroup"
            aria-label={t('swap.requestMode')}
          >
            {(
              [
                ['best-price', t('swap.bestPriceTitle'), t('swap.waitForQuote')],
                ['fast', t('send.feeFast'), t('swap.fasterQuote')]
              ] as const
            ).map(([mode, label, description]) => (
              <button
                key={mode}
                type="button"
                role="radio"
                aria-checked={quoteMode === mode}
                onClick={() => setQuoteMode(mode)}
                className={`min-h-20 rounded-lg border p-3 text-left transition-colors ${
                  quoteMode === mode
                    ? 'border-primary bg-primary/10'
                    : 'border-border bg-card hover:bg-white/10'
                }`}
              >
                <span className="flex items-center justify-between gap-1 text-sm font-medium">
                  {label}
                  <Icon
                    icon="lucide:check"
                    width={15}
                    height={15}
                    className={quoteMode === mode ? 'text-primary' : 'invisible'}
                    aria-hidden="true"
                  />
                </span>
                <span className="mt-1 block text-xs leading-4 text-muted">{description}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="mb-2 text-sm font-medium">{t('swap.slippageTolerance')}</div>

      <div className="flex gap-2 mb-4">
        {[0.5, 1, 2, 3].map(preset => (
          <button
            key={preset}
            onClick={() => setSlippage(preset.toString())}
            className={`min-w-0 flex-1 px-1 py-2 rounded-lg text-sm font-medium transition-colors ${
              validSlippage && parsedSlippage === preset
                ? 'bg-primary text-black'
                : 'bg-card text-white hover:bg-white/10'
            }`}
          >
            {preset}%
          </button>
        ))}
        <AmountInput
          as={Input}
          decimals={2}
          aria-label={t('swap.slippageTolerance')}
          aria-invalid={!validSlippage || undefined}
          aria-describedby={!validSlippage ? 'swap-settings-slippage-error' : undefined}
          value={slippage}
          onValueChange={setSlippage}
          className="bg-card rounded-lg border-none text-center pr-6"
          classNames={{ wrapper: 'min-w-16 basis-1/3' }}
          endContent={<span className="text-sm text-muted">%</span>}
        />
      </div>
      {!validSlippage && (
        <TransactionNotice
          id="swap-settings-slippage-error"
          className="mb-3"
          message={t('swap.invalidSlippage', { max: maxSlippage })}
        />
      )}

      <DialogFooter>
        <Button
          onClick={() => onSave({ slippage: parsedSlippage, quoteMode })}
          disabled={!validSlippage}
        >
          {t('common.save')}
        </Button>
      </DialogFooter>
    </div>
  )
}
