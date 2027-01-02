import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { Icon } from '@iconify/react'
import type { FeeTier } from '@/config/fee'
import type { NetworkFeeTier } from '@/core/transactions/domain'
import type { EvmFeeSelection } from '@/core/chains/evm/fee-selection'
import { AmountInput } from '@/popup/components/ui/amount-input'
import { Input } from '@/popup/components/ui/input'
import { AmountDisplay } from '@/popup/components/common/AmountDisplay'
import { DetailRow } from '@/popup/components/common/DetailRow'
import { TransactionNotice } from './TransactionNotice'
import { Skeleton } from '@/popup/components/ui/skeleton'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger
} from '@/popup/components/ui/dialog'
import { classifyError, presentError } from '@/lib/errors'
import { formatSymbol } from '@/lib/format'
import { cn } from '@/lib/utils'
import {
  evmFeeDraft,
  liveFeePolicy,
  networkFeeOptions,
  parseEvmFeeDraft,
  zcashFeeOptions,
  zcashFeeAmount,
  type EvmFeeDefaults,
  type FeeOption,
  type NetworkFeePreview,
  type NetworkFeePreviews
} from '@/services/send/network-fee-presentation'
import { TransactionActionDetails, TransactionActionReview } from './TransactionActionReview'
import { useTranslation } from '@/i18n'

const feeTierKeys = {
  low: 'send.feeLow',
  standard: 'send.feeStandard',
  fast: 'send.feeFast'
} as const

interface LiveFeePickerProps {
  readonly chainFamily: keyof typeof liveFeePolicy
  readonly tier: NetworkFeeTier
  readonly selection?: EvmFeeSelection
  readonly amount: string
  readonly symbol: string
  readonly displayValue?: ReactNode
  readonly onTierChange: (tier: NetworkFeeTier) => void | Promise<void>
  readonly onSelectionChange?: (selection: EvmFeeSelection) => void | Promise<void>
  readonly disabled?: boolean
  readonly details?: ReactNode
  readonly layout?: 'stacked' | 'inline'
  readonly customDefaults?: EvmFeeDefaults | null
  readonly feeModel?: 'eip1559' | 'legacy'
  readonly fixedGasLimit?: boolean
  readonly loadTierPreviews?: () => Promise<NetworkFeePreviews>
  readonly presentation?: 'picker' | 'display'
  /** Rendered above the speed options inside the fee dialog; hides in custom-gas mode. */
  readonly header?: ReactNode
  /** Names the fee payer next to the tier label in the row trigger. */
  readonly labelSuffix?: ReactNode
}

interface ZcashFeePickerProps {
  readonly chainFamily: 'zcash'
  readonly tier: FeeTier
  readonly onTierChange: (tier: FeeTier) => void
  readonly feeByTier: Record<FeeTier, number | null>
  readonly loading?: boolean
  readonly loadingByTier?: Record<FeeTier, boolean>
  readonly hideLabel?: boolean
}

