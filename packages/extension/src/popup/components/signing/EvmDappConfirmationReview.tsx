import { useState, type ReactNode } from 'react'
import { Icon } from '@iconify/react'
import { useTranslation } from '@/i18n'
import { presentError } from '@/lib/errors'
import { InvalidApprovalReview } from '@/services/dapp/dapp-approval-request'
import { cn } from '@/lib/utils'
import { formatBaseUnitDecimalAmount } from '@/lib/number-format'
import {
  CopyFeedbackIcon,
  CopyToast,
  useCopyToClipboard
} from '@/popup/components/common/CopyToast'
import { ExecutionAccountBadge } from '@/popup/components/account/ExecutionAccountSelector'
import { DAppNetworkCard } from '@/popup/components/dapp/ApprovalRequestPresentation'
import { Button } from '@/popup/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from '@/popup/components/ui/dialog'
import { AmountInput } from '@/popup/components/ui/amount-input'
import { Input } from '@/popup/components/ui/input'
import {
  formatSpendingCap,
  parseSpendingCapInput,
  unlimitedSpendingCapRaw
} from '@/infrastructure/chains/evm/erc20-approve-amount'
import type { DAppExecutionMode } from '@/core/dapp/dapp-execution-mode'
import type {
  SigningSummaryReviewRow,
  SigningSummaryReviewSection
} from '@/services/hardware/signing-review'
import type { EvmDappConfirmation } from '@/services/hardware/signing-review/evm-confirmation-template'

function ReviewLabel({ label }: { readonly label: string }) {
  const separatorIndex = label.indexOf('.')
  if (separatorIndex < 0) return label
  return (
    <>
      {label.slice(0, separatorIndex + 1)}
      <wbr />
      {label.slice(separatorIndex + 1)}
    </>
  )
}

function Field({
  label,
  children,
  mono = false
}: {
  readonly label: string
  readonly children: ReactNode
  readonly mono?: boolean
}) {
  return (
    <div className="grid grid-cols-[104px_minmax(0,1fr)] gap-3 py-2.5">
      <span className="min-w-0 break-words text-xs leading-5 text-muted">
        <ReviewLabel label={label} />
      </span>
      <div
        className={cn(
          'min-w-0 text-right text-xs leading-5 text-foreground/90',
          mono && 'break-all font-mono'
        )}
      >
        {children}
      </div>
    </div>
  )
}

function AddressValue({ value }: { readonly value: string }) {
  return (
    <span className="break-all font-mono" title={value}>
      {value}
    </span>
  )
}

function DetailCard({ children }: { readonly children: ReactNode }) {
  const { t } = useTranslation()
  return (
    <section aria-label={t('dapp.details')} className="rounded-2xl bg-card/70 px-4 py-3">
      {children}
    </section>
  )
}

function AdvancedSections({
  sections
}: {
  readonly sections: readonly SigningSummaryReviewSection[]
}) {
  const { t } = useTranslation()
  if (sections.length === 0) return null
  return (
    <details className="group rounded-2xl bg-card/70 px-4 py-3">
      <summary className="flex cursor-pointer list-none items-center gap-1 text-sm text-foreground/80 [&::-webkit-details-marker]:hidden">
        <Icon
          icon="lucide:chevron-right"
          width={15}
          height={15}
          className="text-muted transition-transform group-open:rotate-90"
        />
        <span className="flex-1">{t('dapp.advanced')}</span>
      </summary>
      <div className="mt-2 border-t border-border/60 pt-1">
        {sections.map((section, sectionIndex) => (
          <section
            key={section.title}
            aria-label={section.title}
            className={sectionIndex > 0 ? 'mt-2 border-t border-border/60 pt-1' : undefined}
          >
            {section.rows.map((row, index) => (
              <AdvancedRow key={`${row.label}-${index}`} row={row} />
            ))}
          </section>
        ))}
      </div>
    </details>
  )
}

