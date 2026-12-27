import { Icon } from '@iconify/react'
import { useState, type ReactNode } from 'react'
import { isExternalShieldDepositActivity } from '@/core/activity/activity-balance-domains'
import { getZcashChainId } from '@/core/chains/registry'
import type { ConfidentialFundingPlan } from '@/services/confidential'
import { formatExplorerUrl } from '@/lib/block-explorer-preferences'
import { formatSortAddress } from '@/lib/format'
import { cn } from '@/lib/utils'
import { getTransactionStatusToneClassName } from '@/lib/transaction-status-presentation'
import { isActivityTransactionHash } from '@/services/activity/activity-transaction-references'
import type {
  ActivityTransactionFallback,
  ActivityTransactionView
} from '@/services/activity/activity-transaction-model'
import { displayNearActivityPublicKey } from '@/services/chains/near/display-near-access-key'
import { AmountDisplay } from '../common/AmountDisplay'
import { ChainIcon } from '../common/ChainIcon'
import { CopyFeedbackIcon, CopyToast, useCopyToClipboard } from '../common/CopyToast'
import { DetailRow } from '../common/DetailRow'
import { useTranslation } from '@/i18n'
import { AccountDomainBadge } from '../account/AccountDomainBadge'
import { PrivateAddressWarningDialog } from '../account/PrivateAddressWarningDialog'
import { useZcashFundingLabels, ZcashFundingBadge } from '../zcash/ZcashFundingBadge'
import { TokenIcon } from '../tokens/TokenIcon'
import { ActivityInteractionIcon } from './ActivityInteractionIcon'
import { ActivityRouteTokenIcons } from './ActivityRouteTokenIcons'
import { TransactionProgressSteps } from './TransactionProgressSteps'
import { TransactionReferenceValue } from './TransactionReferenceValue'
import { TransactionNotice } from './TransactionNotice'
import type { TransactionProgressStep } from '@/core/swap/transaction-progress'
import {
  getActivityAccountRouteLabel,
  getActivityCancellationPresentation,
  getClusterChildStatusLabel,
  isOwnedAccountTransfer
} from '@/services/activity/multichain-activity-presentation'

function RouteIcon({ alias }: { readonly alias?: string }) {
  return alias ? (
    <ChainIcon
      chain={alias}
      width={18}
      height={18}
      className="size-[18px] shrink-0"
      showTooltip={false}
    />
  ) : (
    <Icon icon="lucide:network" width={18} height={18} className="shrink-0" aria-hidden />
  )
}

function ActivityNetworkLabel({ alias, name }: { readonly alias?: string; readonly name: string }) {
  return (
    <span className="inline-flex min-w-0 items-center justify-end gap-1.5">
      <RouteIcon alias={alias} />
      <span className="min-w-0 truncate" title={name}>
        {name}
      </span>
    </span>
  )
}