export function NetworkFeeTierPicker(props: LiveFeePickerProps | ZcashFeePickerProps) {
  const { t } = useTranslation()
  if ('feeByTier' in props) {
    const amount = zcashFeeAmount(props.tier, props.feeByTier[props.tier])
    const value = props.loading ? (
      <span role="status" aria-label={t('send.estimateFee')} className="inline-flex items-center">
        <Skeleton className="h-4 w-24" />
      </span>
    ) : (
      <AmountDisplay value={amount} symbol="ZEC" profile="fee" prefix="≈ " className="text-sm" />
    )
    const picker = (
      <FeePickerDialog value={value} label={`(${t(feeTierKeys[props.tier])})`} layout="inline">
        {close => (
          <ZcashFeeOptions
            tier={props.tier}
            fees={props.feeByTier}
            loading={props.loading}
            loadingByTier={props.loadingByTier}
            onTierChange={props.onTierChange}
            close={close}
          />
        )}
      </FeePickerDialog>
    )
    return props.hideLabel ? picker : <DetailRow label={t('send.networkFee')}>{picker}</DetailRow>
  }

  const {
    chainFamily,
    tier,
    selection,
    amount,
    symbol,
    onTierChange,
    onSelectionChange,
    disabled = false,
    details,
    layout = 'stacked',
    customDefaults,
    feeModel = 'eip1559',
    fixedGasLimit = false,
    loadTierPreviews,
    presentation = 'picker',
    header,
    labelSuffix
  } = props
  const value = props.displayValue ?? <AmountDisplay value={amount} symbol={symbol} profile="fee" />
  const label = t(selection && selection.kind !== 'tier' ? 'send.customToken' : feeTierKeys[tier])
  if (presentation === 'display') {
    return (
      <FeePickerSummary
        value={value}
        label={label}
        labelSuffix={labelSuffix}
        layout={layout}
        disabled={disabled}
      />
    )
  }
  return (
    <FeePickerDialog
      value={value}
      label={label}
      labelSuffix={labelSuffix}
      layout={layout}
      disabled={disabled}
    >
      {close => (
        <NetworkFeeTierEditContent
          chainFamily={chainFamily}
          selection={selection ?? { kind: 'tier', tier }}
          currentFee={{ amount, symbol }}
          loadTierPreviews={loadTierPreviews}
          allowCustom={liveFeePolicy[chainFamily].customGas && onSelectionChange !== undefined}
          details={details}
          customDefaults={customDefaults}
          feeModel={feeModel}
          fixedGasLimit={fixedGasLimit}
          header={header}
          onSelect={next => {
            if (onSelectionChange) return onSelectionChange(next)
            if (next.kind === 'tier') return onTierChange(next.tier)
          }}
          close={close}
        />
      )}
    </FeePickerDialog>
  )
}

function feePickerLayoutClass(layout: 'stacked' | 'inline') {
  return cn(
    'flex min-w-0 flex-col items-end gap-0.5 text-right',
    layout === 'inline' && 'flex-row flex-wrap items-center justify-end gap-x-2 gap-y-1'
  )
}

function FeePickerChevron({ open }: { readonly open?: boolean }) {
  return (
    <Icon
      icon="lucide:chevron-right"
      className={cn(
        'size-3.5 shrink-0 transition-transform motion-reduce:transition-none',
        open === undefined ? 'group-aria-expanded:rotate-90' : open && 'rotate-90'
      )}
      aria-hidden="true"
    />
  )
}

function FeePickerSummary({
  value,
  label,
  labelSuffix,
  disabled,
  layout
}: {
  readonly value: ReactNode
  readonly label: ReactNode
  readonly labelSuffix?: ReactNode
  readonly disabled?: boolean
  readonly layout: 'stacked' | 'inline'
}) {
  return (
    <div className={feePickerLayoutClass(layout)}>
      {value}
      <span
        className={cn(
          'inline-flex min-h-6 items-center gap-1 text-xs text-muted',
          disabled && 'opacity-60'
        )}
      >
        {label}
        {labelSuffix}
        <FeePickerChevron />
      </span>
    </div>
  )
}

function FeePickerDialog({
  value,
  label,
  labelSuffix,
  disabled,
  layout,
  children
}: {
  readonly value: ReactNode
  readonly label: ReactNode
  readonly labelSuffix?: ReactNode
  readonly disabled?: boolean
  readonly layout: 'stacked' | 'inline'
  readonly children: (close: () => void) => ReactNode
}) {
  const [open, setOpen] = useState(false)
  const { t } = useTranslation()
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <div className={feePickerLayoutClass(layout)}>
        {value}
        <DialogTrigger asChild>
          <button
            type="button"
            disabled={disabled}
            className="inline-flex min-h-6 items-center gap-1 text-xs text-muted hover:text-foreground disabled:opacity-60"
            aria-label={t('send.editFee')}
          >
            {label}
            {labelSuffix}
            <FeePickerChevron open={open} />
          </button>
        </DialogTrigger>
      </div>
      <DialogContent position="bottom" className="gap-5">
        {children(() => setOpen(false))}
      </DialogContent>
    </Dialog>
  )
}