function AdvancedRow({ row }: { readonly row: SigningSummaryReviewRow }) {
  return (
    <Field label={row.label} mono={row.code}>
      <span
        className={cn(
          row.breakAll && 'break-all',
          row.tone === 'warning' && 'text-warning',
          row.tone === 'danger' && 'text-danger'
        )}
        title={row.title ?? row.value}
      >
        {row.value}
      </span>
    </Field>
  )
}

function CollapsedSection({
  title,
  copyText,
  copyLabel,
  children
}: {
  readonly title: string
  readonly copyText: string | null
  readonly copyLabel: string
  readonly children: ReactNode
}) {
  const { copyToClipboard, showToast, isCopied } = useCopyToClipboard()
  return (
    <>
      <CopyToast show={showToast} />
      <details className="group rounded-2xl bg-card/70 px-4 py-3">
        <summary className="flex cursor-pointer list-none items-center gap-1 text-sm text-foreground/80 [&::-webkit-details-marker]:hidden">
          <Icon
            icon="lucide:chevron-right"
            width={15}
            height={15}
            className="text-muted transition-transform group-open:rotate-90"
          />
          <span className="flex-1">{title}</span>
          {copyText !== null && (
            <button
              type="button"
              aria-label={copyLabel}
              title={copyLabel}
              className="flex size-7 items-center justify-center rounded-lg text-muted transition-colors hover:bg-foreground/10 hover:text-foreground"
              onClick={event => {
                event.preventDefault()
                event.stopPropagation()
                void copyToClipboard(copyText)
              }}
            >
              <CopyFeedbackIcon copied={isCopied()} width={16} height={16} />
            </button>
          )}
        </summary>
        <div className="mt-2 border-t border-border/60 pt-1">{children}</div>
      </details>
    </>
  )
}

function CapAmount({
  amount,
  symbol,
  unlimited
}: {
  readonly amount: string
  readonly symbol: string | null
  readonly unlimited: boolean
}) {
  const { t } = useTranslation()
  return (
    <p
      className={cn(
        'mt-1 break-all font-semibold tabular-nums',
        unlimited ? 'text-xl text-warning' : 'text-3xl'
      )}
    >
      {unlimited ? t('dapp.unlimited') : amount}
      {symbol ? ` ${symbol}` : ''}
    </p>
  )
}