export function ActivityTransactionHero({ view }: { readonly view: ActivityTransactionView }) {
  const { t } = useTranslation()
  const { item, swap } = view
  if (swap) {
    return (
      <div className="flex flex-col items-center py-7 text-center" data-activity-swap-detail>
        <ActivityRouteTokenIcons item={item} route={swap} size="detail" />
        {swap.isExternalDeposit || view.actionSide === 'destination' ? (
          <div className="mt-4 max-w-full">
            <p className="text-sm text-muted">
              {t(
                view.isRefunded
                  ? 'activity.refund'
                  : swap.destinationIsSettled
                    ? 'activity.received'
                    : 'transaction.expected'
              )}
            </p>
            <div
              className={cn(
                'mt-1 break-all font-sans text-3xl font-bold tabular-nums',
                swap.destinationIsSettled && !view.isRefunded && 'text-primary'
              )}
            >
              {view.isRefunded ? (
                swap.source ? (
                  <AmountDisplay value={swap.source.exact} symbol={swap.source.symbol} />
                ) : (
                  '—'
                )
              ) : swap.destination ? (
                <AmountDisplay
                  value={swap.destination.exact}
                  prefix="+"
                  symbol={swap.destination.symbol}
                />
              ) : swap.source ? (
                <AmountDisplay value={swap.source.exact} prefix="+" symbol={swap.source.symbol} />
              ) : (
                '—'
              )}
            </div>
          </div>
        ) : (
          <>
            <div className="mt-4 max-w-full break-all font-sans text-3xl font-bold tabular-nums">
              {swap.source ? (
                <AmountDisplay value={swap.source.exact} prefix="−" symbol={swap.source.symbol} />
              ) : (
                '—'
              )}
            </div>
            {swap.destination &&
              !swap.hideDestinationCredit &&
              !view.isRefunded &&
              (view.actionSide !== 'source' ||
                view.isShieldSend ||
                !isOwnedAccountTransfer(swap)) && (
                <div className="mt-1 max-w-full break-all font-sans text-sm text-muted tabular-nums">
                  {view.isShieldSend
                    ? t('activity.recipientReceives')
                    : swap.destinationIsSettled
                      ? t('activity.received')
                      : t('transaction.expected')}{' '}
                  <AmountDisplay
                    value={swap.destination.exact}
                    prefix={view.isShieldSend ? '' : '+'}
                    symbol={swap.destination.symbol}
                  />
                </div>
              )}
          </>
        )}
      </div>
    )
  }
  const amount = item.snapshot?.primaryAmount
  return (
    <div className="flex flex-col items-center py-8 text-center">
      <div className="relative mb-4">
        {view.interaction ? (
          <ActivityInteractionIcon
            presentation={view.interaction}
            chainIconAlias={view.primaryChainIconAlias}
            size="hero"
          />
        ) : view.displayMetadata && amount ? (
          <TokenIcon
            assetId={amount.assetId}
            symbol={view.amount?.symbol ?? t('portfolio.asset')}
            icon={view.displayMetadata.iconUrl}
            size="xl"
            showBadge
            badgeType={view.isIncoming ? 'receive' : 'send'}
          />
        ) : (
          <div className="flex size-16 items-center justify-center rounded-full bg-card">
            <Icon
              icon={view.isIncoming ? 'radix-icons:arrow-bottom-left' : 'lucide:send'}
              width={26}
              height={26}
            />
          </div>
        )}
      </div>
      {view.showChanges && view.changes.length > 0 ? (
        <div className="w-full space-y-1" data-activity-asset-changes>
          {view.changes.map((change, index) => (
            <div
              key={change.assetId}
              className={cn(
                'max-w-full font-sans tabular-nums',
                index === 0 ? 'text-3xl font-bold' : 'text-sm',
                change.direction === 'incoming' && 'text-primary'
              )}
            >
              <AmountDisplay
                value={change.value}
                prefix={change.direction === 'incoming' ? '+' : '−'}
                symbol={change.symbol}
              />
            </div>
          ))}
        </div>
      ) : view.amount ? (
        <div className="max-w-full break-all font-sans text-3xl font-bold tabular-nums">
          <AmountDisplay
            value={view.amount.value}
            prefix={view.amount.prefix}
            symbol={view.amount.symbol}
          />
        </div>
      ) : view.showChanges || view.interaction || view.item.snapshot?.nearAction ? null : (
        <p className="max-w-full break-all font-sans text-3xl font-bold">—</p>
      )}
    </div>
  )
}

export function ActivityTransactionRoute({ view }: { readonly view: ActivityTransactionView }) {
  const { t } = useTranslation()
  const swap = view.swap
  if (!swap)
    return (
      <DetailRow label={t('send.network')}>
        <ActivityNetworkLabel alias={view.primaryChainIconAlias} name={view.primaryNetworkName} />
      </DetailRow>
    )
  const showSingleNetwork =
    swap.sourceNetwork === swap.destinationNetwork &&
    (!view.isCrossChain || isOwnedAccountTransfer(swap))
  return showSingleNetwork ? (
    <DetailRow label={t('send.network')}>
      <ActivityNetworkLabel alias={swap.sourceChainIconAlias} name={swap.sourceNetwork} />
    </DetailRow>
  ) : (
    <ActivitySwapRoute
      source={{ name: swap.sourceNetwork, alias: swap.sourceChainIconAlias }}
      destination={{ name: swap.destinationNetwork, alias: swap.destinationChainIconAlias }}
    />
  )
}

