import type { ReactNode } from 'react'
import { Icon } from '@iconify/react'
import { useTranslation, type MessageKey } from '@/i18n'
import type { SigningSummary } from '@/core/keyring/domain'
import { cn } from '@/lib/utils'
import {
  CopyFeedbackIcon,
  CopyToast,
  useCopyToClipboard
} from '@/popup/components/common/CopyToast'
import { AmountDisplay } from '@/popup/components/common/AmountDisplay'
import { ChainIcon } from '@/popup/components/common/ChainIcon'
import { TokenIcon } from '@/popup/components/tokens/TokenIcon'
import { ApprovalWindowLayout } from '@/popup/components/dapp/ApprovalWindowLayout'
import {
  ApprovalContextCard,
  ApprovalRequestHeader,
  DAppNetworkCard,
  DAppRequestHeader
} from '@/popup/components/dapp/ApprovalRequestPresentation'
import { Button } from '@/popup/components/ui/button'
import {
  buildSigningSummaryReviewModel,
  type EvmReviewPresentationOptions,
  type SigningSummaryReviewRow,
  type SigningSummaryReviewSection
} from '@/popup/services/signing-review'
import {
  type EvmDappConfirmation,
  presentEvmDappConfirmation
} from '@/popup/services/signing-review/evm-confirmation-template'
import { EvmDappConfirmationReview } from './EvmDappConfirmationReview'
import type { DAppExecutionMode } from '@/core/dapp/dapp-execution-mode'
import { ExecutionAccountBadge } from '@/popup/components/account/ExecutionAccountSelector'

const evmTitleKeys = {
  'spending-cap-transaction': 'dapp.capRequest',
  'spending-cap-signature': 'dapp.capRequest',
  sending: 'dapp.sending',
  'transaction-request': 'dapp.transactionRequest',
  'signature-request': 'dapp.signatureRequest'
} as const satisfies Record<EvmDappConfirmation['kind'], MessageKey>

export type SigningRequestSource =
  | { readonly kind: 'wallet' }
  | {
      readonly kind: 'dapp'
      readonly domain: string
      readonly pageUrl: string
    }

export interface SigningSummaryReviewProps {
  readonly summary: SigningSummary
  readonly chainName: string
  readonly iconChain?: string
  readonly networkName: string
  readonly accountName: string
  readonly accountAddress: string
  readonly source: SigningRequestSource
  readonly accountMode?: DAppExecutionMode
  readonly isSubmitting?: boolean
  readonly confirmDisabled?: boolean
  readonly feeControl?: ReactNode
  readonly notice?: ReactNode
  readonly walletTitle?: string
  readonly evmPresentation?: EvmReviewPresentationOptions
  readonly confirmLabel?: string
  readonly confirmLoading?: boolean
  readonly typedDataJson?: string | null
  readonly siteAmountRaw?: string | null
  readonly onEditSpendingCap?: (amountRaw: string) => Promise<void>
  readonly onReject: () => void
  readonly onConfirm: () => void
}

function ReviewValue({
  row,
  accountMode
}: {
  readonly row: SigningSummaryReviewRow
  readonly accountMode?: DAppExecutionMode
}) {
  const { t } = useTranslation()
  const showPrivateAccount = row.label === 'From' && accountMode === 'private'

  return (
    <p
      className={cn(
        'min-w-0 whitespace-pre-wrap text-right text-xs leading-5 text-foreground/90',
        row.code && !row.amount && 'font-mono',
        row.breakAll && 'break-all',
        row.tone === 'warning' && 'text-warning',
        row.tone === 'danger' && 'text-danger'
      )}
      title={row.title ?? row.value}
    >
      {row.amount ? (
        <AmountDisplay
          value={row.amount.value}
          symbol={row.amount.symbol}
          profile={row.amount.profile}
        />
      ) : (
        row.value
      )}
      {showPrivateAccount && (
        <span
          aria-label={t('account.incognitoAccount')}
          className="mt-1.5 flex justify-end leading-none"
        >
          <ExecutionAccountBadge mode="private" />
        </span>
      )}
    </p>
  )
}