function ZcashFeeOptions({
  tier,
  fees,
  loading,
  loadingByTier,
  onTierChange,
  close
}: {
  readonly tier: FeeTier
  readonly fees: ZcashFeePickerProps['feeByTier']
  readonly loading?: boolean
  readonly loadingByTier?: ZcashFeePickerProps['loadingByTier']
  readonly onTierChange: ZcashFeePickerProps['onTierChange']
  readonly close: () => void
}) {
  const { t } = useTranslation()
  return (
    <>
      <DialogHeader className="min-h-6 justify-center pr-9 text-left">
        <DialogTitle>{t('send.feeTitle')}</DialogTitle>
        <DialogDescription className="sr-only">{t('send.chooseFee')}</DialogDescription>
      </DialogHeader>
      <FeeOptionList
        value={tier}
        onSelect={next => {
          if (next !== tier) onTierChange(next)
          close()
        }}
        options={zcashFeeOptions({ selected: tier, fees, loading, loadingByTier })}
      />
      {!loading && (fees.standard === null || fees.fast === null) && (
        <p className="text-xs text-muted">{t('send.approximateFee')}</p>
      )}
    </>
  )
}

function FeeOptionList<T extends NetworkFeeTier>({
  options,
  value,
  onSelect,
  disabled
}: {
  readonly options: readonly FeeOption<T>[]
  readonly value: T | null
  readonly onSelect: (value: T) => void
  readonly disabled?: boolean
}) {
  const name = useId()
  const { t } = useTranslation()
  return (
    <div className="@container min-w-0">
      <div
        role="group"
        aria-label={t('send.feeSpeed')}
        aria-busy={disabled}
        className={cn(
          'grid grid-cols-1 gap-1.5 @min-[300px]:gap-2',
          options.length === 2 ? '@min-[252px]:grid-cols-2' : '@min-[252px]:grid-cols-3'
        )}
      >
        {options.map(option => {
          const selected = option.id === value
          const label = t(feeTierKeys[option.id])
          return (
            <button
              key={option.id}
              type="button"
              onClick={() => {
                if (!disabled) onSelect(option.id)
              }}
              aria-label={label}
              aria-pressed={selected}
              aria-disabled={disabled}
              aria-describedby={`${name}-${option.id}-amount${option.targetBlocks ? ` ${name}-${option.id}-caption` : ''}`}
              className={cn(
                'flex min-h-11 min-w-0 items-center justify-between gap-2 rounded-lg border px-3 py-2 text-left',
                '@min-[252px]:min-h-[72px] @min-[252px]:flex-col @min-[252px]:justify-center @min-[252px]:gap-1 @min-[252px]:px-1 @min-[252px]:py-2.5',
                'transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-primary',
                disabled ? 'cursor-wait opacity-70' : 'cursor-pointer',
                selected
                  ? 'border-primary/75 bg-primary/10'
                  : 'border-border/70 bg-card/35 hover:bg-card/60'
              )}
            >
              <span className="min-w-0 flex-1 @min-[252px]:w-full @min-[252px]:flex-none @min-[252px]:text-center">
                <span
                  className={cn(
                    'block text-sm font-medium leading-4.5',
                    selected && 'text-primary'
                  )}
                >
                  {label}
                </span>
                {option.targetBlocks !== undefined && (
                  <span
                    id={`${name}-${option.id}-caption`}
                    className="mt-0.5 block text-[11px] leading-3.5 text-muted"
                  >
                    {t('send.approximateBlocks', { count: option.targetBlocks })}
                  </span>
                )}
              </span>
              <span
                id={`${name}-${option.id}-amount`}
                className="min-w-0 max-w-[63%] [overflow-wrap:anywhere] text-right text-xs leading-4 text-muted tabular-nums @min-[252px]:max-w-full @min-[252px]:text-center @min-[252px]:text-[11px] @min-[300px]:text-xs"
              >
                {option.loading ? (
                  <span role="status" aria-label={t('send.estimateTierFee', { tier: label })}>
                    <span className="ml-auto block h-4 w-14 max-w-full animate-pulse rounded-md bg-white/[0.08] motion-reduce:animate-none @min-[252px]:mx-auto" />
                  </span>
                ) : option.preview ? (
                  <>
                    <AmountDisplay
                      value={option.preview.amount}
                      prefix={option.preview.approximate ? '≈\u00a0' : undefined}
                      profile="fee"
                      className="break-normal"
                    />{' '}
                    <span className="text-[11px] @min-[252px]:block">
                      {formatSymbol(option.preview.symbol)}
                    </span>
                    {option.preview.usd ? (
                      <span className="block text-[11px] leading-4 text-muted">
                        {option.preview.usd}
                      </span>
                    ) : null}
                  </>
                ) : (
                  <span aria-label={t('send.feeUnavailable')}>&ndash;</span>
                )}
              </span>
            </button>
          )
        })}
      </div>
    </div>
  )
}