function ActivitySwapRoute({
  source,
  destination
}: {
  readonly source?: { readonly name: string; readonly alias?: string }
  readonly destination?: { readonly name: string; readonly alias?: string }
}) {
  const { t } = useTranslation()
  return (
    <DetailRow label={t('activity.route')}>
      {source && destination ? (
        <span className="flex min-w-0 max-w-[calc(100vw-110px)] items-center justify-end gap-1 whitespace-nowrap text-right text-xs">
          <ActivityNetworkLabel {...source} />
          <Icon icon="lucide:arrow-right" width={13} height={13} className="shrink-0 text-muted" />
          <ActivityNetworkLabel {...destination} />
        </span>
      ) : (
        <ActivityDetailPlaceholder />
      )}
    </DetailRow>
  )
}

function ActivityTransactionAccountRoute({ view }: { readonly view: ActivityTransactionView }) {
  const { t } = useTranslation()
  const labels = useZcashFundingLabels()
  const { swap } = view
  if (
    !swap?.sourceAccountMode ||
    !swap.destinationAccountMode ||
    swap.sourceAccountMode === swap.destinationAccountMode
  )
    return null
  return (
    <DetailRow label={t('activity.direction')}>
      {swap.destinationFundingSource ? (
        <span className="text-sm">{getActivityAccountRouteLabel(swap, labels)}</span>
      ) : (
        <span className="flex items-center gap-1.5">
          {swap.sourceFundingSource === 'shielded' ? (
            <span className="text-sm">Zcash Shield</span>
          ) : swap.sourceFundingSource ? (
            <ZcashFundingBadge source={swap.sourceFundingSource} />
          ) : swap.sourceAccountMode === 'External' ? (
            <span className="text-sm">{t('activity.external')}</span>
          ) : (
            <AccountDomainBadge
              domain={
                swap.sourceAccountMode === 'Confidential'
                  ? 'private'
                  : swap.sourceAccountMode === 'Shield'
                    ? 'shield'
                    : 'public'
              }
            />
          )}
          <Icon icon="lucide:arrow-right" width={13} height={13} className="text-muted" />
          {swap.sourceFundingSource ? (
            <span className="text-sm">NEAR Confidential</span>
          ) : (
            <AccountDomainBadge
              domain={
                swap.destinationAccountMode === 'Confidential'
                  ? 'private'
                  : swap.destinationAccountMode === 'Shield'
                    ? 'shield'
                    : 'public'
              }
            />
          )}
        </span>
      )}
    </DetailRow>
  )
}

export function ActivityTransactionStatus({ view }: { readonly view: ActivityTransactionView }) {
  return (
    <>
      <ActivityStatusRow label={view.statusLabel} tone={view.statusTone} />
      <ActivityTransactionCancellation view={view} />
    </>
  )
}

function ActivityTransactionCancellation({ view }: { readonly view: ActivityTransactionView }) {
  const { t } = useTranslation()
  const cancellation = getActivityCancellationPresentation(view.item)
  return (
    cancellation && (
      <DetailRow label={t('send.cancellation')}>
        <span
          className={cn(
            'pl-2 text-right text-sm',
            getTransactionStatusToneClassName(cancellation.tone)
          )}
        >
          {cancellation.label}
        </span>
      </DetailRow>
    )
  )
}

function ActivityStatusRow({
  label,
  tone
}: {
  readonly label: string
  readonly tone: ActivityTransactionView['statusTone']
}) {
  const { t } = useTranslation()
  return (
    <DetailRow label={t('send.status')}>
      <span
        data-activity-status-value
        className={cn('text-sm', getTransactionStatusToneClassName(tone))}
      >
        {label}
      </span>
    </DetailRow>
  )
}