function walletNetworkValue(chainName: string, networkName: string, iconChain?: string): ReactNode {
  if (!iconChain) return `${chainName} · ${networkName}`
  return (
    <span className="inline-flex max-w-full items-center justify-end gap-1.5">
      <ChainIcon
        chain={iconChain}
        width={16}
        height={16}
        className="rounded-full"
        showTooltip={false}
      />
      <span className="min-w-0 truncate">{networkName}</span>
    </span>
  )
}

function ReviewLabel({ label }: { label: string }) {
  if (label === 'Maximum fee' || label === 'RPC total fee' || label === 'Fee') return 'Network fee'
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

function isPrimaryMessageRow(row: SigningSummaryReviewRow): boolean {
  return row.label === 'Content' || row.label.startsWith('Message.')
}

function isAdvancedTransactionRow(sectionTitle: string, row: SigningSummaryReviewRow): boolean {
  if (
    row.label === 'Execution' ||
    sectionTitle === 'Request' ||
    sectionTitle === 'Contract data' ||
    /^Inputs \(/.test(sectionTitle)
  ) {
    return true
  }
  return /^(?:Schema|Chain ID|Signer|PSBT version|Signing inputs|Gas limit|Nonce|Transaction type|Method selector|Gas price|Max fee per gas|Priority fee per gas|Message version|Recent blockhash|Required signers|Address table lookups|Compute unit limit|CU price|Max priority fee|Simulation|Simulated units|Public key|Script|Outpoint|Sighash|Signing hash|TRON prefix|Timestamp|Expiration|Reference |Instruction \d+$)|(?: encoding| size| SHA-256)$/.test(
    row.label
  )
}

function ReviewRows({
  rows,
  accountMode
}: {
  readonly rows: readonly SigningSummaryReviewRow[]
  readonly accountMode?: DAppExecutionMode
}) {
  return rows.map((row, index) => (
    <div
      key={`${row.label}-${index}`}
      className="grid grid-cols-[104px_minmax(0,1fr)] gap-3 py-2.5"
    >
      <span className="min-w-0 break-words text-xs leading-5 text-muted">
        <ReviewLabel label={row.label} />
      </span>
      <ReviewValue row={row} accountMode={accountMode} />
    </div>
  ))
}

function AdvancedReview({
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
            <ReviewRows rows={section.rows} />
          </section>
        ))}
      </div>
    </details>
  )
}

function evmTemplateAdvancedSections(
  model: ReturnType<typeof buildSigningSummaryReviewModel>,
  message: boolean
): readonly SigningSummaryReviewSection[] {
  return model.sections
    .map(section => ({
      ...section,
      rows: section.rows.filter(row =>
        message ? !isPrimaryMessageRow(row) : isAdvancedTransactionRow(section.title, row)
      )
    }))
    .filter(section => section.rows.length > 0)
}

function reviewedNetworkFee(
  model: ReturnType<typeof buildSigningSummaryReviewModel>,
  feeControl: ReactNode | undefined
): ReactNode {
  if (feeControl) return feeControl
  const feeRow = model.sections
    .flatMap(section => section.rows)
    .find(
      row => row.label === 'Fee' || row.label === 'Maximum fee' || row.label === 'RPC total fee'
    )
  if (!feeRow) return undefined
  return (
    <span
      title={feeRow.title ?? feeRow.value}
      className="font-sans text-sm tabular-nums text-foreground/90"
    >
      {feeRow.value}
    </span>
  )
}

