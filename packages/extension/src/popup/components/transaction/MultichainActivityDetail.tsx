import { useEffect, useMemo, useState } from 'react'
import { Icon } from '@iconify/react'
import { mapTransactionGraphToActivityItem, type ActivityItem } from '@/core/activity'
import { getBitcoinNetworkConfig } from '@/config/networks'
import { getZcashChainId } from '@/core/chains/registry'
import { parseTransactionId } from '@/core/transactions/domain'
import { loadTransactions } from '@/lib/indexed-db'
import { getTransactionRecoveryAction } from '@/lib/transaction-replacement'
import { cn } from '@/lib/utils'
import { getOwnExtensionSenderContext } from '@/lib/runtime-message-security'
import { getTransactionStatusToneClassName } from '@/lib/transaction-status-presentation'
import type { Network, Transaction } from '@/types'
import type { PortfolioReadModel } from '@/core/portfolio'
import type { AccountNetworkView } from '@/popup/services/account-networks-client'
import { evmWalletClient } from '@/popup/services/evm-wallet-client'
import { bitcoinWalletClient } from '@/popup/services/bitcoin-wallet-client'
import { formatChainTransactionExplorerUrl } from '@/popup/services/chain-explorer'
import { useSettingsStore } from '@/store/settings-store'
import { useWalletStore } from '@/store/wallet-store'
import { buildAccountKey } from '@/store/account-data-store'
import { useActivityEvmAssets } from '@/popup/hooks/useActivityEvmAssets'
import { buildActivityPresentationCatalog } from '@/popup/services/activity-presentation-catalog'
import { homeActivityPath } from '@/lib/wallet-entry'
import { needsShieldHardwareTab, openShieldHardwareTab } from '@/popup/services/shield-hardware-tab'
import {
  confidentialFundingClient,
  getConfidentialFundingPlanId
} from '@/popup/services/confidential-funding-client'
import {
  canRetryConfidentialSubmission,
  needsConfidentialSubmissionCheck,
  type ConfidentialFundingPlan
} from '@/core/services/confidential-funding'
import { toast } from '@/store/toast-store'
import { DetailRow } from '../common/DetailRow'
import { AccountDomainBadge } from '../account/AccountDomainBadge'
import { ZcashFundingBadge } from '../zcash/ZcashFundingBadge'
import { Button } from '../ui/button'
import {
  getActivityApprovalDetails,
  getActivityInteractionPresentation
} from '@/popup/services/activity-interaction-adapters'
import { resolveActivityChainId } from '@/core/activity/activity-chain'
import { getActivityTransactionReferences } from '@/popup/services/activity-transaction-references'
import {
  getActivityDetailTitle,
  getActivityRouteTitle,
  activityActionLabel,
  getActivitySwapSourceMethodLabel,
  getActivityFailureLabel,
  getActivityRecoveryAction,
  getActivityStatusPresentation,
  getActivitySwapPresentation,
  getClusterSettledDestination,
  buildActivityExecutionAddressModes,
  isActivityRecoveryTransition
} from '@/popup/services/multichain-activity-presentation'
import { ActivityTransactionBody } from './ActivityTransactionBody'
import { buildActivityTransactionView } from '@/popup/services/activity-transaction-model'
import { resolveScopedZcashActivityTransaction } from '@/popup/services/zcash-activity-detail'
import { InlineError } from '../common/InlineError'
import { useTranslation } from '@/i18n'
import { swapApprovalContinuationClient } from '@/popup/services/swap-approval-continuation-client'
import { rheaSwapClient } from '@/popup/services/rhea-swap-client'
import { supportsEvmConfidentialShield } from '@/core/chains/evm'
import { useActiveAccountNetworks } from '@/popup/hooks/useActiveAccountNetworks'
import { resolveEffectiveActiveAccountIdentity } from '@/popup/lib/effective-active-account'
import { selectActivityObservation } from '@/popup/services/activity-observation'
import { EvmPendingTransactionActions } from '../evm/EvmPendingTransactionActions'
import type { ActivityPerspective } from '@/popup/services/activity-action-label'