function SpendingCapEditor({
  confirmation,
  siteAmountRaw,
  onEditSpendingCap
}: {
  readonly confirmation: Extract<EvmDappConfirmation, { kind: 'spending-cap-transaction' }>
  readonly siteAmountRaw?: string | null
  readonly onEditSpendingCap: (amountRaw: string) => Promise<void>
}) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState('')
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const suggestion =
    typeof siteAmountRaw === 'string' && /^(?:0|[1-9][0-9]*)$/.test(siteAmountRaw)
      ? siteAmountRaw
      : null
  const cap = formatSpendingCap(confirmation.amountRaw, confirmation.token.decimals)

  const openEditor = () => {
    setError('')
    setDraft(
      confirmation.unlimited
        ? ''
        : formatSpendingCap(confirmation.amountRaw, confirmation.token.decimals)
    )
    setOpen(true)
  }

  const commit = async (amountRaw: string) => {
    setSaving(true)
    setError('')
    try {
      await onEditSpendingCap(amountRaw)
      setOpen(false)
    } catch (cause) {
      setError(
        cause instanceof InvalidApprovalReview
          ? t('dapp.invalidCapReview')
          : presentError(cause, t, t('dapp.capUpdateFailed'))
      )
    } finally {
      setSaving(false)
    }
  }

  const save = () => {
    try {
      void commit(parseSpendingCapInput(draft, confirmation.token.decimals))
    } catch {
      setError(t('dapp.enterCap'))
    }
  }

  return (
    <>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm text-muted">{t('dapp.spendingCap')}</p>
          <CapAmount
            amount={cap}
            symbol={confirmation.token.symbol}
            unlimited={confirmation.unlimited}
          />
        </div>
        <button
          type="button"
          aria-label={t('dapp.editCap')}
          title={t('dapp.editCap')}
          className="flex size-8 shrink-0 items-center justify-center rounded-lg text-muted transition-colors hover:bg-foreground/10 hover:text-foreground"
          onClick={openEditor}
        >
          <Icon icon="lucide:pencil" className="size-4" />
        </button>
      </div>
      <Dialog
        open={open}
        onOpenChange={next => {
          if (!saving) setOpen(next)
        }}
      >
        <DialogContent position="bottom" className="gap-5">
          <DialogHeader className="min-h-6 justify-center pr-9 text-left">
            <DialogTitle>{t('dapp.editCap')}</DialogTitle>
            <DialogDescription>{t('dapp.capDescription')}</DialogDescription>
          </DialogHeader>
          <label className="block space-y-2">
            <span className="text-xs text-muted">{confirmation.token.symbol}</span>
            <AmountInput
              as={Input}
              value={draft}
              decimals={confirmation.token.decimals}
              autoComplete="off"
              disabled={saving}
              placeholder={confirmation.unlimited ? t('dapp.unlimited') : '0'}
              aria-label={t('dapp.spendingCap')}
              onValueChange={value => {
                setDraft(value)
                setError('')
              }}
            />
          </label>
          <div className="flex flex-col gap-2">
            <Button
              type="button"
              variant="outline"
              disabled={saving}
              onClick={() => void commit(unlimitedSpendingCapRaw())}
            >
              {t('dapp.unlimited')}
            </Button>
            {suggestion !== null && (
              <Button
                type="button"
                variant="outline"
                disabled={saving}
                onClick={() => void commit(suggestion)}
              >
                {t('dapp.useSuggestion')}
              </Button>
            )}
          </div>
          {error && (
            <p role="alert" className="text-sm text-danger">
              {error}
            </p>
          )}
          <Button type="button" disabled={saving} isLoading={saving} onClick={save}>
            {t('common.save')}
          </Button>
        </DialogContent>
      </Dialog>
    </>
  )
}

function sendingAmount(confirmation: Extract<EvmDappConfirmation, { kind: 'sending' }>): {
  readonly amount: string
  readonly symbol: string | null
} {
  const decimals = confirmation.asset.decimals
  if (decimals === null) return { amount: confirmation.amountRaw, symbol: null }
  return {
    amount: formatBaseUnitDecimalAmount(confirmation.amountRaw, decimals),
    symbol: confirmation.asset.symbol
  }
}