function DAppMessageReview({
  model,
  chainName,
  iconChain,
  networkName
}: {
  readonly model: ReturnType<typeof buildSigningSummaryReviewModel>
  readonly chainName: string
  readonly iconChain?: string
  readonly networkName: string
}) {
  const { t } = useTranslation()
  const { copyToClipboard, showToast, isCopied } = useCopyToClipboard()
  const primaryRows = model.sections.flatMap(section => section.rows.filter(isPrimaryMessageRow))
  const fallbackRows = model.sections.find(section => section.title !== 'Request')?.rows ?? []
  const messageRows = primaryRows.length > 0 ? primaryRows : fallbackRows
  const advancedSections = model.sections
    .map(section => ({
      ...section,
      rows: section.rows.filter(row => !messageRows.includes(row))
    }))
    .filter(section => section.rows.length > 0)
  const copyValue = messageRows.map(row => row.value).join('\n')

  return (
    <>
      <CopyToast show={showToast} />
      <section aria-label={t('dapp.message')} className="rounded-2xl bg-card/70 p-4">
        <div className="mb-3 flex items-center justify-between gap-3">
          <h2 className="text-sm text-foreground/80">{t('dapp.message')}</h2>
          <button
            type="button"
            aria-label={t('dapp.copyMessage')}
            title={t('dapp.copyMessage')}
            className="flex size-7 items-center justify-center rounded-lg text-muted transition-colors hover:bg-foreground/10 hover:text-foreground"
            onClick={() => void copyToClipboard(copyValue)}
          >
            <CopyFeedbackIcon copied={isCopied()} width={16} height={16} />
          </button>
        </div>
        {messageRows.length === 1 ? (
          <p className="whitespace-pre-wrap break-words font-mono text-sm leading-6 text-foreground">
            {messageRows[0]?.value}
          </p>
        ) : (
          <div className="space-y-3">
            {messageRows.map((row, index) => (
              <div key={`${row.label}-${index}`} className="min-w-0">
                <p className="text-xs text-muted">{row.label.replace(/^Message\./, '')}</p>
                <p className="mt-1 whitespace-pre-wrap break-all font-mono text-sm leading-5 text-foreground">
                  {row.value}
                </p>
              </div>
            ))}
          </div>
        )}
      </section>

      <DAppNetworkCard chain={iconChain ?? chainName} network={networkName} />
      <AdvancedReview sections={advancedSections} />
    </>
  )
}

function DAppTokenAuthorizationReview({
  model,
  chainName,
  iconChain,
  networkName,
  accountName,
  accountMode
}: {
  readonly model: ReturnType<typeof buildSigningSummaryReviewModel>
  readonly chainName: string
  readonly iconChain?: string
  readonly networkName: string
  readonly accountName: string
  readonly accountMode?: DAppExecutionMode
}) {
  const { t } = useTranslation()
  const authorization = model.tokenAuthorization
  if (!authorization) return null
  return (
    <>
      <section aria-label={t('dapp.authorizedTokens')} className="rounded-2xl bg-card/70 p-4">
        <span className="rounded-md bg-foreground/5 px-2 py-1 text-xs text-muted">
          {authorization.protocol}
        </span>
        {authorization.kind === 'transfer' && (
          <p className="mt-3 text-sm text-muted">{t('dapp.maxTransferable')}</p>
        )}
        <div className="mt-4 space-y-4">
          {authorization.tokens.map((token, index) => (
            <div key={`${token.contractAddress}-${index}`} className="min-w-0">
              <div className="flex min-w-0 items-center gap-3">
                <TokenIcon assetId={token.assetId} symbol={token.symbol ?? '?'} size={40} />
                <div className="min-w-0 flex-1">
                  {token.symbol === null && (
                    <p className="mb-1 text-sm text-muted">
                      {t(token.unlimited ? 'dapp.unknownToken' : 'dapp.rawTokenAmount')}
                    </p>
                  )}
                  <div
                    className={cn(
                      'min-w-0 font-semibold',
                      token.symbol === null ? 'text-base' : 'text-xl',
                      token.unlimited && 'text-warning'
                    )}
                  >
                    {token.unlimited ? (
                      <span className="break-words">
                        {t('dapp.unlimited')} {token.symbol ?? ''}
                      </span>
                    ) : (
                      <AmountDisplay value={token.amount} symbol={token.symbol ?? undefined} />
                    )}
                  </div>
                </div>
              </div>
              <p className="mt-2 break-all font-mono text-[11px] leading-4 text-muted">
                {token.contractAddress}
              </p>
              {token.expiration && (
                <div className="mt-2 flex items-start justify-between gap-3 text-xs leading-5">
                  <span className="shrink-0 text-muted">{t('dapp.authorizationExpiry')}</span>
                  <span className="text-right">{token.expiration}</span>
                </div>
              )}
            </div>
          ))}
        </div>
      </section>
      <section
        aria-label={t('dapp.authorizationDetails')}
        className="rounded-2xl bg-card/70 px-4 py-1"
      >
        <ReviewRows
          rows={[
            {
              label: t('dapp.authorizedSpender'),
              value: authorization.spender,
              code: true,
              breakAll: true
            },
            { label: t('dapp.signatureDeadline'), value: authorization.signatureDeadline },
            ...(authorization.kind === 'transfer'
              ? [{ label: t('send.recipient'), value: t('dapp.recipientUnspecified') }]
              : [])
          ]}
        />
        <div className="grid grid-cols-[104px_minmax(0,1fr)] gap-3 py-2.5 text-xs leading-5">
          <span className="text-muted">{t('dapp.signingAccount')}</span>
          <div className="min-w-0 text-right">
            <p className="break-words">{accountName}</p>
            <p className="break-all font-mono">{authorization.owner}</p>
            {accountMode === 'private' && (
              <span className="mt-1.5 flex justify-end">
                <ExecutionAccountBadge mode="private" />
              </span>
            )}
          </div>
        </div>
      </section>
      <DAppNetworkCard chain={iconChain ?? chainName} network={networkName} />
      <AdvancedReview sections={model.sections} />
    </>
  )
}

