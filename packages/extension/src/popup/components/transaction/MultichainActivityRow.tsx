import { Icon } from '@iconify/react'
import { useState } from 'react'
import { getActivityAssetEffects, type ActivityItem } from '@/core/activity'
import { cn } from '@/lib/utils'
import { formatSortAddress } from '@/lib/format'
import { getTransactionStatusToneClassName } from '@/lib/transaction-status-presentation'
import { useTranslation } from '@/i18n'
import { TokenIcon } from '../tokens/TokenIcon'
import { ChainIcon } from '../common/ChainIcon'
import { useZcashFundingLabels } from '../zcash/ZcashFundingBadge'
import {
  activityFundingLabel,
  getActivityRowTextPresentation,
  getActivitySendSubtitle,
  getActivityAccountRouteLabel,
  getActivityRouteTitle,
  activityActionLabel,
  getActivityStatusPresentation,
  getActivitySwapPresentation,
  isGasStationDepositActivity,
  getActivityDisplayChanges,
  getConfirmedFailedActivityAmount,
  isOwnedAccountTransfer,
  resolveActivityDisplayAmount,
  resolveActivityEvmAssetChainIconAlias,
  type ActivityDisplayAmount,
  type ActivitySwapPresentation
} from '@/services/activity/multichain-activity-presentation'
import {
  getActivityInteractionPresentation,
  type ActivityInteractionPresentation
} from '@/services/activity/activity-interaction-adapters'
import { getActivityApprovalPresentation } from '@/services/hardware/activity-approval-presentation'
import { ActivityInteractionIcon } from './ActivityInteractionIcon'
import type {
  ActivityAssetMetadata,
  ActivityChainMetadata
} from '@/services/activity/activity-presentation-catalog'
import { ExecutionAccountBadge } from '../account/ExecutionAccountSelector'
import { ActivityRouteTokenIcons } from './ActivityRouteTokenIcons'
import { getActivityAddressAlias } from '@/services/activity/activity-address-alias'
import {
  getActivityAddressMode,
  type ActivityExecutionAddressModes
} from '@/services/activity/activity-balance-route'
import { SMALL_TRANSFER_WARNING } from '@/services/activity/activity-small-transfer-warning'
import { Tooltip } from '../ui/tooltip'
import type { TransactionAssetAmount } from '@/core/transactions/domain'
import {
  getActivityAction,
  type ActivityPerspective
} from '@/services/activity/activity-action-label'

const activityRowClassName =
  'home-list-row wallet-interactive grid min-h-[72px] w-full min-w-0 grid-cols-[36px_minmax(0,1fr)_minmax(0,45%)] items-center gap-3 px-4 py-3 text-left enabled:hover:bg-foreground/6 enabled:active:bg-foreground/10 focus-visible:bg-foreground/6 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary disabled:pointer-events-none'

interface MultichainActivityRowProps {
  readonly item: ActivityItem
  readonly perspective?: ActivityPerspective
  readonly assetMetadata: ReadonlyMap<string, ActivityAssetMetadata>
  readonly chainMetadata: ReadonlyMap<string, ActivityChainMetadata>
  readonly networkName: string
  readonly chainIconAlias?: string
  readonly chainId?: string
  readonly executionAddressModes?: ActivityExecutionAddressModes
  readonly onClick?: (item: ActivityItem) => void
  readonly smallTransferWarning?: boolean
  readonly settledDestination?: TransactionAssetAmount
}

function activityPartyMode(
  modes: ActivityExecutionAddressModes | undefined,
  party: { readonly chainId: string; readonly address: string } | undefined
): 'Public' | 'Confidential' | 'Shield' | undefined {
  if (!modes || !party) return undefined
  return (
    getActivityAddressMode(modes, party.chainId, party.address) ??
    modes.get(party.address.toLowerCase())
  )
}