export function EvmDappConfirmationReview({
  confirmation,
  domain,
  chainName,
  iconChain,
  networkName,
  accountAddress,
  accountMode,
  fee,
  advancedSections,
  siteAmountRaw,
  onEditSpendingCap
}: {
  readonly confirmation: EvmDappConfirmation
  readonly domain: string
  readonly chainName: string
  readonly iconChain?: string
  readonly networkName: string
  readonly accountAddress: string
  readonly accountMode?: DAppExecutionMode
  readonly fee?: ReactNode
  readonly advancedSections: readonly SigningSummaryReviewSection[]
  readonly siteAmountRaw?: string | null
  readonly onEditSpendingCap?: (amountRaw: string) => Promise<void>
}) {
  const { t } = useTranslation()
  const showsFee =
    confirmation.kind === 'spending-cap-transaction' ||
    confirmation.kind === 'sending' ||
    confirmation.kind === 'transaction-request'
  const network = (
    <DAppNetworkCard
      chain={iconChain ?? chainName}
      network={networkName}
      fee={showsFee ? fee : undefined}
    />
  )
  const requestFrom = (
    <Field label={t('dapp.requestFrom')}>
      <span className="wrap-anywhere">{domain}</span>
    </Field>
  )

  return (
    <div className="space-y-5">
      {accountMode === 'private' && confirmation.kind !== 'sending' && (
        <section
          aria-label={t('account.incognitoAccount')}
          className="flex min-w-0 items-center gap-2 rounded-xl bg-primary/6 px-3 py-2"
        >
          <ExecutionAccountBadge mode="private" />
          <span
            className="min-w-0 flex-1 truncate font-mono text-[11px] text-muted"
            title={accountAddress}
          >
            {accountAddress}
          </span>
        </section>
      )}

      {confirmation.kind === 'spending-cap-transaction' && (
        <>
          <DetailCard>
            {confirmation.editable && onEditSpendingCap ? (
              <SpendingCapEditor
                confirmation={confirmation}
                siteAmountRaw={siteAmountRaw}
                onEditSpendingCap={onEditSpendingCap}
              />
            ) : (
              <div>
                <p className="text-sm text-muted">{t('dapp.spendingCap')}</p>
                <CapAmount
                  amount={formatSpendingCap(confirmation.amountRaw, confirmation.token.decimals)}
                  symbol={confirmation.token.symbol}
                  unlimited={confirmation.unlimited}
                />
              </div>
            )}
            <div className="mt-2 border-t border-border/60">
              <Field label={t('dapp.spender')} mono>
                <AddressValue value={confirmation.spender} />
              </Field>
            </div>
          </DetailCard>
          {network}
          <DetailCard>
            {requestFrom}
            <Field label={t('dapp.interactingWith')} mono={!confirmation.editable}>
              {confirmation.editable ? (
                confirmation.token.symbol
              ) : (
                <AddressValue value={confirmation.token.contractAddress} />
              )}
            </Field>
            <Field label={t('dapp.method')}>{t('activity.approve')}</Field>
          </DetailCard>
          <CollapsedSection
            title={t('dapp.data')}
            copyText={confirmation.calldata}
            copyLabel={t('dapp.copyCalldata')}
          >
            <Field label={t('dapp.function')}>approve</Field>
            <Field label={t('dapp.spender')} mono>
              <AddressValue value={confirmation.spender} />
            </Field>
            <Field label={t('dapp.value')} mono>
              {confirmation.amountRaw}
            </Field>
          </CollapsedSection>
        </>
      )}

      {confirmation.kind === 'sending' && (
        <>
          <DetailCard>
            <CapAmount
              amount={sendingAmount(confirmation).amount}
              symbol={sendingAmount(confirmation).symbol}
              unlimited={false}
            />
            <div className="mt-2 border-t border-border/60">
              <Field label={t('send.from')} mono>
                <span className="inline-flex min-w-0 flex-col items-end gap-1">
                  <AddressValue value={confirmation.from} />
                  {accountMode === 'private' && <ExecutionAccountBadge mode="private" />}
                </span>
              </Field>
              <Field label={t('send.to')} mono>
                <AddressValue value={confirmation.to} />
              </Field>
            </div>
          </DetailCard>
          {network}
          {confirmation.asset.kind === 'erc20' && (
            <DetailCard>
              <Field
                label={t('dapp.interactingWith')}
                mono={confirmation.asset.symbol === null || confirmation.asset.chainRead}
              >
                {confirmation.asset.symbol !== null && !confirmation.asset.chainRead ? (
                  confirmation.asset.symbol
                ) : (
                  <AddressValue value={confirmation.asset.contractAddress} />
                )}
              </Field>
            </DetailCard>
          )}
          {confirmation.calldata !== null && confirmation.method !== null && (
            <CollapsedSection
              title={t('dapp.data')}
              copyText={confirmation.calldata}
              copyLabel={t('dapp.copyCalldata')}
            >
              <Field label={t('dapp.function')}>{confirmation.method}</Field>
              <Field label={t('send.to')} mono>
                <AddressValue value={confirmation.to} />
              </Field>
              <Field label={t('dapp.value')} mono>
                {confirmation.amountRaw}
              </Field>
            </CollapsedSection>
          )}
        </>
      )}

      {confirmation.kind === 'transaction-request' && (
        <>
          {network}
          <DetailCard>
            {requestFrom}
            {confirmation.contractAddress !== null && (
              <Field label={t('dapp.interactingWith')} mono>
                <AddressValue value={confirmation.contractAddress} />
              </Field>
            )}
            {confirmation.selector !== null && (
              <Field label={t('dapp.method')} mono>
                {confirmation.selector}
              </Field>
            )}
          </DetailCard>
          <CollapsedSection
            title={t('dapp.data')}
            copyText={confirmation.calldata}
            copyLabel={t('dapp.copyCalldata')}
          >
            <p className="break-all py-2 font-mono text-xs leading-5 text-foreground/90">
              {confirmation.calldata}
            </p>
          </CollapsedSection>
        </>
      )}

      {confirmation.kind === 'spending-cap-signature' && (
        <>
          <DetailCard>
            <div className="space-y-4">
              {confirmation.authorization.tokens.map((token, index) => (
                <div key={`${token.contractAddress}-${index}`}>
                  <p className="text-sm text-muted">
                    {t(
                      confirmation.authorization.kind === 'transfer'
                        ? 'send.amount'
                        : 'dapp.spendingCap'
                    )}
                  </p>
                  <CapAmount
                    amount={token.amount}
                    symbol={token.symbol}
                    unlimited={token.unlimited}
                  />
                </div>
              ))}
            </div>
            <div className="mt-2 border-t border-border/60">
              <Field label={t('dapp.spender')} mono>
                <AddressValue value={confirmation.authorization.spender} />
              </Field>
            </div>
          </DetailCard>
          {network}
          <DetailCard>
            {requestFrom}
            <Field
              label={t('dapp.interactingWith')}
              mono={confirmation.authorization.tokens.some(
                token => token.chainRead || token.symbol === null
              )}
            >
              {confirmation.authorization.tokens.map((token, index) => (
                <span key={`${token.contractAddress}-${index}`}>
                  {index > 0 ? ', ' : null}
                  {token.chainRead || token.symbol === null ? (
                    <AddressValue value={token.contractAddress} />
                  ) : (
                    token.symbol
                  )}
                </span>
              ))}
            </Field>
          </DetailCard>
          <CollapsedSection
            title={t('dapp.message')}
            copyText={confirmation.copyText}
            copyLabel={t('dapp.copyMessage')}
          >
            <MessageRows rows={confirmation.messageRows} />
          </CollapsedSection>
        </>
      )}

      {confirmation.kind === 'signature-request' && (
        <>
          {network}
          <DetailCard>
            {requestFrom}
            {confirmation.interactingAddress !== null && (
              <Field
                label={t('dapp.interactingWith')}
                mono={confirmation.interactingSymbol === null}
              >
                {confirmation.interactingSymbol ?? (
                  <AddressValue value={confirmation.interactingAddress} />
                )}
              </Field>
            )}
          </DetailCard>
          <CollapsedSection
            title={t('dapp.message')}
            copyText={confirmation.copyText}
            copyLabel={t('dapp.copyMessage')}
          >
            <MessageRows rows={confirmation.messageRows} />
          </CollapsedSection>
        </>
      )}

      <AdvancedSections sections={advancedSections} />
    </div>
  )
}

function MessageRows({
  rows
}: {
  readonly rows: readonly { readonly label: string; readonly value: string }[]
}) {
  const { t } = useTranslation()
  if (rows.length === 0) return <p className="py-2 text-xs text-muted">{t('dapp.none')}</p>
  return rows.map((row, index) => (
    <div key={`${row.label}-${index}`} className="min-w-0 py-2">
      <p className="text-xs text-muted">{row.label.replace(/^Message\./, '')}</p>
      <p className="mt-1 whitespace-pre-wrap break-all font-mono text-sm leading-5 text-foreground">
        {row.value}
      </p>
    </div>
  ))
}