function AddressValue({
  address,
  url,
  copyKey,
  onCopy,
  copied
}: {
  readonly address: string
  readonly url: string
  readonly copyKey: string
  readonly onCopy: () => void
  readonly copied: boolean
}) {
  return (
    <span className="flex min-w-0 max-w-[220px] items-center gap-1.5">
      {url ? (
        <a
          href={url}
          target="_blank"
          rel="noopener noreferrer"
          title={address}
          className="min-w-0 truncate font-mono text-sm text-primary hover:underline"
        >
          {formatSortAddress(address)}
        </a>
      ) : (
        <span className="min-w-0 truncate font-mono text-sm" title={address}>
          {formatSortAddress(address)}
        </span>
      )}
      <button
        type="button"
        aria-label={`Copy ${copyKey} address`}
        title={`Copy ${copyKey} address`}
        className="shrink-0 text-muted hover:text-foreground"
        onClick={onCopy}
      >
        <CopyFeedbackIcon copied={copied} width={14} height={14} />
      </button>
    </span>
  )
}

export function ActivityTransactionParties({
  view,
  fallback
}: {
  readonly view: ActivityTransactionView | null
  readonly fallback?: ActivityTransactionFallback
}) {
  const { copyToClipboard, showToast, copyFailed, isCopied } = useCopyToClipboard()
  const [privateCopyAddress, setPrivateCopyAddress] = useState<string | null>(null)
  const { t } = useTranslation()
  const sender = view?.senderAddress ?? fallback?.senderAddress
  const recipient = view?.recipient ?? fallback?.recipient
  const toLabel = view?.toLabel ?? fallback?.toLabel
  const zcashReceive =
    view?.item.kind === 'receive' &&
    (view.item.snapshot?.recipient?.chainId ?? view.primaryChainId) ===
      getZcashChainId(view.network)
  const receiveDomain =
    zcashReceive && view.item.assetDomains?.length === 1 ? view.item.assetDomains[0] : undefined
  return (
    <>
      {view?.fromLabel ? (
        <DetailRow label={t('send.from')}>
          <span className="text-sm">{view.fromLabel}</span>
        </DetailRow>
      ) : sender && (view?.item.kind !== 'shield' || view.item.snapshot?.shield) ? (
        <DetailRow label={t('send.from')}>
          <AddressValue
            address={sender}
            url={
              view?.senderChainId
                ? formatExplorerUrl(view.senderChainId, sender, 'account', view.network)
                : ''
            }
            copyKey="sender"
            onCopy={() => void copyToClipboard(sender, 'sender')}
            copied={isCopied('sender')}
          />
        </DetailRow>
      ) : fallback ? (
        <DetailRow label={t('send.from')}>
          <ActivityDetailPlaceholder />
        </DetailRow>
      ) : null}
      {toLabel ? (
        <DetailRow label={t('send.to')}>
          <span className="text-sm">{toLabel}</span>
        </DetailRow>
      ) : recipient && (view?.item.kind !== 'shield' || view.swap) ? (
        <DetailRow label={fallback ? t('send.to') : (view?.recipientLabel ?? t('send.to'))}>
          <span className="inline-flex min-w-0 max-w-[220px] items-center gap-2">
            {view?.approvalTokenSymbol && (
              <span className="shrink-0 text-sm">{view.approvalTokenSymbol}</span>
            )}
            {zcashReceive && <ZcashFundingBadge address={recipient} />}
            <AddressValue
              address={recipient}
              url=""
              copyKey="recipient"
              onCopy={() =>
                view?.swap?.destinationAccountMode === 'Confidential' || fallback?.privateRecipient
                  ? setPrivateCopyAddress(recipient)
                  : void copyToClipboard(recipient, 'recipient')
              }
              copied={isCopied('recipient')}
            />
          </span>
        </DetailRow>
      ) : receiveDomain === 'public' || receiveDomain === 'shield' ? (
        <DetailRow label={t('send.to')}>
          <AccountDomainBadge domain={receiveDomain} />
        </DetailRow>
      ) : fallback ? (
        <DetailRow label={t('send.to')}>
          <ActivityDetailPlaceholder />
        </DetailRow>
      ) : null}
      <CopyToast show={showToast} error={copyFailed} message={t('portfolio.addressCopied')} />
      <PrivateAddressWarningDialog
        address={privateCopyAddress}
        onClose={() => setPrivateCopyAddress(null)}
        onConfirm={() => {
          if (!privateCopyAddress) return
          void copyToClipboard(privateCopyAddress, 'recipient', { toastOnSuccess: true }).then(
            copied => {
              if (copied) setPrivateCopyAddress(null)
            }
          )
        }}
      />
    </>
  )
}