function SmallTransferWarningIcon() {
  const [open, setOpen] = useState(false)
  return (
    <Tooltip content={SMALL_TRANSFER_WARNING} open={open} onOpenChange={setOpen}>
      <button
        type="button"
        aria-label={SMALL_TRANSFER_WARNING}
        className="wallet-interactive absolute right-4 top-4 z-10 inline-flex size-4 items-center justify-center text-warning focus-visible:outline-2 focus-visible:outline-primary"
        onClick={event => {
          event.stopPropagation()
          setOpen(value => !value)
        }}
      >
        <Icon icon="lucide:triangle-alert" width={14} height={14} aria-hidden="true" />
      </button>
    </Tooltip>
  )
}

function ChainBadge({ alias }: { readonly alias?: string }) {
  if (!alias) return null
  return (
    <ChainIcon
      chain={alias}
      width={16}
      height={16}
      className="absolute -bottom-0.5 -right-0.5 size-4 rounded-[5px] bg-background ring-2 ring-background"
      showTooltip={false}
      alt=""
      aria-hidden="true"
      data-activity-chain-badge
    />
  )
}

function ActivityAvatar({
  primary,
  chainIconAlias,
  interaction
}: {
  readonly primary?: ActivityDisplayAmount
  readonly chainIconAlias?: string
  readonly interaction: ActivityInteractionPresentation | null
}) {
  if (interaction) {
    return <ActivityInteractionIcon presentation={interaction} chainIconAlias={chainIconAlias} />
  }

  if (primary) {
    return (
      <div className="relative size-9 shrink-0" data-activity-avatar="token">
        <TokenIcon
          assetId={primary.assetId}
          symbol={primary.symbol}
          icon={primary.iconUrl}
          size={36}
        />
        <ChainBadge alias={chainIconAlias} />
      </div>
    )
  }

  return (
    <div className="relative size-9 shrink-0" data-activity-avatar="generic">
      <div className="flex size-9 items-center justify-center rounded-full bg-foreground/8 text-foreground">
        <Icon icon="lucide:wallet-cards" width={18} height={18} />
      </div>
      <ChainBadge alias={chainIconAlias} />
    </div>
  )
}