function DAppTransactionReview({
  model,
  chainName,
  iconChain,
  networkName,
  accountMode,
  feeControl
}: {
  readonly model: ReturnType<typeof buildSigningSummaryReviewModel>
  readonly chainName: string
  readonly iconChain?: string
  readonly networkName: string
  readonly accountMode?: DAppExecutionMode
  readonly feeControl?: ReactNode
}) {
  const feeRow = model.sections
    .flatMap(section => section.rows)
    .find(
      row => row.label === 'Fee' || row.label === 'Maximum fee' || row.label === 'RPC total fee'
    )
  const networkFee =
    feeControl ??
    (feeRow ? (
      <span
        title={feeRow.title ?? feeRow.value}
        className="font-sans text-sm tabular-nums text-foreground/90"
      >
        {feeRow.value}
      </span>
    ) : undefined)
  const detailSections = model.sections
    .filter(section => section.title !== 'Request')
    .map(section => ({
      ...section,
      rows: section.rows.filter(
        row => !isAdvancedTransactionRow(section.title, row) && row !== feeRow
      )
    }))
    .filter(section => section.rows.length > 0)
  const advancedSections = model.sections
    .map(section => ({
      ...section,
      rows: section.rows.filter(row => isAdvancedTransactionRow(section.title, row))
    }))
    .filter(section => section.rows.length > 0)

  return (
    <>
      {detailSections.slice(0, 1).map(section => (
        <section
          key={section.title}
          aria-label={section.title}
          className="overflow-hidden rounded-2xl bg-card/70"
        >
          <h2 className="px-4 pt-3.5 text-sm text-foreground/80">{section.title}</h2>
          <div className="space-y-2 px-4 pb-3">
            <ReviewRows rows={section.rows} accountMode={accountMode} />
          </div>
        </section>
      ))}
      <DAppNetworkCard chain={iconChain ?? chainName} network={networkName} fee={networkFee} />
      {detailSections.slice(1).map(section => (
        <section
          key={section.title}
          aria-label={section.title}
          className="overflow-hidden rounded-2xl bg-card/70"
        >
          <h2 className="px-4 pt-3.5 text-sm text-foreground/80">{section.title}</h2>
          <div className="space-y-2 px-4 pb-3">
            <ReviewRows rows={section.rows} />
          </div>
        </section>
      ))}
      <AdvancedReview sections={advancedSections} />
    </>
  )
}