export function ActivityTransactionFee({ view }: { readonly view: ActivityTransactionView }) {
  return view.fee ? (
    <DetailRow label={view.fee.label}>
      <AmountDisplay
        value={view.fee.value}
        symbol={view.fee.symbol}
        profile="fee"
        className="text-sm"
      />
    </DetailRow>
  ) : null
}

function ActivityTransactionReferences({
  view,
  showInlineHashes
}: {
  readonly view: ActivityTransactionView
  readonly showInlineHashes: boolean
}) {
  const { copyToClipboard, showToast, copyFailed, isCopied } = useCopyToClipboard()
  const confidentialReference = view.confidentialReference
  const { t } = useTranslation()
  if (!showInlineHashes && !confidentialReference) return null
  return (
    <>
      {showInlineHashes &&
        view.references.map(reference => (
          <DetailRow key={reference.id} label={reference.label}>
            <TransactionReferenceValue
              hash={reference.hash}
              url={
                reference.chainId
                  ? formatExplorerUrl(
                      reference.chainId,
                      reference.hash,
                      'transaction',
                      view.network
                    )
                  : ''
              }
            />
          </DetailRow>
        ))}
      {showInlineHashes &&
        view.replacementReferences.map(reference => (
          <DetailRow key={`${reference.id}:replacement`} label={t('activity.replacementHash')}>
            <TransactionReferenceValue
              hash={reference.hash}
              url={
                reference.chainId
                  ? formatExplorerUrl(
                      reference.chainId,
                      reference.hash,
                      'transaction',
                      view.network
                    )
                  : ''
              }
            />
          </DetailRow>
        ))}
      {confidentialReference && (
        <DetailRow label={confidentialReference.label}>
          <span className="flex min-w-0 max-w-[220px] items-center gap-1.5">
            <span
              className="min-w-0 truncate font-mono text-sm"
              title={confidentialReference.value}
            >
              {confidentialReference.value}
            </span>
            <button
              type="button"
              aria-label={`Copy ${confidentialReference.label}`}
              title={`Copy ${confidentialReference.label}`}
              className="shrink-0 text-muted hover:text-foreground"
              onClick={() =>
                void copyToClipboard(confidentialReference.value, 'confidential-reference', {
                  toastOnSuccess: true
                })
              }
            >
              <CopyFeedbackIcon
                copied={isCopied('confidential-reference')}
                width={14}
                height={14}
              />
            </button>
          </span>
        </DetailRow>
      )}
      <CopyToast show={showToast} error={copyFailed} message={t('activity.referenceCopied')} />
    </>
  )
}

type PrecedingProgress = { readonly step: TransactionProgressStep; readonly reference?: ReactNode }