function RouteActivityRow({
  item,
  presentation,
  perspective,
  assetMetadata,
  onClick,
  smallTransferWarning
}: {
  readonly item: ActivityItem
  readonly presentation: ActivitySwapPresentation
  readonly perspective?: ActivityPerspective
  readonly assetMetadata: ReadonlyMap<string, ActivityAssetMetadata>
  readonly onClick?: (item: ActivityItem) => void
  readonly smallTransferWarning?: boolean
}) {
  const { t } = useTranslation()
  const labels = useZcashFundingLabels()
  const status = getActivityStatusPresentation(item, t)
  const action = getActivityRouteTitle(item, presentation, perspective)
  const focus = getActivityAction(item, perspective, presentation).side
  const isGasDeposit = isGasStationDepositActivity(item)
  const isSwap = action === 'Swap'
  const sourceSymbol = presentation.source?.symbol
  const destinationSymbol = presentation.destination?.symbol
  const title =
    isSwap &&
    sourceSymbol &&
    destinationSymbol &&
    sourceSymbol.toUpperCase() !== destinationSymbol.toUpperCase()
      ? `${t('portfolio.swap')} ${sourceSymbol} → ${destinationSymbol}`
      : activityActionLabel(action, t)
  const networkRoute =
    presentation.sourceNetwork === presentation.destinationNetwork
      ? presentation.sourceNetwork
      : `${presentation.sourceNetwork} → ${presentation.destinationNetwork}`
  const swapRoute =
    presentation.isExternalDeposit ||
    presentation.sourceFundingSource ||
    presentation.destinationFundingSource ||
    isOwnedAccountTransfer(presentation)
      ? getActivityAccountRouteLabel(presentation, labels)
      : networkRoute
  const destinationMode = presentation.destinationFundingSource
    ? activityFundingLabel(presentation.destinationFundingSource, labels)
    : presentation.destinationAccountMode
  const subtitle = isGasDeposit
    ? presentation.sourceNetwork
    : isSwap
      ? swapRoute
      : ((action === 'Send'
          ? getActivitySendSubtitle(item, presentation, undefined, perspective, t)
          : undefined) ??
        destinationMode ??
        presentation.destinationNetwork)
  const showStatus = item.status !== 'final'
  const failed = item.status === 'failed'
  const showCredit = presentation.isExternalDeposit || focus === 'destination'
  const reviewedAmount = showCredit ? presentation.destination : presentation.source
  const chainIconAlias = presentation.isExternalDeposit
    ? presentation.sourceChainIconAlias
    : (resolveActivityEvmAssetChainIconAlias(reviewedAmount?.assetId) ??
      (showCredit ? presentation.destinationChainIconAlias : presentation.sourceChainIconAlias))
  const amount = failed
    ? getConfirmedFailedActivityAmount(
        item,
        assetMetadata,
        showCredit ? 'incoming' : 'outgoing',
        showCredit ? item.snapshot?.counterAmount?.assetId : item.snapshot?.primaryAmount?.assetId
      )
    : reviewedAmount
  const estimate = !failed && showCredit && !presentation.destinationIsSettled
  const amountLabel = amount
    ? `${showCredit ? '+' : '−'}${amount.formatted} ${amount.symbol}`
    : undefined
  const swapCredit =
    isSwap && focus === 'none' && !showCredit && !showStatus && !presentation.hideDestinationCredit
      ? presentation.destination
      : undefined
  const swapCreditLabel = swapCredit ? `+${swapCredit.formatted} ${swapCredit.symbol}` : undefined
  const amountDescription = amount && estimate ? `Expected ${amountLabel}` : amountLabel
  const creditDescription =
    swapCreditLabel && !presentation.destinationIsSettled
      ? `Expected ${swapCreditLabel}`
      : swapCreditLabel

  return (
    <div className="relative">
      <button
        type="button"
        data-activity-id={item.id}
        data-activity-status={item.status}
        data-activity-account-mode={item.accountMode}
        data-activity-kind={item.kind}
        aria-label={[
          t('activity.details', { title }),
          subtitle,
          amountDescription,
          showStatus ? status.label : creditDescription
        ]
          .filter(Boolean)
          .join(', ')}
        onClick={() => onClick?.(item)}
        className={cn(activityRowClassName, smallTransferWarning && 'pr-9')}
        disabled={!onClick}
      >
        {isSwap && !isGasDeposit ? (
          <ActivityRouteTokenIcons item={item} route={presentation} />
        ) : (
          <ActivityAvatar
            primary={reviewedAmount}
            chainIconAlias={chainIconAlias}
            interaction={null}
          />
        )}
        <div className="min-w-0">
          <div className="flex min-w-0 items-center gap-1.5">
            <p className="min-w-0 truncate text-sm font-medium" title={title}>
              {title}
            </p>
            {isSwap && item.accountMode === 'private' && (
              <ExecutionAccountBadge mode="private" iconOnly />
            )}
          </div>
          <p className="truncate text-xs text-muted" title={subtitle}>
            {subtitle}
          </p>
        </div>
        <div className="w-full min-w-0 justify-self-end text-right">
          {amountLabel && (
            <p
              className={cn(
                'truncate whitespace-nowrap font-sans text-sm font-medium tabular-nums',
                showCredit && !estimate && 'text-primary'
              )}
              title={amountDescription}
            >
              {estimate ? `≈ ${amountLabel}` : amountLabel}
            </p>
          )}
          {showStatus ? (
            <p
              className={cn(
                'truncate text-xs font-medium',
                amountLabel && 'mt-1',
                getTransactionStatusToneClassName(status.tone)
              )}
              title={status.label}
            >
              {status.label}
            </p>
          ) : swapCreditLabel ? (
            <p
              className="truncate whitespace-nowrap text-xs text-muted tabular-nums"
              title={creditDescription}
            >
              {presentation.destinationIsSettled ? swapCreditLabel : `≈ ${swapCreditLabel}`}
            </p>
          ) : null}
        </div>
      </button>
      {smallTransferWarning && <SmallTransferWarningIcon />}
    </div>
  )
}