export function SigningSummaryReview({
  summary,
  chainName,
  iconChain,
  networkName,
  accountName,
  accountAddress,
  source,
  accountMode,
  isSubmitting = false,
  confirmDisabled = false,
  feeControl,
  notice,
  walletTitle,
  evmPresentation,
  confirmLabel: confirmLabelOverride,
  confirmLoading = false,
  typedDataJson,
  siteAmountRaw,
  onEditSpendingCap,
  onReject,
  onConfirm
}: SigningSummaryReviewProps) {
  const { t } = useTranslation()
  const model = buildSigningSummaryReviewModel(summary, evmPresentation)
  const evmConfirmation =
    source.kind === 'dapp'
      ? presentEvmDappConfirmation(summary, evmPresentation ?? {}, typedDataJson)
      : null
  const isBlocked = model.level === 'blocked'
  const isDAppMessage = source.kind === 'dapp' && model.operation === 'message'
  const isDAppTransaction = source.kind === 'dapp' && model.operation === 'transaction'
  const isDAppTokenAuthorization = source.kind === 'dapp' && model.tokenAuthorization !== undefined
  const hideReviewableUnknownEvmCall =
    isDAppTransaction && summary.schema === 'evm.transaction.v1' && model.level === 'caution'
  const visibleIssues = hideReviewableUnknownEvmCall
    ? model.issues.filter(issue => issue.code !== 'unrecognized-call')
    : model.issues
  const isCaution = model.level === 'caution' && visibleIssues.length > 0
  const reviewConfirmLabel = isBlocked
    ? t('dapp.signingBlocked')
    : isCaution
      ? t('dapp.confirmAnyway')
      : isDAppTokenAuthorization
        ? t('dapp.signAuthorization')
        : model.operation === 'message'
          ? t('dapp.signMessage')
          : t('common.confirm')
  const renderedConfirmLabel =
    !isBlocked && confirmLabelOverride !== undefined ? confirmLabelOverride : reviewConfirmLabel
  const requestTone = isBlocked ? 'blocked' : isCaution ? 'caution' : 'standard'

  return (
    <ApprovalWindowLayout
      footer={
        <div className="flex gap-3">
          <Button
            variant="outline"
            size="lg"
            className="flex-1"
            disabled={isSubmitting}
            onClick={onReject}
          >
            {t('dapp.reject')}
          </Button>
          <Button
            variant={isBlocked ? 'secondary' : 'default'}
            size="lg"
            className="flex-1"
            disabled={isBlocked || confirmDisabled}
            isLoading={isSubmitting || confirmLoading}
            onClick={onConfirm}
          >
            {renderedConfirmLabel}
          </Button>
        </div>
      }
    >
      <main aria-label={t('dapp.signingReview')} className="space-y-5">
        {source.kind === 'dapp' ? (
          <DAppRequestHeader
            domain={source.domain}
            pageUrl={source.pageUrl}
            action={
              evmConfirmation
                ? t(evmTitleKeys[evmConfirmation.kind])
                : isDAppTokenAuthorization
                  ? model.title
                  : model.operation === 'message'
                    ? t('dapp.signMessage')
                    : t('dapp.reviewTransaction')
            }
            description={evmConfirmation ? undefined : model.description}
            tone={requestTone}
          />
        ) : (
          <ApprovalRequestHeader
            chain={chainName}
            title={walletTitle ?? model.title}
            description={model.description}
            badge={t(isBlocked ? 'dapp.blocked' : isCaution ? 'dapp.extraReview' : 'dapp.decoded')}
            tone={requestTone}
          />
        )}

        {source.kind === 'wallet' && (
          <ApprovalContextCard
            ariaLabel={t('dapp.signingContext')}
            rows={[
              {
                label: t('send.network'),
                value: walletNetworkValue(chainName, networkName, iconChain)
              },
              { label: t('portfolio.account'), value: accountName },
              {
                label: t('portfolio.address'),
                value: accountAddress,
                code: true,
                title: accountAddress
              }
            ]}
          />
        )}

        {source.kind === 'dapp' &&
          accountMode === 'private' &&
          !evmConfirmation &&
          !isDAppTransaction &&
          !isDAppTokenAuthorization && (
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

        {notice}

        {source.kind === 'wallet' && feeControl && (
          <section
            aria-label={t('send.networkFee')}
            className="rounded-xl border border-border bg-card/35 p-3"
          >
            <div className="flex items-center justify-between gap-3">
              <span className="text-xs text-muted">{t('send.networkFee')}</span>
              {feeControl}
            </div>
          </section>
        )}

        {visibleIssues.length > 0 && (
          <section
            role={isBlocked ? 'alert' : 'status'}
            aria-label={t(isBlocked ? 'dapp.signingBlocked' : 'dapp.signingWarnings')}
            className={cn(
              'space-y-3 rounded-xl border p-3',
              isBlocked
                ? 'border-danger/40 bg-danger/10'
                : 'border-warning/40 bg-warning-surface text-warning'
            )}
          >
            {visibleIssues.map((issue, index) => (
              <div key={`${issue.title}-${index}`} className="min-w-0">
                <h2 className="text-xs font-semibold">{issue.title}</h2>
                <p
                  className={cn(
                    'mt-0.5 text-xs leading-5',
                    isBlocked ? 'text-foreground/70' : 'text-warning'
                  )}
                >
                  {issue.description}
                </p>
              </div>
            ))}
          </section>
        )}

        {evmConfirmation && source.kind === 'dapp' ? (
          <EvmDappConfirmationReview
            confirmation={evmConfirmation}
            domain={source.domain}
            chainName={chainName}
            iconChain={iconChain}
            networkName={networkName}
            accountAddress={accountAddress}
            accountMode={accountMode}
            fee={reviewedNetworkFee(model, feeControl)}
            advancedSections={evmTemplateAdvancedSections(
              model,
              evmConfirmation.kind === 'signature-request' ||
                evmConfirmation.kind === 'spending-cap-signature'
            )}
            siteAmountRaw={siteAmountRaw}
            onEditSpendingCap={onEditSpendingCap}
          />
        ) : isDAppTokenAuthorization ? (
          <DAppTokenAuthorizationReview
            model={model}
            chainName={chainName}
            iconChain={iconChain}
            networkName={networkName}
            accountName={accountName}
            accountMode={accountMode}
          />
        ) : isDAppMessage ? (
          <DAppMessageReview
            model={model}
            chainName={chainName}
            iconChain={iconChain}
            networkName={networkName}
          />
        ) : isDAppTransaction ? (
          <DAppTransactionReview
            model={model}
            chainName={chainName}
            iconChain={iconChain}
            networkName={networkName}
            accountMode={accountMode}
            feeControl={feeControl}
          />
        ) : (
          model.sections.map(section => (
            <section key={section.title} aria-label={section.title} className="space-y-2">
              <h2 className="px-1 text-xs font-medium uppercase tracking-wide text-muted">
                {section.title}
              </h2>
              <div className="space-y-2 overflow-hidden rounded-xl border border-border bg-card/25 px-3 py-2">
                {section.rows
                  .filter(
                    row => !feeControl || (row.label !== 'Fee' && row.label !== 'Maximum fee')
                  )
                  .map((row, index) => (
                    <div
                      key={`${row.label}-${index}`}
                      className="grid grid-cols-[104px_minmax(0,1fr)] gap-3 py-2.5"
                    >
                      <span className="min-w-0 break-words text-xs leading-5 text-muted">
                        <ReviewLabel label={row.label} />
                      </span>
                      <ReviewValue row={row} />
                    </div>
                  ))}
              </div>
            </section>
          ))
        )}
      </main>
    </ApprovalWindowLayout>
  )
}