export function ActivityTransactionProgress({
  view,
  precedingProgress,
  fallbackReferences,
  showProgress = view.isCrossChain || Boolean(precedingProgress)
}: {
  readonly view: ActivityTransactionView
  readonly precedingProgress?: PrecedingProgress
  readonly fallbackReferences?: readonly { role: string; hash: string; url: string }[]
  readonly showProgress?: boolean
}) {
  const { copyToClipboard, showToast, copyFailed, isCopied } = useCopyToClipboard()
  const { t } = useTranslation()
  if (!showProgress) return null
  const referenceByStepId = new Map<string, ReactNode>()
  if (precedingProgress?.reference) {
    referenceByStepId.set(precedingProgress.step.id, precedingProgress.reference)
  }
  const displayedSegments = view.item.segments.filter(segment =>
    view.progressSteps.some(step => step.id === segment.id)
  )
  for (const segment of displayedSegments) {
    const depositAddress =
      segment.role === 'origin' && isExternalShieldDepositActivity(view.item)
        ? segment.evidence?.externalReference
        : undefined
    const hash = segment.evidence?.transactionHash
    const reference =
      segment.target.kind === 'onchain' &&
      hash &&
      isActivityTransactionHash(hash, segment.target.chainId)
        ? { hash, chainId: segment.target.chainId }
        : view.references.find(candidate => candidate.id === segment.id)
    const replacement = view.replacementReferences.find(candidate => candidate.id === segment.id)
    const fallback = hash
      ? undefined
      : fallbackReferences?.filter(
          entry =>
            entry.role === segment.role &&
            reference?.hash !== entry.hash &&
            replacement?.hash !== entry.hash &&
            !displayedSegments.some(
              candidate => candidate.evidence?.transactionHash === entry.hash
            ) &&
            displayedSegments.find(candidate => candidate.role === entry.role)?.id === segment.id
        )
    if (!reference && !replacement && !depositAddress && !fallback?.length) continue
    referenceByStepId.set(
      segment.id,
      <div className="space-y-1">
        {depositAddress && (
          <div className="flex flex-wrap items-baseline gap-x-2">
            <span className="text-muted">{t('activity.depositAddress')}</span>
            <AddressValue
              address={depositAddress}
              url={
                segment.target.kind === 'onchain'
                  ? formatExplorerUrl(
                      segment.target.chainId,
                      depositAddress,
                      'account',
                      view.network
                    )
                  : ''
              }
              copyKey="deposit"
              copied={isCopied('deposit')}
              onCopy={() => void copyToClipboard(depositAddress, 'deposit')}
            />
          </div>
        )}
        {reference && (
          <TransactionReferenceValue
            hash={reference.hash}
            url={
              reference.chainId
                ? formatExplorerUrl(reference.chainId, reference.hash, 'transaction', view.network)
                : ''
            }
            compact
          />
        )}
        {fallback?.map(({ hash, url }) => (
          <TransactionReferenceValue key={hash} hash={hash} url={url} compact />
        ))}
        {replacement && (
          <div className="flex flex-wrap items-baseline gap-x-2">
            <span className="text-muted">{t('activity.replacement')}</span>
            <TransactionReferenceValue
              hash={replacement.hash}
              url={
                replacement.chainId
                  ? formatExplorerUrl(
                      replacement.chainId,
                      replacement.hash,
                      'transaction',
                      view.network
                    )
                  : ''
              }
              compact
            />
          </div>
        )}
      </div>
    )
  }
  return (
    <>
      <TransactionProgressSteps
        steps={
          precedingProgress ? [precedingProgress.step, ...view.progressSteps] : view.progressSteps
        }
        referenceByStepId={referenceByStepId}
        className="mt-5"
      />
      <CopyToast show={showToast} error={copyFailed} message={t('portfolio.addressCopied')} />
    </>
  )
}