export function MultichainActivityRow({
  item,
  perspective,
  assetMetadata,
  chainMetadata,
  networkName,
  chainIconAlias,
  chainId,
  executionAddressModes,
  onClick,
  smallTransferWarning,
  settledDestination
}: MultichainActivityRowProps) {
  const { t } = useTranslation()
  const labels = useZcashFundingLabels()
  const changes = getActivityDisplayChanges(item, assetMetadata)
  const observed =
    getActivityAssetEffects(item) !== undefined &&
    !(item.kind === 'transfer' && item.snapshot?.direction === 'self')
  const accountRoute = {
    sourceAccountMode: activityPartyMode(executionAddressModes, item.snapshot?.sender),
    destinationAccountMode: activityPartyMode(executionAddressModes, item.snapshot?.recipient)
  }
  const actionSide = getActivityAction(item, perspective, accountRoute).side
  const preferredDirection =
    actionSide === 'destination' ? 'incoming' : actionSide === 'source' ? 'outgoing' : undefined
  const isIncoming = item.kind === 'receive' || item.snapshot?.direction === 'incoming'
  const displayIncoming = actionSide === 'destination' || (actionSide === 'none' && isIncoming)
  const summaryChange =
    changes.find(change => !change.isRaw && change.direction === preferredDirection) ??
    changes.find(change => !change.isRaw)
  const reviewedAmount =
    (observed ? summaryChange : undefined) ??
    resolveActivityDisplayAmount(item.snapshot?.primaryAmount, assetMetadata)
  const primary =
    item.status === 'failed'
      ? getConfirmedFailedActivityAmount(
          item,
          assetMetadata,
          displayIncoming ? 'incoming' : 'outgoing',
          item.snapshot?.primaryAmount?.assetId
        )
      : reviewedAmount
  const counter = resolveActivityDisplayAmount(item.snapshot?.counterAmount, assetMetadata)
  const swap = getActivitySwapPresentation(
    item,
    assetMetadata,
    chainMetadata,
    executionAddressModes,
    settledDestination
  )
  if (swap)
    return (
      <RouteActivityRow
        item={item}
        perspective={perspective}
        presentation={swap}
        assetMetadata={assetMetadata}
        onClick={onClick}
        smallTransferWarning={smallTransferWarning}
      />
    )
  const status = getActivityStatusPresentation(item, t)
  const interaction = getActivityInteractionPresentation(item, chainId)
  const resolvedNetworkName =
    interaction && networkName === 'Wallet' ? interaction.fallbackNetworkName : networkName
  const text = getActivityRowTextPresentation(
    item,
    (primary ?? reviewedAmount)?.symbol,
    counter?.symbol,
    resolvedNetworkName,
    chainId,
    perspective,
    item.kind === 'transfer'
      ? {
          ...accountRoute,
          sourceNetwork: resolvedNetworkName,
          destinationNetwork: resolvedNetworkName
        }
      : undefined,
    chainMetadata,
    labels,
    t
  )
  const showStatus = item.status !== 'final'
  const isCancelled = item.status === 'failed' && item.failureCode === 'user-rejected'
  const accessibleTitle =
    item.kind === 'contract-call' && interaction?.family === 'evm'
      ? t('activity.contractCall')
      : text.title
  const showChanges = observed && summaryChange !== undefined
  const hideEmptyNearAmount =
    item.snapshot?.nearAction !== undefined ||
    (interaction?.family === 'near' && item.snapshot?.primaryAmount === undefined)
  const approval = getActivityApprovalPresentation(item, assetMetadata)
  const approvalSpender = approval?.spender
  const subtitleAddress = approvalSpender ?? interaction?.targetAddress
  const subtitle =
    interaction?.family === 'evm' && subtitleAddress
      ? `${resolvedNetworkName} · ${getActivityAddressAlias(chainId, subtitleAddress) ?? formatSortAddress(subtitleAddress)}`
      : text.subtitle
  const subtitleTitle = approvalSpender ? `${resolvedNetworkName} · ${approvalSpender}` : subtitle
  const approvalAmountLabel =
    approval?.amountRaw === undefined
      ? undefined
      : approval.unlimited
        ? `${t('dapp.unlimited')}${approval.tokenSymbol ? ` ${approval.tokenSymbol}` : ''}`
        : `${approval.formattedAmount}${approval.tokenSymbol ? ` ${approval.tokenSymbol}` : ''}`

  return (
    <div className="relative">
      <button
        type="button"
        data-activity-id={item.id}
        data-activity-status={item.status}
        data-activity-account-mode={item.accountMode}
        aria-label={t('activity.networkDetails', {
          title: accessibleTitle,
          network: resolvedNetworkName
        })}
        onClick={() => onClick?.(item)}
        className={cn(
          activityRowClassName,
          isCancelled && 'opacity-60',
          smallTransferWarning && 'pr-9'
        )}
        disabled={!onClick}
      >
        <ActivityAvatar
          primary={primary ?? reviewedAmount}
          chainIconAlias={chainIconAlias}
          interaction={interaction}
        />

        <div className="min-w-0">
          <div className="flex min-w-0 items-center gap-1.5">
            <p className="min-w-0 truncate text-sm font-medium">{accessibleTitle}</p>
            {item.accountMode === 'private' && <ExecutionAccountBadge mode="private" iconOnly />}
          </div>
          <p className="truncate text-xs text-muted" title={subtitleTitle}>
            {subtitle}
          </p>
        </div>

        <div
          className={cn(
            'w-full min-w-0 justify-self-end text-right',
            showChanges && !approvalAmountLabel && 'max-w-[145px]'
          )}
        >
          {approvalAmountLabel ? (
            <p
              className={cn(
                'flex items-center justify-end gap-1 break-all font-sans text-sm font-medium tabular-nums',
                approval?.unlimited && 'text-danger'
              )}
              title={approvalAmountLabel}
            >
              {approvalAmountLabel}
            </p>
          ) : showChanges && summaryChange ? (
            <div data-activity-asset-changes>
              <p
                className={cn(
                  'flex min-w-0 flex-wrap items-baseline justify-end gap-1 font-sans text-sm font-medium tabular-nums',
                  summaryChange.direction === 'incoming' && 'text-primary'
                )}
              >
                <span className="min-w-0 break-all">
                  {summaryChange.direction === 'incoming' ? '+' : '−'}
                  {summaryChange.formatted}
                </span>
                <span className="max-w-16 shrink-0 truncate">{summaryChange.symbol}</span>
              </p>
            </div>
          ) : primary || (!hideEmptyNearAmount && !observed && item.status !== 'failed') ? (
            <p
              className={cn(
                'flex items-center justify-end gap-1 break-all font-sans text-sm font-medium tabular-nums',
                displayIncoming && 'text-primary'
              )}
            >
              {primary
                ? `${displayIncoming ? '+' : actionSide === 'source' || item.status === 'failed' ? '−' : ''}${primary.formatted} ${primary.symbol}`
                : '—'}
            </p>
          ) : null}
          {showStatus ? (
            <p
              className={cn(
                'mt-1 truncate text-xs font-medium',
                isCancelled ? 'text-muted' : getTransactionStatusToneClassName(status.tone)
              )}
            >
              {status.label}
            </p>
          ) : null}
        </div>
      </button>
      {smallTransferWarning && <SmallTransferWarningIcon />}
    </div>
  )
}