interface MultichainActivityDetailProps {
  readonly item: ActivityItem
  readonly network: Network
  readonly portfolio?: PortfolioReadModel | null
  readonly accountNetworks?: readonly AccountNetworkView[]
  readonly perspective?: ActivityPerspective
  readonly onSpeedUp?: (transaction: Transaction) => void
  readonly onClose?: () => void
  readonly onContinueSwap?: (transactionId: string) => void
}

export function MultichainActivityDetail({
  item,
  network,
  portfolio,
  accountNetworks = [],
  perspective,
  onSpeedUp,
  onClose,
  onContinueSwap
}: MultichainActivityDetailProps) {
  const [observedItem, setVisibleItem] = useState(item)
  const { t } = useTranslation()
  const visibleItem = selectActivityObservation(observedItem, item)
  const [retrying, setRetrying] = useState(false)
  const [retryFailed, setRetryFailed] = useState(false)
  const [privateFundingNeedsAuth, setPrivateFundingNeedsAuth] = useState(false)
  const [confidentialPlan, setConfidentialPlan] = useState<ConfidentialFundingPlan | null>(null)
  const [resumingPrivateFunding, setResumingPrivateFunding] = useState(false)
  const [checkingPrivateFunding, setCheckingPrivateFunding] = useState(false)
  const [zcashRecord, setZcashRecord] = useState<Transaction | null>(null)
  const [swapApprovalAvailable, setSwapApprovalAvailable] = useState(false)
  const [swapApprovalNotice, setSwapApprovalNotice] = useState<string | null>(null)
  const [publicPrivateSendNeedsAuth, setPublicPrivateSendNeedsAuth] = useState(false)
  const [authorizingPublicPrivateSend, setAuthorizingPublicPrivateSend] = useState(false)
  const { activeAccount: activeSwapAccount } = useActiveAccountNetworks()
  const endpointSettings = useSettingsStore(state => state.chainEndpointSettings)
  const {
    userAssets: userEvmAssets,
    detectedAssets: detectedEvmAssets,
    catalogTokens
  } = useActivityEvmAssets()
  const currentWalletId = useWalletStore(state => state.currentWalletId)
  const currentAccountId = useWalletStore(state => state.currentAccountId)
  const currentNetwork = useWalletStore(state => state.currentNetwork)
  const effectiveAccount = resolveEffectiveActiveAccountIdentity({
    currentWalletId,
    currentAccountId,
    nativeAccount: activeSwapAccount
  })
  const effectiveWalletId = effectiveAccount?.walletId ?? null
  const effectiveAccountId = effectiveAccount?.accountId ?? null
  const scopedZcashRecord =
    item.scope.keyDomainId === currentWalletId &&
    item.scope.accountId === currentAccountId &&
    currentNetwork === network &&
    zcashRecord?.id === item.id
      ? zcashRecord
      : null

  useEffect(() => {
    let cancelled = false
    setZcashRecord(null)
    if (
      item.source !== 'zcash-v1' ||
      !currentWalletId ||
      !currentAccountId ||
      item.scope.keyDomainId !== currentWalletId ||
      item.scope.accountId !== currentAccountId ||
      network !== currentNetwork
    ) {
      return
    }
    void loadTransactions(buildAccountKey(network, currentWalletId, currentAccountId))
      .then(transactions => {
        if (!cancelled) {
          setZcashRecord(
            resolveScopedZcashActivityTransaction(item, transactions, {
              walletId: currentWalletId,
              accountId: currentAccountId,
              network
            })
          )
        }
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [currentAccountId, currentNetwork, currentWalletId, item, network])

  useEffect(() => {
    setVisibleItem(current => selectActivityObservation(current, item))
  }, [item])

  useEffect(() => {
    let cancelled = false
    setSwapApprovalAvailable(false)
    setSwapApprovalNotice(null)
    if (
      visibleItem.source !== 'wallet-v2' ||
      (visibleItem.kind !== 'contract-call' && visibleItem.kind !== 'approve') ||
      visibleItem.status === 'failed' ||
      network !== currentNetwork ||
      activeSwapAccount?.walletId !== visibleItem.scope.keyDomainId ||
      activeSwapAccount.accountId !== visibleItem.scope.accountId
    )
      return
    void swapApprovalContinuationClient
      .get(visibleItem.id)
      .then(record => {
        if (!cancelled)
          setSwapApprovalAvailable(
            Boolean(
              record &&
              record.walletId === visibleItem.scope.keyDomainId &&
              record.accountId === visibleItem.scope.accountId &&
              record.network === network
            )
          )
      })
      .catch(() => {})
    if (visibleItem.kind === 'approve') {
      void swapApprovalContinuationClient
        .getCombined(visibleItem.id)
        .then(progress => {
          if (!cancelled && progress?.status === 'review-required') {
            setSwapApprovalNotice(progress.message ?? null)
          }
        })
        .catch(() => {})
    }
    return () => {
      cancelled = true
    }
  }, [
    visibleItem.id,
    visibleItem.kind,
    visibleItem.source,
    visibleItem.status,
    visibleItem.updatedAt,
    visibleItem.scope.keyDomainId,
    visibleItem.scope.accountId,
    network,
    currentNetwork,
    activeSwapAccount?.walletId,
    activeSwapAccount?.accountId
  ])

  useEffect(() => {
    let cancelled = false
    const listener = (message: unknown, sender: chrome.runtime.MessageSender) => {
      if (getOwnExtensionSenderContext(sender, chrome.runtime.id) !== 'service-worker') return
      if (!message || typeof message !== 'object' || !('type' in message)) return
      if (
        message.type !== 'TRANSACTION_ADDED' &&
        message.type !== 'TRANSACTION_UPDATED' &&
        message.type !== 'TRANSACTION_STATUS_UPDATED' &&
        message.type !== 'CROSS_CHAIN_STATUS_UPDATED'
      ) {
        return
      }

      void evmWalletClient
        .getActivity('read')
        .then(model => {
          const next = model?.items.find(
            candidate => candidate.id === item.id && candidate.source === item.source
          )
          if (
            !cancelled &&
            effectiveWalletId === item.scope.keyDomainId &&
            effectiveAccountId === item.scope.accountId &&
            currentNetwork === network &&
            model?.scope.keyDomainId === item.scope.keyDomainId &&
            model.scope.accountId === item.scope.accountId &&
            next?.scope.keyDomainId === item.scope.keyDomainId &&
            next.scope.accountId === item.scope.accountId
          ) {
            setVisibleItem(current => selectActivityObservation(current, next))
          }
        })
        .catch(() => {})
    }

    chrome.runtime.onMessage.addListener(listener)
    return () => {
      cancelled = true
      chrome.runtime.onMessage.removeListener(listener)
    }
  }, [
    effectiveAccountId,
    currentNetwork,
    effectiveWalletId,
    item.id,
    item.scope.accountId,
    item.scope.keyDomainId,
    item.source,
    network
  ])

  const pendingEvmOrigin =
    visibleItem.source === 'wallet-v2' &&
    visibleItem.segments.some(
      segment =>
        segment.role === 'origin' &&
        segment.target.kind === 'onchain' &&
        segment.target.chainId.startsWith('eip155:') &&
        (segment.status === 'signed' ||
          segment.status === 'broadcast' ||
          segment.status === 'confirming')
    )
  const pendingConfidentialActivity =
    getConfidentialFundingPlanId(visibleItem.id) !== null &&
    visibleItem.status !== 'final' &&
    visibleItem.status !== 'failed'
  const protocol = visibleItem.snapshot?.protocol
  const rheaQuoteHandle =
    protocol?.provider === 'rhea-cross-chain-dex' ? protocol.quoteHandle : undefined
  const originSegment = visibleItem.segments.find(segment => segment.role === 'origin')
  const relaySegment = visibleItem.segments.find(segment => segment.role === 'relay')
  const originProgressed =
    originSegment?.status === 'broadcast' ||
    originSegment?.status === 'confirming' ||
    originSegment?.status === 'final'
  const relayWaiting =
    relaySegment !== undefined &&
    relaySegment.status !== 'final' &&
    relaySegment.status !== 'failed' &&
    visibleItem.status !== 'final' &&
    visibleItem.status !== 'failed'
  const hardwarePublicPrivateSendAccount =
    activeSwapAccount?.walletSource.kind === 'hardware' &&
    supportsEvmConfidentialShield(activeSwapAccount.walletSource) &&
    activeSwapAccount.walletId === visibleItem.scope.keyDomainId &&
    activeSwapAccount.accountId === visibleItem.scope.accountId &&
    currentNetwork === network
  const pendingSameChainSwap =
    visibleItem.kind === 'swap' &&
    visibleItem.status !== 'final' &&
    visibleItem.status !== 'failed' &&
    protocol?.provider === 'rhea-cross-chain-dex' &&
    protocol.origin.chainId.startsWith('eip155:') &&
    protocol.origin.chainId === protocol.destination.chainId
  const pendingZcashReceive =
    !visibleItem.provisional &&
    visibleItem.source === 'zcash-v1' &&
    visibleItem.kind === 'receive' &&
    (visibleItem.status === 'broadcast' || visibleItem.status === 'confirming')

  useEffect(() => {
    if (
      (!pendingEvmOrigin &&
        !pendingSameChainSwap &&
        !pendingConfidentialActivity &&
        !pendingZcashReceive) ||
      effectiveWalletId !== item.scope.keyDomainId ||
      effectiveAccountId !== item.scope.accountId ||
      currentNetwork !== network
    )
      return

    let active = true
    let timer: ReturnType<typeof setTimeout> | undefined
    let recheckInFlight = false
    const refreshActivity = async () => {
      try {
        const model = pendingZcashReceive
          ? await evmWalletClient.getActivity('refresh', 'all', {
              chainIds: [getZcashChainId(network)]
            })
          : await evmWalletClient.getActivity('read')
        const next = model?.items.find(
          candidate => candidate.id === item.id && candidate.source === item.source
        )
        if (
          active &&
          model?.scope.keyDomainId === item.scope.keyDomainId &&
          model.scope.accountId === item.scope.accountId &&
          next?.scope.keyDomainId === item.scope.keyDomainId &&
          next.scope.accountId === item.scope.accountId
        ) {
          setVisibleItem(current => selectActivityObservation(current, next))
        }
      } catch {
        // Retry while the transaction is still pending.
      } finally {
        if (active)
          timer = setTimeout(() => void refreshActivity(), pendingZcashReceive ? 15_000 : 3_000)
      }
      if (active && pendingEvmOrigin && !recheckInFlight) {
        recheckInFlight = true
        void chrome.runtime
          .sendMessage({ type: 'RECHECK_FAST_PENDING_TRANSACTIONS', family: 'evm' })
          .catch(() => {})
          .finally(() => {
            recheckInFlight = false
          })
      }
    }
    void refreshActivity()
    return () => {
      active = false
      if (timer !== undefined) clearTimeout(timer)
    }
  }, [
    effectiveAccountId,
    currentNetwork,
    effectiveWalletId,
    item.id,
    item.scope.accountId,
    item.scope.keyDomainId,
    item.source,
    network,
    pendingEvmOrigin,
    pendingSameChainSwap,
    pendingConfidentialActivity,
    pendingZcashReceive
  ])
  const { assetMetadata, chainMetadata, evmChainIds } = useMemo(
    () =>
      buildActivityPresentationCatalog({
        network,
        endpointSettings,
        userEvmAssets,
        detectedEvmAssets,
        catalogTokens,
        portfolio
      }),
    [endpointSettings, network, portfolio, userEvmAssets, detectedEvmAssets, catalogTokens]
  )
  const executionAddressModes = useMemo(
    () => buildActivityExecutionAddressModes(accountNetworks),
    [accountNetworks]
  )
  const privateFundingPlanId = getConfidentialFundingPlanId(visibleItem.id)
  const activeConfidentialPlan =
    confidentialPlan?.transactionId === visibleItem.id &&
    confidentialPlan.network === network &&
    confidentialPlan.keyDomainId === visibleItem.scope.keyDomainId &&
    confidentialPlan.accountId === visibleItem.scope.accountId
      ? confidentialPlan
      : null
  const swap = getActivitySwapPresentation(
    visibleItem,
    assetMetadata,
    chainMetadata,
    executionAddressModes,
    getClusterSettledDestination(visibleItem, activeConfidentialPlan)
  )
  const swapSourceMethod = getActivitySwapSourceMethodLabel(visibleItem, swap?.source?.symbol)
  const amount = visibleItem.snapshot?.primaryAmount
  const asset = amount ? assetMetadata.get(amount.assetId) : undefined
  const status = getActivityStatusPresentation(visibleItem, t)
  const primaryOnchainSegment = visibleItem.segments.find(
    segment => segment.target.kind === 'onchain'
  )
  const primaryChainId = asset?.asset.chainId ?? resolveActivityChainId(visibleItem)
  const senderMode = visibleItem.snapshot?.sender?.address
    ? executionAddressModes.get(visibleItem.snapshot.sender.address.toLowerCase())
    : undefined
  const recipientMode = visibleItem.snapshot?.recipient?.address
    ? executionAddressModes.get(visibleItem.snapshot.recipient.address.toLowerCase())
    : undefined
  const interaction = getActivityInteractionPresentation(visibleItem, primaryChainId)
  const approval = getActivityApprovalDetails(visibleItem, assetMetadata)
  const title = swap
    ? activityActionLabel(getActivityRouteTitle(visibleItem, swap, perspective, true), t)
    : getActivityDetailTitle(
        visibleItem,
        interaction?.title,
        perspective,
        {
          sourceAccountMode: senderMode,
          destinationAccountMode: recipientMode,
          sourceNetwork: '',
          destinationNetwork: ''
        },
        t
      )
  const fee = visibleItem.snapshot?.feeLimit
  const feeAsset = fee ? assetMetadata.get(fee.assetId) : undefined
  const recoveryAction = getActivityRecoveryAction(
    visibleItem,
    evmChainIds,
    getBitcoinNetworkConfig(network).chainId
  )
  const isCrossChain = visibleItem.segments.length > 1
  const transactionReferences = getActivityTransactionReferences(visibleItem)
  const explorerReference = !isCrossChain ? transactionReferences[0] : undefined
  const explorerUrl = explorerReference?.chainId
    ? formatChainTransactionExplorerUrl(explorerReference.chainId, explorerReference.hash, network)
    : ''
  const needsSubmissionCheck =
    activeConfidentialPlan !== null && needsConfidentialSubmissionCheck(activeConfidentialPlan)
  const canCheckSubmission =
    needsSubmissionCheck &&
    activeConfidentialPlan.keyDomainId === effectiveWalletId &&
    activeConfidentialPlan.accountId === effectiveAccountId &&
    activeConfidentialPlan.network === currentNetwork
  const canRetrySubmission =
    activeConfidentialPlan !== null && canRetryConfidentialSubmission(activeConfidentialPlan)

  useEffect(() => {
    let cancelled = false
    let latestUpdatedAt = -Infinity
    setPrivateFundingNeedsAuth(false)
    setConfidentialPlan(null)
    if (!privateFundingPlanId) return
    const refreshPlan = () => {
      void confidentialFundingClient
        .get(privateFundingPlanId)
        .then(plan => {
          if (
            !cancelled &&
            plan.network === network &&
            plan.keyDomainId === visibleItem.scope.keyDomainId &&
            plan.accountId === visibleItem.scope.accountId &&
            plan.transactionId === visibleItem.id
          ) {
            if (plan.updatedAt >= latestUpdatedAt) {
              latestUpdatedAt = plan.updatedAt
              setPrivateFundingNeedsAuth(plan.phase === 'needs-auth')
              setConfidentialPlan(plan)
            }
          }
        })
        .catch(() => {})
    }
    const listener = (message: unknown, sender: chrome.runtime.MessageSender) => {
      if (getOwnExtensionSenderContext(sender, chrome.runtime.id) !== 'service-worker') return
      if (
        message &&
        typeof message === 'object' &&
        'type' in message &&
        message.type === 'TRANSACTION_UPDATED'
      ) {
        refreshPlan()
      }
    }
    refreshPlan()
    chrome.runtime.onMessage.addListener(listener)
    return () => {
      cancelled = true
      chrome.runtime.onMessage.removeListener(listener)
    }
  }, [
    privateFundingPlanId,
    visibleItem.updatedAt,
    visibleItem.id,
    visibleItem.scope.keyDomainId,
    visibleItem.scope.accountId,
    network
  ])

  useEffect(() => {
    let cancelled = false
    setPublicPrivateSendNeedsAuth(false)
    if (
      !rheaQuoteHandle ||
      !originProgressed ||
      !relayWaiting ||
      !hardwarePublicPrivateSendAccount
    ) {
      return
    }
    void rheaSwapClient
      .needsPublicPrivateSendOrderStatusAuth(rheaQuoteHandle)
      .then(needsAuth => {
        if (!cancelled) setPublicPrivateSendNeedsAuth(needsAuth)
      })
      .catch(() => {
        if (!cancelled) setPublicPrivateSendNeedsAuth(false)
      })
    return () => {
      cancelled = true
    }
  }, [
    hardwarePublicPrivateSendAccount,
    originProgressed,
    relayWaiting,
    rheaQuoteHandle,
    visibleItem.updatedAt
  ])

  const handleRetryBroadcast = async () => {
    setRetrying(true)
    setRetryFailed(false)
    try {
      const transactionId = parseTransactionId(visibleItem.id)
      const submission =
        recoveryAction === 'retry-bitcoin-broadcast'
          ? await bitcoinWalletClient.resumeTransfer(transactionId)
          : await evmWalletClient.resumeTransfer(transactionId)
      const nextItem = mapTransactionGraphToActivityItem(submission.graph)
      if (
        !isActivityRecoveryTransition(
          visibleItem,
          nextItem,
          evmChainIds,
          getBitcoinNetworkConfig(network).chainId
        )
      ) {
        throw new Error('Invalid Activity recovery transition')
      }
      setVisibleItem(nextItem)
    } catch (error) {
      console.error('[Activity] Resume failed', error)
      setRetryFailed(true)
    } finally {
      setRetrying(false)
    }
  }

  const handleSpeedUp = async () => {
    if (!onSpeedUp || !currentWalletId || !currentAccountId || network !== currentNetwork) return
    try {
      const transactions = await loadTransactions(
        buildAccountKey(network, currentWalletId, currentAccountId)
      )
      const current = useWalletStore.getState()
      const transaction = resolveScopedZcashActivityTransaction(visibleItem, transactions, {
        walletId: current.currentWalletId,
        accountId: current.currentAccountId,
        network: current.currentNetwork
      })
      if (getTransactionRecoveryAction(transaction ?? undefined) !== 'speed_up' || !transaction) {
        toast.error(t('activity.cannotSpeedUp'))
        return
      }
      onClose?.()
      onSpeedUp(transaction)
    } catch {
      toast.error(t('activity.loadFailed'))
    }
  }

  const handleResumePrivateFunding = async () => {
    if (!privateFundingPlanId || resumingPrivateFunding) return
    setResumingPrivateFunding(true)
    try {
      const plan = await confidentialFundingClient.get(privateFundingPlanId)
      if (
        plan.phase !== 'needs-auth' ||
        plan.network !== currentNetwork ||
        plan.keyDomainId !== activeSwapAccount?.walletId ||
        plan.accountId !== activeSwapAccount.accountId
      )
        return
      if (needsShieldHardwareTab(activeSwapAccount?.walletSource.kind === 'hardware')) {
        await openShieldHardwareTab(homeActivityPath('shield', plan.transactionId))
        return
      }
      const resumed = await confidentialFundingClient.confirm(plan.planId, plan.approvalFingerprint)
      setConfidentialPlan(resumed)
      setPrivateFundingNeedsAuth(resumed.phase === 'needs-auth')
      if (resumed.phase === 'needs-auth') return
      toast.success(
        plan.operation === 'cluster'
          ? t('transaction.clusterResumed')
          : plan.operation
            ? t('transaction.shieldResumed')
            : t('transaction.confidentialResumed')
      )
    } catch {
      toast.error(t('activity.resumeFailed'))
    } finally {
      setResumingPrivateFunding(false)
    }
  }

  const handleAuthorizePublicPrivateSend = async () => {
    if (!rheaQuoteHandle || authorizingPublicPrivateSend) return
    setAuthorizingPublicPrivateSend(true)
    try {
      await rheaSwapClient.authorizePublicPrivateSendOrderStatus(rheaQuoteHandle)
      setPublicPrivateSendNeedsAuth(false)
    } catch {
      toast.error(t('activity.resumeFailed'))
    } finally {
      setAuthorizingPublicPrivateSend(false)
    }
  }

  const handleCheckPrivateFunding = async () => {
    if (!privateFundingPlanId || !canCheckSubmission || checkingPrivateFunding) return
    setCheckingPrivateFunding(true)
    try {
      const plan = await confidentialFundingClient.checkSubmission(privateFundingPlanId)
      setConfidentialPlan(plan)
      setPrivateFundingNeedsAuth(plan.phase === 'needs-auth')
      if (needsConfidentialSubmissionCheck(plan)) toast.info(t('activity.noUpdate'))
    } catch {
      toast.error(t('activity.unavailable'))
    } finally {
      setCheckingPrivateFunding(false)
    }
  }

  const sharedView = buildActivityTransactionView(
    {
      item: visibleItem,
      network,
      assetMetadata,
      chainMetadata,
      executionAddressModes,
      perspective,
      confidentialPlan: activeConfidentialPlan,
      refunded: activeConfidentialPlan?.phase === 'refunded',
      replacementHash: scopedZcashRecord?.replacedByTxHash,
      statusLabel: needsSubmissionCheck ? t('activity.needsAttention') : undefined,
      statusTone: needsSubmissionCheck ? 'warning' : undefined,
      fallback:
        scopedZcashRecord?.fee &&
        (scopedZcashRecord.type !== 'receive' || Number(scopedZcashRecord.fee) > 0)
          ? { fee: { value: scopedZcashRecord.fee, symbol: 'ZEC' } }
          : undefined
    },
    t
  )

  return (
    <article
      data-activity-detail-id={visibleItem.id}
      className="min-w-0"
      aria-labelledby="multichain-activity-detail-title"
    >
      <h2 id="multichain-activity-detail-title" className="pr-8 text-xl font-semibold">
        {title}
      </h2>

      <ActivityTransactionBody view={sharedView} showDate showAccountRoute />
      <div className="mb-6 space-y-4">
        {visibleItem.kind === 'shield' && !visibleItem.snapshot?.shield && (
          <DetailRow label={t('activity.privacy')}>
            <span className="flex items-center gap-1.5">
              {sharedView.senderAddress ? (
                <ZcashFundingBadge address={sharedView.senderAddress} />
              ) : (
                <AccountDomainBadge domain="public" />
              )}
              <Icon icon="lucide:arrow-right" width={13} height={13} className="text-muted" />
              <AccountDomainBadge domain="shield" />
            </span>
          </DetailRow>
        )}
        {visibleItem.snapshot?.evm?.methodSelector &&
          (approval?.methodLabel || swapSourceMethod) && (
            <DetailRow label={t('activity.method')}>
              <span className="text-right text-sm" title={visibleItem.snapshot.evm.methodSelector}>
                {approval?.methodLabel ?? swapSourceMethod}
              </span>
            </DetailRow>
          )}
        {visibleItem.failureCode && (
          <DetailRow label={t('send.failureReason')}>
            <span
              className={cn(
                'max-w-[220px] text-right text-sm',
                getTransactionStatusToneClassName(status.tone)
              )}
            >
              {getActivityFailureLabel(
                visibleItem.failureCode,
                primaryOnchainSegment?.evidence,
                visibleItem.source,
                scopedZcashRecord?.failureReason,
                t
              )}
            </span>
          </DetailRow>
        )}
      </div>
      {visibleItem.source === 'zcash-v1' && scopedZcashRecord?.memo && (
        <div className="mb-6 space-y-2">
          <span className="text-sm text-muted">{t('activity.memo')}</span>
          <div className="max-h-40 overflow-y-auto rounded-md border border-border/50 bg-card/30 px-3 py-2.5">
            <p className="whitespace-pre-wrap wrap-break-word font-mono text-xs leading-5 text-foreground/80 select-text">
              {scopedZcashRecord.memo}
            </p>
          </div>
        </div>
      )}
      {explorerUrl && (
        <a
          href={explorerUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="mb-4 flex items-center justify-center gap-1.5 border-t border-white/8 pt-4 text-sm text-primary"
        >
          {t('send.viewExplorer')}
          <Icon icon="lucide:arrow-up-right" width={15} height={15} />
        </a>
      )}
      {recoveryAction !== 'none' && (
        <InlineError
          className="mt-4"
          message={t(retryFailed ? 'send.checkConnection' : 'send.signedSaved')}
          onRetry={handleRetryBroadcast}
          retrying={retrying}
          tone="warning"
        />
      )}
      {onSpeedUp && getTransactionRecoveryAction(scopedZcashRecord ?? undefined) === 'speed_up' && (
        <Button className="mt-4 h-[45px] w-full" onClick={() => void handleSpeedUp()}>
          {t('activity.speedUp')}
        </Button>
      )}
      <EvmPendingTransactionActions
        key={visibleItem.id}
        className="mt-4"
        item={visibleItem}
        evmChainIds={evmChainIds}
        accountMatches={
          effectiveWalletId === visibleItem.scope.keyDomainId &&
          effectiveAccountId === visibleItem.scope.accountId &&
          currentNetwork === network
        }
        amountMetadata={asset?.metadata ?? amount?.metadata}
        feeDecimals={feeAsset?.metadata.decimals ?? fee?.metadata?.decimals}
        feeSymbol={feeAsset?.metadata.symbol ?? fee?.metadata?.symbol}
        shieldQuoteExpiresAt={
          privateFundingPlanId
            ? Date.parse(activeConfidentialPlan?.depositQuote?.quote.deadline ?? '')
            : undefined
        }
      />
      {privateFundingNeedsAuth && (
        <Button
          className="mt-4 h-[45px] w-full"
          disabled={
            activeSwapAccount?.walletId !== activeConfidentialPlan?.keyDomainId ||
            activeSwapAccount?.accountId !== activeConfidentialPlan?.accountId
          }
          isLoading={resumingPrivateFunding}
          onClick={handleResumePrivateFunding}
        >
          {t('common.continue')}
        </Button>
      )}
      {publicPrivateSendNeedsAuth && hardwarePublicPrivateSendAccount && (
        <Button
          className="mt-4 h-[45px] w-full"
          isLoading={authorizingPublicPrivateSend}
          onClick={() => void handleAuthorizePublicPrivateSend()}
        >
          {t('common.continue')}
        </Button>
      )}
      {needsSubmissionCheck && (
        <InlineError
          className="mt-4"
          message={
            canCheckSubmission
              ? canRetrySubmission
                ? t('activity.readyAgain')
                : t('activity.checkTransfer')
              : t('activity.switchAccount')
          }
          onRetry={canCheckSubmission ? () => void handleCheckPrivateFunding() : undefined}
          retrying={checkingPrivateFunding}
          retryLabel={t(canRetrySubmission ? 'send.tryAgain' : 'activity.check')}
          tone="warning"
        />
      )}
      {swapApprovalNotice && <InlineError message={swapApprovalNotice} tone="warning" />}
      {swapApprovalAvailable &&
        onContinueSwap &&
        activeSwapAccount?.walletId === visibleItem.scope.keyDomainId &&
        activeSwapAccount.accountId === visibleItem.scope.accountId && (
          <Button
            className="mt-4 h-[45px] w-full"
            onClick={() => {
              onClose?.()
              onContinueSwap(visibleItem.id)
            }}
          >
            {t('activity.continueSwap')}
          </Button>
        )}
    </article>
  )
}