function ActivityTransactionAmountDetails({ view }: { readonly view: ActivityTransactionView }) {
  const { t } = useTranslation()
  const { swap } = view
  const destination = swap?.hideDestinationCredit ? null : swap?.destination
  const receiveLabel = view.isShieldSend
    ? t('activity.recipientReceives')
    : swap?.destinationIsSettled
      ? t('activity.received')
      : t('activity.expected')
  if (swap && (swap.isExternalDeposit || view.actionSide === 'destination')) {
    const credit = view.isRefunded ? swap.source : (swap.destination ?? swap.source)
    return credit ? (
      <DetailRow label={view.isRefunded ? t('activity.refund') : receiveLabel}>
        <AmountDisplay
          value={credit.exact}
          symbol={credit.symbol}
          prefix={view.isRefunded ? '' : '+'}
          className="text-sm"
        />
      </DetailRow>
    ) : null
  }
  if (!swap && !view.amount && view.showChanges && view.changes.length > 0) {
    const singleChange = view.changes.length === 1
    return view.changes.map(change => (
      <DetailRow
        key={`${change.direction}:${change.assetId}`}
        label={t(
          singleChange
            ? 'send.amount'
            : change.direction === 'incoming'
              ? 'activity.received'
              : 'activity.sent'
        )}
      >
        <AmountDisplay
          value={change.value}
          symbol={change.symbol}
          prefix={change.direction === 'incoming' ? '+' : '−'}
          className="text-sm"
        />
      </DetailRow>
    ))
  }
  const amount = swap?.source
    ? { value: swap.source.exact, symbol: swap.source.symbol, prefix: '−' }
    : view.amount
  return (
    <>
      {amount && (
        <DetailRow label={t('send.amount')}>
          <AmountDisplay {...amount} className="text-sm" />
        </DetailRow>
      )}
      {destination && !view.isRefunded && (
        <DetailRow label={receiveLabel}>
          <AmountDisplay
            value={destination.exact}
            symbol={destination.symbol}
            className="text-sm"
          />
        </DetailRow>
      )}
    </>
  )
}

function ActivityDetailPlaceholder() {
  return <span className="text-sm text-muted">—</span>
}

export function ActivitySwapResultDetails({
  view,
  parties,
  fallback,
  sourceRoute,
  destinationRoute,
  status,
  settled,
  refunded,
  progress
}: {
  readonly view: ActivityTransactionView | null
  readonly parties?: ActivityTransactionView | null
  readonly fallback: ActivityTransactionFallback
  readonly sourceRoute?: React.ComponentProps<typeof ActivitySwapRoute>['source']
  readonly destinationRoute?: React.ComponentProps<typeof ActivitySwapRoute>['destination']
  readonly status: React.ComponentProps<typeof ActivityStatusRow>
  readonly settled: boolean
  readonly refunded: boolean
  readonly progress: ReactNode
}) {
  const { t } = useTranslation()
  const swap = view?.swap
  const amount = swap?.source
    ? { value: swap.source.exact, symbol: swap.source.symbol, prefix: '−' }
    : (view?.amount ?? (fallback.source && { ...fallback.source, prefix: '−' }))
  const expected = swap?.destination
    ? { value: swap.destination.exact, symbol: swap.destination.symbol }
    : fallback.destination
  const fee = view?.fee ?? fallback.fee
  return (
    <>
      <div className="mb-6 space-y-4 [&>div]:h-5">
        <DetailRow label={t(refunded ? 'activity.refund' : 'send.amount')}>
          {amount?.value ? (
            <AmountDisplay
              {...amount}
              prefix={refunded ? undefined : amount.prefix}
              className="text-sm"
            />
          ) : (
            <ActivityDetailPlaceholder />
          )}
        </DetailRow>
        <DetailRow
          label={t(
            (swap?.destinationIsSettled ?? settled) && !refunded
              ? 'activity.received'
              : 'activity.expected'
          )}
        >
          {expected?.value && !refunded && !swap?.hideDestinationCredit ? (
            <AmountDisplay {...expected} className="text-sm" />
          ) : (
            <ActivityDetailPlaceholder />
          )}
        </DetailRow>
        <ActivitySwapRoute
          source={
            swap ? { name: swap.sourceNetwork, alias: swap.sourceChainIconAlias } : sourceRoute
          }
          destination={
            swap
              ? { name: swap.destinationNetwork, alias: swap.destinationChainIconAlias }
              : destinationRoute
          }
        />
        <ActivityStatusRow
          {...(view ? { label: view.statusLabel, tone: view.statusTone } : status)}
        />
        <ActivityTransactionParties view={parties ?? null} fallback={fallback} />
        <DetailRow label={fee?.label ?? t('send.networkFee')}>
          {fee ? (
            <AmountDisplay
              value={fee.value}
              symbol={fee.symbol}
              profile="fee"
              className="text-sm"
            />
          ) : (
            <ActivityDetailPlaceholder />
          )}
        </DetailRow>
      </div>
      {progress}
      {view && (
        <>
          <ActivityTransactionCancellation view={view} />
          <ActivityTransactionReferences view={view} showInlineHashes={false} />
          <TransactionNotice className="mt-4" message={view.shieldFundsNotice} tone="warning" />
        </>
      )}
    </>
  )
}