function FeeAmountSummary({
  label,
  fee
}: {
  readonly label: string
  readonly fee: NetworkFeePreview | undefined
}) {
  return (
    <dl className="flex min-w-0 items-center justify-between gap-3 rounded-lg bg-card/45 px-3.5 py-3">
      <dt className="min-w-0 text-xs text-muted">{label}</dt>
      <dd aria-live="polite" className="min-w-0 text-right text-base font-semibold leading-5">
        <AmountDisplay
          value={fee?.amount}
          symbol={fee?.symbol}
          prefix={fee?.approximate ? '≈ ' : undefined}
          profile="fee"
          className="[overflow-wrap:anywhere] break-normal"
        />
      </dd>
    </dl>
  )
}

const legacyGasFields = [
  ['gasPrice', 'send.gasPrice'],
  ['gasLimit', 'send.gasLimit']
] as const
const eip1559GasFields = [
  ['maxFee', 'send.feePerGas'],
  ['priorityFee', 'send.priorityFee'],
  ['gasLimit', 'send.gasLimit']
] as const

function NetworkFeeTierEditContent({
  chainFamily,
  selection,
  currentFee,
  loadTierPreviews,
  allowCustom,
  details,
  customDefaults,
  feeModel,
  fixedGasLimit,
  header,
  onSelect,
  close,
  startCustom = false
}: {
  readonly chainFamily: LiveFeePickerProps['chainFamily']
  readonly selection: EvmFeeSelection
  readonly currentFee: NetworkFeePreview
  readonly loadTierPreviews?: LiveFeePickerProps['loadTierPreviews']
  readonly allowCustom: boolean
  readonly details?: ReactNode
  readonly header?: ReactNode
  readonly customDefaults?: EvmFeeDefaults | null
  readonly feeModel: NonNullable<LiveFeePickerProps['feeModel']>
  readonly fixedGasLimit: boolean
  readonly onSelect: (selection: EvmFeeSelection) => void | Promise<void>
  readonly close: () => void
  readonly startCustom?: boolean
}) {
  const { t } = useTranslation()
  const [updating, setUpdating] = useState(false)
  const [failure, setFailure] = useState<{ message: string; retry?: EvmFeeSelection } | null>(null)
  const tier = selection.kind === 'tier' ? selection.tier : null
  const [draft, setDraft] = useState<ReturnType<typeof evmFeeDraft> | null>(() =>
    startCustom
      ? evmFeeDraft(fixedGasLimit ? { kind: 'tier', tier: 'standard' } : selection, customDefaults)
      : null
  )
  const [previews, setPreviews] = useState<NetworkFeePreviews | null>(null)
  const pending = useRef(false)
  const mounted = useRef(false)
  const customEntry = useRef<HTMLButtonElement>(null)
  const customHeading = useRef<HTMLHeadingElement>(null)
  const customApplied = selection.kind !== 'tier'
  const editingCustom = draft !== null
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  useEffect(() => {
    if (!loadTierPreviews) return
    let active = true
    void Promise.resolve()
      .then(loadTierPreviews)
      .then(
        result => {
          if (active) setPreviews(result)
        },
        () => {
          if (active) setPreviews({})
        }
      )
    return () => {
      active = false
    }
  }, [loadTierPreviews])
  useEffect(() => {
    if (editingCustom) customHeading.current?.focus()
  }, [editingCustom])

  const canEditCustom = allowCustom && (customDefaults != null || customApplied)
  const shownPreviews =
    selection.kind === 'tier' ? { ...previews, [selection.tier]: currentFee } : (previews ?? {})
  const fields = feeModel === 'legacy' ? legacyGasFields : eip1559GasFields

  const applySelection = async (next: EvmFeeSelection) => {
    if (pending.current) return
    pending.current = true
    setUpdating(true)
    setFailure(null)
    try {
      await onSelect(next)
      if (mounted.current) close()
    } catch (cause) {
      if (mounted.current) {
        const failure = classifyError(cause, undefined, t)
        setFailure({
          message: failure.retryable ? t('send.updateFeeFailed') : failure.userMessage,
          retry: failure.retryable ? next : undefined
        })
      }
    } finally {
      pending.current = false
      if (mounted.current) setUpdating(false)
    }
  }

  const apply = () => {
    if (!draft) return
    try {
      void applySelection(parseEvmFeeDraft(draft, feeModel, fixedGasLimit))
    } catch (cause) {
      setFailure({ message: presentError(cause, t, t('send.invalidFee')) })
    }
  }

  const backToOptions = () => {
    if (startCustom) {
      close()
      return
    }
    setDraft(null)
    setFailure(null)
    requestAnimationFrame(() => customEntry.current?.focus())
  }

  const error = (
    <TransactionNotice
      message={failure?.message}
      retrying={updating}
      onRetry={failure?.retry ? () => void applySelection(failure.retry!) : undefined}
    />
  )

  return (
    <>
      <DialogHeader className="min-h-6 flex-row items-center justify-between pr-9 text-left">
        <div className="flex min-w-0 items-center gap-2">
          <DialogTitle ref={customHeading} tabIndex={-1} className="outline-none">
            {draft ? t('send.customGas') : t('send.feeTitle')}
          </DialogTitle>
          {!draft && updating && (
            <span
              role="status"
              aria-label={t('send.updatingFee')}
              className="size-4 shrink-0 overflow-hidden text-muted"
            >
              <Icon
                icon="lucide:loader-circle"
                className="size-full motion-safe:animate-spin"
                aria-hidden
              />
            </span>
          )}
        </div>
        <DialogDescription className="sr-only">
          {draft ? t('send.editGas') : t('send.chooseFee')}
        </DialogDescription>
        {!draft && allowCustom && !startCustom && (
          <button
            ref={customEntry}
            type="button"
            aria-label={t('send.customGas')}
            title={!canEditCustom ? t('send.gasEstimateRequired') : undefined}
            disabled={!canEditCustom || updating}
            className={cn(
              'inline-flex min-h-8 shrink-0 items-center gap-1.5 rounded-md px-2 text-xs font-medium transition-colors enabled:hover:bg-card enabled:hover:text-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary disabled:opacity-55',
              customApplied ? 'text-primary' : 'text-muted'
            )}
            onClick={() => {
              setDraft(
                evmFeeDraft(
                  fixedGasLimit ? { kind: 'tier', tier: 'standard' } : selection,
                  customDefaults
                )
              )
              setFailure(null)
            }}
          >
            <Icon icon="lucide:pencil" className="size-3.5" aria-hidden="true" />
            {t('send.customToken')}
          </button>
        )}
      </DialogHeader>
      {draft ? (
        <TransactionActionReview
          onBack={backToOptions}
          backDisabled={updating}
          confirmLabel={t('send.apply')}
          onConfirm={apply}
          loading={updating}
          disabled={fields.some(
            ([field]) => !(fixedGasLimit && field === 'gasLimit') && !draft[field].trim()
          )}
        >
          <FeeAmountSummary label={t('send.maxNetworkFee')} fee={currentFee} />
          <div className="divide-y divide-border/60 rounded-lg border border-border/65 bg-card/25">
            {fields.map(([field, key]) => {
              const label = t(key)
              const isLimit = field === 'gasLimit'
              const readOnly = isLimit && fixedGasLimit
              return (
                <label
                  key={field}
                  className="grid min-w-0 grid-cols-[minmax(0,1fr)_minmax(0,138px)] items-center gap-2 px-3 py-2 text-xs font-medium"
                >
                  <span>{label}</span>
                  <AmountInput
                    as={Input}
                    decimals={isLimit ? 0 : 9}
                    aria-label={isLimit ? label : `${label} (Gwei)`}
                    value={draft[field]}
                    readOnly={readOnly}
                    onValueChange={value => {
                      setDraft({ ...draft, [field]: value })
                      setFailure(null)
                    }}
                    disabled={updating}
                    className={cn(
                      'border-border/65 bg-background text-right text-sm tabular-nums shadow-none read-only:border-transparent read-only:bg-transparent read-only:text-muted',
                      (!isLimit || readOnly) && 'pr-11'
                    )}
                    endContent={
                      !isLimit || readOnly ? (
                        <span aria-hidden="true" className="text-xs text-muted">
                          {readOnly ? <Icon icon="lucide:lock" className="size-3.5" /> : 'Gwei'}
                        </span>
                      ) : undefined
                    }
                  />
                </label>
              )
            })}
          </div>
          {error}
        </TransactionActionReview>
      ) : (
        <div className="space-y-3">
          {header}
          <FeeAmountSummary
            label={t(
              liveFeePolicy[chainFamily].maximumFee ? 'send.maxNetworkFee' : 'send.networkFee'
            )}
            fee={currentFee}
          />
          <FeeOptionList
            value={tier}
            onSelect={next => {
              if (pending.current) return
              if (tier === next) close()
              else void applySelection({ kind: 'tier', tier: next })
            }}
            disabled={updating}
            options={networkFeeOptions(
              chainFamily,
              shownPreviews,
              Boolean(loadTierPreviews) && previews === null
            )}
          />
          {!allowCustom && details && (
            <TransactionActionDetails>{details}</TransactionActionDetails>
          )}
          {error}
        </div>
      )}
    </>
  )
}

export function CustomGasDialog({
  open,
  onOpenChange,
  selection,
  amount,
  symbol,
  customDefaults,
  feeModel = 'eip1559',
  onSelectionChange
}: {
  readonly open: boolean
  readonly onOpenChange: (open: boolean) => void
  readonly selection: EvmFeeSelection
  readonly amount: string
  readonly symbol: string
  readonly customDefaults?: EvmFeeDefaults | null
  readonly feeModel?: 'eip1559' | 'legacy'
  readonly onSelectionChange: (selection: EvmFeeSelection) => void | Promise<void>
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent position="bottom" className="gap-5">
        {open && (
          <NetworkFeeTierEditContent
            chainFamily="evm"
            selection={selection}
            currentFee={{ amount, symbol }}
            allowCustom
            customDefaults={customDefaults}
            feeModel={feeModel}
            fixedGasLimit={false}
            startCustom
            onSelect={onSelectionChange}
            close={() => onOpenChange(false)}
          />
        )}
      </DialogContent>
    </Dialog>
  )
}
