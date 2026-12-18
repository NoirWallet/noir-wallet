import { useId, useRef, type KeyboardEvent } from 'react'
import checkMark from '@/images/check.svg'
import { formatTokenQuantity } from '@/lib/number-format'
import { useTranslation, type Translator } from '@/i18n'
import { cn } from '@/lib/utils'

export type ConfidentialFeeCoverageMode = 'cover' | 'deduct'

export interface ConfidentialFeeCoverageProps {
  readonly value: ConfidentialFeeCoverageMode
  readonly onValueChange: (value: ConfidentialFeeCoverageMode) => void
  readonly disabled?: boolean
  readonly coveredAmount?: string | null
  readonly deductedAmount?: string | null
  readonly symbol?: string | null
}

const OPTIONS = [
  { mode: 'cover', titleKey: 'send.youCoverFee' },
  { mode: 'deduct', titleKey: 'send.feeDeducted' }
] as const satisfies readonly {
  mode: ConfidentialFeeCoverageMode
  titleKey: 'send.youCoverFee' | 'send.feeDeducted'
}[]

function displayText(value: string | null | undefined): string | null {
  const text = value?.trim()
  return text ? text : null
}

function recipientLine(
  amount: string | null,
  symbol: string | null,
  approximate: boolean,
  t: Translator
): string {
  const formatted = amount ? formatTokenQuantity(amount) : '—'
  const quantity = formatted !== '—' && approximate ? `~${formatted}` : formatted
  return t('send.recipientGets', { amount: quantity, symbol: symbol ? ` ${symbol}` : '' })
}

function FeeCoverageMark({ selected }: { readonly selected: boolean }) {
  return (
    <span className="relative size-4 shrink-0" aria-hidden="true">
      <span
        className={cn(
          'block size-4 rounded-full border transition-[background-color,border-color] duration-[160ms] ease-out motion-reduce:transition-none',
          selected ? 'border-white bg-white' : 'border-white/10 bg-[#14110C]'
        )}
      />
      <img
        src={checkMark}
        alt=""
        width={8.41421}
        height={6.62132}
        className={cn(
          'pointer-events-none absolute left-[3.793px] top-[4.293px] max-w-none origin-center transition-[opacity,transform] duration-[160ms] ease-out motion-reduce:transition-none',
          selected ? 'scale-100 opacity-100' : 'scale-50 opacity-0'
        )}
      />
    </span>
  )
}

export function ConfidentialFeeCoverage({
  value,
  onValueChange,
  disabled = false,
  coveredAmount,
  deductedAmount,
  symbol
}: ConfidentialFeeCoverageProps) {
  const { t } = useTranslation()
  const labelId = useId()
  const optionRefs = useRef<Partial<Record<ConfidentialFeeCoverageMode, HTMLButtonElement>>>({})
  const covered = displayText(coveredAmount)
  const quotedDeducted = displayText(deductedAmount)
  const retainedDeducted = useRef<{ entered: string | null; amount: string } | null>(null)
  if (quotedDeducted) retainedDeducted.current = { entered: covered, amount: quotedDeducted }
  const previousDeducted =
    retainedDeducted.current?.entered === covered ? retainedDeducted.current.amount : null
  const deducted =
    value === 'cover' ? (quotedDeducted ?? previousDeducted) : (quotedDeducted ?? covered)
  const asset = displayText(symbol)

  function select(next: ConfidentialFeeCoverageMode) {
    if (disabled || next === value) return
    onValueChange(next)
    optionRefs.current[next]?.focus()
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (
      event.key !== 'ArrowRight' &&
      event.key !== 'ArrowDown' &&
      event.key !== 'ArrowLeft' &&
      event.key !== 'ArrowUp'
    ) {
      return
    }
    event.preventDefault()
    select(value === 'cover' ? 'deduct' : 'cover')
  }

  return (
    <div className="flex flex-col gap-[7px]">
      <p id={labelId} className="text-xs font-normal leading-4 text-wallet-field-label">
        {t('send.feeCoverage')}
      </p>
      <div
        role="radiogroup"
        aria-labelledby={labelId}
        className="grid grid-cols-2 items-stretch gap-[11px]"
        onKeyDown={onKeyDown}
      >
        {OPTIONS.map(option => {
          const selected = value === option.mode
          const amount = option.mode === 'cover' ? covered : deducted
          const approximate =
            option.mode === 'deduct' && value !== 'cover' && !quotedDeducted && Boolean(amount)
          return (
            <button
              key={option.mode}
              ref={node => {
                if (node) optionRefs.current[option.mode] = node
                else delete optionRefs.current[option.mode]
              }}
              type="button"
              role="radio"
              aria-checked={selected}
              tabIndex={selected ? 0 : -1}
              disabled={disabled}
              onClick={() => select(option.mode)}
              className={cn(
                'wallet-interactive flex min-h-[61px] min-w-0 flex-col rounded-[10px] border border-white/10 bg-white/5 px-2 py-2.5 text-left',
                'enabled:hover:bg-white/10 enabled:active:bg-white/[0.12]',
                'focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary',
                'disabled:cursor-not-allowed disabled:opacity-50'
              )}
            >
              <span className="flex items-center justify-between gap-1">
                <span className="text-xs font-normal leading-4 text-foreground">
                  {t(option.titleKey)}
                </span>
                <FeeCoverageMark selected={selected} />
              </span>
              <span
                className="mt-2.5 text-[10px] font-normal leading-[15px] break-words text-muted"
                title={amount ?? undefined}
              >
                {recipientLine(amount, asset, approximate, t)}
              </span>
            </button>
          )
        })}
      </div>
    </div>
  )
}