export function ActivityTransactionBody({
  view,
  precedingProgress,
  showDate = false,
  showAccountRoute = false,
  showAmountsAsDetails = false
}: {
  readonly view: ActivityTransactionView
  readonly precedingProgress?: PrecedingProgress
  readonly showDate?: boolean
  readonly showAccountRoute?: boolean
  readonly showAmountsAsDetails?: boolean
}) {
  const { t } = useTranslation()
  return (
    <>
      {!showAmountsAsDetails && <ActivityTransactionHero view={view} />}
      <div className="mb-6 space-y-4">
        {showAmountsAsDetails && <ActivityTransactionAmountDetails view={view} />}
        <ActivityTransactionRoute view={view} />
        {showDate && (
          <DetailRow label={t('send.date')}>
            <span className="max-w-[220px] text-right text-sm">
              {new Date(view.item.createdAt).toLocaleString()}
            </span>
          </DetailRow>
        )}
        {!view.isShieldMove && <ActivityTransactionStatus view={view} />}
        <ActivityTransactionParties view={view} />
        {view.item.snapshot?.nearAction?.publicKey ? (
          <DetailRow label="Public key">
            <span
              className="max-w-[220px] whitespace-nowrap text-right font-mono text-sm"
              title={view.item.snapshot.nearAction.publicKey}
            >
              {displayNearActivityPublicKey(view.item.snapshot.nearAction.publicKey)}
            </span>
          </DetailRow>
        ) : null}
        <ActivityTransactionFee view={view} />
        {view.isShieldMove && <ActivityTransactionStatus view={view} />}
        <ActivityTransactionReferences
          view={view}
          showInlineHashes={!view.isCrossChain && !precedingProgress}
        />
        {(showAccountRoute || view.item.snapshot?.shield?.operation === 'cluster') && (
          <ActivityTransactionAccountRoute view={view} />
        )}
        {view.clusterPlan && <ActivityClusterTransfers plan={view.clusterPlan} />}
      </div>
      <ActivityTransactionProgress view={view} precedingProgress={precedingProgress} />
      <TransactionNotice className="mt-4" message={view.shieldFundsNotice} tone="warning" />
    </>
  )
}

function ActivityClusterTransfers({ plan }: { readonly plan: ConfidentialFundingPlan }) {
  const { t, locale } = useTranslation()
  return (
    <>
      <DetailRow label={t('activity.method')}>
        <span className="text-sm">Cluster</span>
      </DetailRow>
      <DetailRow label={t('transaction.transfers')}>
        <span className="text-sm">{plan.withdraws.length}</span>
      </DetailRow>
      <div className="space-y-2 border-t border-border/60 pt-3">
        {plan.withdraws.map(row => (
          <div key={row.sequence} className="flex items-start justify-between gap-3 text-sm">
            <span className="text-muted">
              {t('transaction.transferSequence', { number: row.sequence + 1 })}
            </span>
            <div className="min-w-0 text-right">
              <div>{getClusterChildStatusLabel(row, plan)}</div>
              {row.scheduledAt && Number.isSafeInteger(row.scheduledAt) && (
                <div className="text-xs text-muted">
                  {t('transaction.earliestBroadcast', {
                    time: new Date(row.scheduledAt).toLocaleString(locale)
                  })}
                </div>
              )}
            </div>
          </div>
        ))}
      </div>
    </>
  )
}
