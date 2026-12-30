import { inlineApprovalFor } from '@/popup/components/hardware/inline-approval'
import { useTranslation, type MessageKey } from '@/i18n'
import { InlineError } from '@/popup/components/common/InlineError'
import { LabeledCheckbox } from '@/popup/components/common/LabeledCheckbox'
import {
  useState,
  useEffect,
  useLayoutEffect,
  useRef,
  useCallback,
  Suspense,
  type ReactElement
} from 'react'
import { useSearchParams } from 'react-router-dom'
import { Button } from '../../components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger
} from '../../components/ui/dialog'
import { Switch } from '../../components/ui/switch'
import { WarningBox } from '../../components/ui/WarningBox'
import { useWalletStore } from '@/store/wallet-store'
import { toast } from '@/store/toast-store'
import { useTransactionResultStore } from '@/store/transaction-result-store'
import { zcashWalletRuntimeClient } from '@/popup/services/zcash-wallet-runtime-client'
import { Icon } from '@iconify/react'
import { ZcashFundingBadge } from '@/popup/components/zcash/ZcashFundingBadge'
import { ExecutionAccountBadge } from '@/popup/components/account/ExecutionAccountSelector'
import { formatAccountName, getAccountDisplayName, formatSortAddress } from '@/lib/format'
import { AmountDisplay } from '@/popup/components/common/AmountDisplay'
import { StandardTransactionResult } from '../../components/transaction/StandardTransactionResult'
import { TransactionNotice } from '../../components/transaction/TransactionNotice'
import { useFeeEstimate } from '../../hooks/useFeeEstimate'
import { useSettingsStore } from '@/store/settings-store'
import { isFundingSource } from '@/core/zcash/address'
import { marginalFeeForTier } from '@/core/zcash/fee-policy'
import type { FeeTier, QuotedFeeEstimate } from '@/config/fee'
import type { AddressType, ZcashProviderAddresses } from '@/types/wallet'

import { cn } from '@/lib/utils'
import { classifyError, getResponseErrorMessage } from '@/lib/errors'
import { TRANSACTION_PENDING_MESSAGE } from '@/lib/transaction-status-copy'
import { getZcashTransactionFailureMessage } from '@/popup/services/zcash-transaction-completion'
import { formatBaseUnitDecimalAmount } from '@/lib/number-format'
import { hasEnoughTransparentBalanceToShield } from '@/core/zcash/shielding'
import { minimumShieldMessage } from '@/popup/services/zcash-send-validation'
import { getOwnExtensionSenderContext } from '@/lib/runtime-message-security'
import { ApprovalWindowLayout } from '@/popup/components/dapp/ApprovalWindowLayout'
import { MultichainConnectionAccounts } from '@/popup/components/dapp/MultichainConnectionAccounts'
import { ZcashConnectionAddresses } from '@/popup/components/dapp/ZcashConnectionAddresses'
import {
  toggleMultichainConnectionAccount,
  type MultichainConnectionScope as MultichainScopeOption
} from '@/popup/services/dapp-connection-presentation'
import { EvmAddNetworkDetails } from '@/popup/components/dapp/EvmAddNetworkDetails'
import {
  ApprovalCheckIcon,
  ApprovalContextCard,
  ApprovalDetailCard,
  ConnectionPermissionSummary,
  DAppConnectionHeader,
  DAppNetworkCard,
  DAppRequestHeader
} from '@/popup/components/dapp/ApprovalRequestPresentation'
import {
  SigningSummaryReview,
  type SigningSummaryReviewProps
} from '@/popup/components/signing/SigningSummaryReview'
import { Skeleton } from '@/popup/components/ui/skeleton'
import {
  canRetryPendingApprovalLoad,
  parsePendingApprovalResponse,
  readBonsaiApprovalFee,
  readShieldDepositFee,
  renewShieldDepositFee,
  type DAppApprovalRequest
} from '@/popup/services/dapp-approval-request'
import { useActiveAccountNetworks } from '@/popup/hooks/useActiveAccountNetworks'
import { EvmGasFundingApproval } from '@/popup/components/dapp/EvmGasFundingApproval'
import { ShieldDappApproval } from '@/popup/components/dapp/ShieldDappApproval'
import { TaskAuthorizationApproval } from '@/popup/components/dapp/TaskAuthorizationApproval'
import { TaskFundingApproval } from '@/popup/components/dapp/TaskFundingApproval'
import { TaskKeyExportApproval } from '@/popup/components/dapp/TaskKeyExportApproval'
import { WorkbenchConnectApproval } from '@/popup/components/dapp/WorkbenchConnectApproval'
import { NetworkFeeTierPicker } from '@/popup/components/transaction/NetworkFeeTierPicker'
import {
  estimateNetworkFeeTierPreviews,
  type NetworkFeePreviews
} from '@/popup/services/network-fee-presentation'
import { parseNetworkFeeTier, type NetworkFeeTier } from '@/core/transactions/domain'
import { parseEvmFeeSelection, type EvmFeeSelection } from '@/infrastructure/chains/evm'
import { NETWORKS } from '@/config/networks'
import { resolveEvmNetworkCatalog } from '@/core/chains/evm-runtime-config'
import { evmApprovalIconChain } from '@/config/icons'
import { readDisplayedErc20MetadataList } from '@/core/chains/evm/displayed-erc20-metadata'
import { bundledTrustedErc20Metadata } from '@/popup/services/signing-review/evm-review-metadata'
import { evmReviewLocalAccountsFromCatalog } from '@/popup/services/signing-review'
import {
  CopyFeedbackIcon,
  CopyToast,
  useCopyToClipboard
} from '@/popup/components/common/CopyToast'
import { useNavigate } from '@/popup/provider/Router'
import { finishExtensionPrompt } from '@/popup/services/extension-prompt-surface'
import { dappSiteLabel, presentDAppSite, type DAppSite } from '@/popup/services/dapp-site'
import {
  parseBitcoinSigningSummary,
  parseEvmAddNetworkApproval,
  parseEvmMessageSummary,
  parseEvmPrivateTransferApproval,
  parseEvmTransactionSummary,
  parseNativeSigningSummary
} from '@/popup/services/dapp-approval-summary'

interface BatchAccountOption {
  id: string
  label: string
  required: boolean
  addresses: ZcashProviderAddresses
}

interface ChainAccountOption {
  id: string
  label: string
  address: string
  required?: boolean
}

const MULTI_ACCOUNT_CONNECT_ACTIONS = new Set([
  'connect',
  'evmConnect',
  'bitcoinConnect',
  'solanaConnect',
  'nearConnect'
])

function ApprovalBackIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 16 16" className="size-3.5" fill="none">
      <path
        d="m9.5 3.5-4.5 4.5 4.5 4.5"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

function ViewingKeyShareConfirmation({
  site,
  isLoading,
  onConfirm
}: {
  readonly site: DAppSite
  readonly isLoading: boolean
  readonly onConfirm: () => void
}) {
  const { t } = useTranslation()
  const [acknowledged, setAcknowledged] = useState(false)

  return (
    <Dialog onOpenChange={open => !open && setAcknowledged(false)}>
      <DialogTrigger asChild>
        <Button
          type="button"
          variant="destructive"
          className="flex-1"
          size="lg"
          disabled={isLoading}
        >
          {t('dapp.shareKey')}
        </Button>
      </DialogTrigger>
      <DialogContent className="rounded-2xl bg-card px-5 pb-5 pt-10 sm:max-w-sm">
        <div className="space-y-3 text-center">
          <div className="mx-auto flex size-14 items-center justify-center rounded-full bg-danger/10 text-danger">
            <Icon icon="lucide:triangle-alert" className="size-7" aria-hidden="true" />
          </div>
          <DialogTitle className="leading-snug">{t('dapp.shareKeyTitle')}</DialogTitle>
          {site.embeddingHost && <p className="wrap-anywhere text-sm">{dappSiteLabel(site, t)}</p>}
          <DialogDescription className="leading-relaxed text-danger">
            {t('dapp.shareKeyWarning')}
          </DialogDescription>
        </div>
        <LabeledCheckbox
          checked={acknowledged}
          onChange={checked => setAcknowledged(checked === true)}
          label={t('dapp.acknowledgeRisk')}
          className="mt-2 min-h-11 gap-3 px-1 [&_[role=checkbox]]:size-5 [&>span]:text-foreground"
          disabled={isLoading}
        />
        <Button
          type="button"
          variant="destructive"
          size="lg"
          disabled={!acknowledged}
          isLoading={isLoading}
          onClick={() => {
            if (acknowledged) onConfirm()
          }}
        >
          {t('dapp.shareKey')}
        </Button>
      </DialogContent>
    </Dialog>
  )
}

export function Approval() {
  const { t } = useTranslation()
  const { navigate } = useNavigate()
  const [searchParams] = useSearchParams()
  const {
    getCurrentAccount,
    getAccount,
    currentWalletId: activeWalletId,
    currentNetwork,
    accountDisplayNames
  } = useWalletStore()
  const [approvalBinding, setApprovalBinding] = useState<{
    walletId: string
    accountId: string
  } | null>(null)
  const currentWalletId = approvalBinding?.walletId ?? activeWalletId
  const {
    activeAccount: storageV2Account,
    catalog,
    loading: accountNetworksLoading,
    refresh: refreshAccountNetworks
  } = useActiveAccountNetworks()
  const currentAccount = approvalBinding
    ? getAccount(approvalBinding.walletId, approvalBinding.accountId)
    : getCurrentAccount()
  const accountDisplayName =
    (approvalBinding ? undefined : storageV2Account?.accountDisplayName) ??
    (currentAccount && currentWalletId
      ? getAccountDisplayName(
          currentWalletId,
          currentAccount.id,
          currentAccount.name,
          accountDisplayNames
        )
      : t('onboarding.accountNameExample'))
  const { setResult, updateStep, data: resultData, clear } = useTransactionResultStore()

  const requestId = searchParams.get('requestId')
  const fundingComplete = searchParams.get('fundingComplete') === '1'

  const [loadedRequest, setLoadedRequest] = useState<DAppApprovalRequest | null>(null)
  const request = loadedRequest?.id === requestId ? loadedRequest : null
  const site = presentDAppSite(request?.origin, request?.data)
  const action = request?.action ?? 'unknown'
  const viewingKeyReview = request?.action === 'exportViewingKey' ? request : null
  const [data, setData] = useState<any>({})
  const [error, setError] = useState<string | { key: MessageKey }>(
    requestId ? '' : { key: 'dapp.invalidRequest' }
  )
  const [loadAttempt, setLoadAttempt] = useState(0)
  const [canRetryLoad, setCanRetryLoad] = useState(false)
  const [isLoading, setIsLoading] = useState(false)
  const [inlineSigningActive, setInlineSigningActive] = useState(false)
  const [privacyUpdateError, setPrivacyUpdateError] = useState('')
  const [privacyRetryEnabled, setPrivacyRetryEnabled] = useState<boolean | null>(null)
  const [privacyNow, setPrivacyNow] = useState(Date.now())
  const decisionInFlight = useRef(false)
  const shieldFeeSubscription = useRef<AbortController | null>(null)
  const hasShieldDepositFee =
    request?.action === 'shieldReceive' && 'networkFeeExpiresAt' in request.data
  const shieldFeeDeadline = hasShieldDepositFee ? Number(data.networkFeeExpiresAt) || 0 : null
  const applyShieldFee = useCallback((fee: ReturnType<typeof readShieldDepositFee>) => {
    setData((previous: Record<string, unknown>) => ({
      ...previous,
      networkFee: fee.networkFee,
      networkFeeExpiresAt: String(fee.expiresAt)
    }))
  }, [])
  useLayoutEffect(() => {
    if (!requestId || shieldFeeDeadline === null || isLoading || error) return
    const controller = new AbortController()
    shieldFeeSubscription.current = controller
    void renewShieldDepositFee(requestId, shieldFeeDeadline, controller.signal).then(fee => {
      if (fee && !controller.signal.aborted) applyShieldFee(fee)
    })
    return () => {
      controller.abort()
      shieldFeeSubscription.current = null
    }
  }, [requestId, shieldFeeDeadline, isLoading, error, applyShieldFee])
  const [showResult, setShowResult] = useState(false)
  const [walletReady, setWalletReady] = useState(false)
  const resultListenerRef = useRef<
    Parameters<typeof chrome.runtime.onMessage.addListener>[0] | null
  >(null)
  const [selectedIds, setSelectedIds] = useState<string[]>([])
  const [selectedScopes, setSelectedScopes] = useState<Record<string, string[]>>({})
  const [editingAccounts, setEditingAccounts] = useState(false)
  const { copyToClipboard, showToast: showCopyToast, isCopied } = useCopyToClipboard()

  useEffect(
    () => () => {
      if (resultListenerRef.current)
        chrome.runtime.onMessage.removeListener(resultListenerRef.current)
    },
    []
  )

  const feeTier = useSettingsStore(state => state.feeTier)
  const setFeeTier = useSettingsStore(state => state.setFeeTier)
  const chainEndpointSettings = useSettingsStore(state => state.chainEndpointSettings)

  const isSend = action === 'sendTransaction'
  const isShield = action === 'shieldFunds'
  const isEvmConnect = action === 'evmConnect'
  const evmNetworkToEnable =
    isEvmConnect &&
    typeof data.enableNetwork?.label === 'string' &&
    typeof data.enableNetwork?.icon === 'string'
      ? { label: data.enableNetwork.label, icon: data.enableNetwork.icon }
      : null
  const evmConnectionNetwork =
    isEvmConnect &&
    typeof data.connectionNetwork?.label === 'string' &&
    typeof data.connectionNetwork?.icon === 'string'
      ? { label: data.connectionNetwork.label, icon: data.connectionNetwork.icon }
      : evmNetworkToEnable
  const connectLabel = t(evmNetworkToEnable ? 'dapp.enableAndConnect' : 'dapp.connect')
  const isEvmNetwork = action === 'evmNetwork'
  const evmAddNetwork =
    isEvmNetwork && data.action === 'add' ? parseEvmAddNetworkApproval(data) : null
  const isEvmTransaction = action === 'evmTransaction'
  const isEvmPrivateTransfer = action === 'evmPrivateTransfer'
  const isEvmGasFunding = action === 'evmGasFunding'
  const isEvmMessage = action === 'evmMessage'
  const isBitcoinConnect = action === 'bitcoinConnect'
  const isBitcoinTransaction = action === 'bitcoinTransaction'
  const isBitcoinMessage = action === 'bitcoinMessage'
  const isSolanaConnect = action === 'solanaConnect'
  const isSolanaTransaction = action === 'solanaTransaction'
  const isSolanaMessage = action === 'solanaMessage'
  const isNearConnect = action === 'nearConnect'
  const isNearTransaction = action === 'nearTransaction'
  const isNearMessage = action === 'nearMessage'
  const isNearDelegateAction = action === 'nearDelegateAction'
  const isMultichainConnect = action === 'multichainConnect'
  const requiresZcashAccountReady =
    action === 'connect' ||
    action === 'sendTransaction' ||
    action === 'signMessage' ||
    action === 'shieldFunds'
  const evmTransactionSummary = isEvmTransaction
    ? parseEvmTransactionSummary(data.review?.summary)
    : null
  const evmPrivateTransfer = isEvmPrivateTransfer ? parseEvmPrivateTransferApproval(data) : null
  const evmMessageSummary = isEvmMessage ? parseEvmMessageSummary(data.review?.summary) : null
  const evmExecutionMode =
    data.executionMode === 'private' || data.executionMode === 'main'
      ? data.executionMode
      : undefined
  const approvalPalette =
    evmExecutionMode === 'private' ||
    data.executionMode === 'private' ||
    isEvmPrivateTransfer ||
    isEvmGasFunding
      ? 'incognito'
      : 'public'
  useLayoutEffect(() => {
    // Radix overlays in this window inherit the palette from the document.
    const root = document.documentElement
    root.dataset.walletPalette = approvalPalette
    return () => {
      delete root.dataset.walletPalette
    }
  }, [approvalPalette])
  const privacyTransferEligible =
    isEvmTransaction && evmExecutionMode === 'private' && typeof data.sendPrivately === 'boolean'
  const privacyTransferAvailable = privacyTransferEligible && data.privacyTransferAvailable === true
  const sendPrivately = privacyTransferAvailable && data.sendPrivately === true
  const selectedPrivateTransfer = sendPrivately
    ? parseEvmPrivateTransferApproval(data.privateTransfer)
    : null
  const privacyRevisionReady =
    !privacyTransferEligible ||
    (Number.isSafeInteger(data.transferPrivacyRevision) && data.transferPrivacyRevision >= 0)
  const privateTransferReady =
    selectedPrivateTransfer?.exactOutput === true &&
    selectedPrivateTransfer.expiresAt > Math.max(Date.now(), privacyNow) &&
    privacyRevisionReady &&
    !data.privacyError &&
    !privacyUpdateError
  useEffect(() => {
    if (!sendPrivately || !selectedPrivateTransfer) return
    const timeout = setTimeout(
      () => setPrivacyNow(Date.now()),
      Math.max(0, selectedPrivateTransfer.expiresAt - Date.now())
    )
    return () => clearTimeout(timeout)
  }, [sendPrivately, selectedPrivateTransfer?.expiresAt])
  const bitcoinSigningSummary = isBitcoinTransaction
    ? parseBitcoinSigningSummary(data.review?.summary, 'transaction')
    : isBitcoinMessage
      ? parseBitcoinSigningSummary(data.review?.summary, 'message')
      : null
  const nativeSigningSummary =
    isSolanaTransaction || isSolanaMessage
      ? parseNativeSigningSummary(
          data.review?.summary,
          'solana',
          isSolanaMessage ? 'message' : 'transaction'
        )
      : isNearTransaction || isNearMessage || isNearDelegateAction
        ? parseNativeSigningSummary(
            data.review?.summary,
            'near',
            isNearMessage ? 'message' : 'transaction'
          )
        : null
  const fundingSource: AddressType = isFundingSource(data.fundingSource)
    ? data.fundingSource
    : 'shielded'
  const isBonsai = (isSend || isShield) && fundingSource === 'bonsai'
  const bonsaiFee = isBonsai ? readBonsaiApprovalFee(data.bonsaiFeeZats) : null
  const usesFeeTiers = (isSend || isShield) && !isBonsai
  const hasEnoughShieldingBalance =
    !isShield || isBonsai || hasEnoughTransparentBalanceToShield(data.amount)
  const estimateApprovalFee = useCallback(
    async (tier: FeeTier): Promise<QuotedFeeEstimate> => {
      if (!requestId) throw new Error(t('dapp.approvalUnavailable'))
      const response = await chrome.runtime.sendMessage({
        type: 'ESTIMATE_APPROVAL_FEE',
        requestId,
        feeTier: tier
      })
      if (
        response?.error ||
        typeof response?.fee !== 'string' ||
        typeof response?.marginalFeeZats !== 'string' ||
        !response.feeQuote
      ) {
        throw new Error(getResponseErrorMessage(response) || t('dapp.feeEstimateFailed'))
      }
      return {
        feeZats: response.fee,
        marginalFeeZats: response.marginalFeeZats,
        feeQuote: response.feeQuote
      }
    },
    [requestId, t]
  )
  const feeEstimate = useFeeEstimate({
    type: isShield ? 'shield' : 'send',
    to: data.to,
    amount: data.amount,
    memo: data.memo,
    fundingSource,
    feeTier,
    estimate: usesFeeTiers ? estimateApprovalFee : undefined,
    enabled: usesFeeTiers && walletReady && hasEnoughShieldingBalance
  })
  const retryFee = usesFeeTiers && feeEstimate.error
  const preparationError = retryFee && !feeEstimate.retryable ? feeEstimate.errorMessage : null
  const tieredFeeReady =
    !!feeEstimate.feeQuote &&
    feeEstimate.feeQuote.expiresAt > Date.now() &&
    feeEstimate.feeZats !== null &&
    !feeEstimate.loading &&
    !feeEstimate.error
  const latestFee = useRef({
    feeQuote: feeEstimate.feeQuote,
    feeZats: feeEstimate.feeZats,
    feeTier
  })
  latestFee.current = { feeQuote: feeEstimate.feeQuote, feeZats: feeEstimate.feeZats, feeTier }

  const recheckTieredFee = async () => {
    const { feeQuote, feeZats } = feeEstimate
    if (!tieredFeeReady || !feeQuote || feeZats === null) return null
    const marginalFeeZats = marginalFeeForTier(feeTier, feeQuote.standardMarginalFeeZats)
    const approvalFee = await chrome.runtime.sendMessage({
      type: 'ESTIMATE_APPROVAL_FEE',
      requestId,
      marginalFeeZats,
      feeQuoteId: feeQuote.id
    })
    if (
      latestFee.current.feeQuote?.id !== feeQuote.id ||
      latestFee.current.feeZats !== feeZats ||
      latestFee.current.feeTier !== feeTier ||
      approvalFee?.error ||
      approvalFee?.marginalFeeZats !== String(marginalFeeZats) ||
      approvalFee?.feeQuote?.id !== feeQuote.id ||
      approvalFee?.fee !== String(feeZats)
    ) {
      return null
    }
    return { marginalFeeZats, feeQuoteId: feeQuote.id, feeTier, feeZats }
  }

  const handleNetworkFeeTierChange = async (nextTier: NetworkFeeTier) => {
    if (!requestId) throw new Error(t('dapp.approvalUnavailable'))
    setIsLoading(true)
    try {
      const response = (await chrome.runtime.sendMessage({
        type: 'DAPP_NETWORK_FEE_TIER_CHANGE',
        requestId,
        feeTier: nextTier
      })) as unknown
      if (typeof response !== 'object' || response === null || Array.isArray(response)) {
        throw new Error(t('send.updateFeeFailed'))
      }
      const responseError = Reflect.get(response, 'error')
      if (typeof responseError === 'string') throw new Error(responseError)
      const updatedData = Reflect.get(response, 'data')
      if (typeof updatedData !== 'object' || updatedData === null || Array.isArray(updatedData)) {
        throw new Error(t('dapp.invalidFeeReview'))
      }
      setData(updatedData)
    } finally {
      setIsLoading(false)
    }
  }

  const handleEvmApprovalAmountChange = async (amountRaw: string) => {
    if (!requestId) throw new Error(t('dapp.approvalUnavailable'))
    setIsLoading(true)
    try {
      const response = (await chrome.runtime.sendMessage({
        type: 'DAPP_EVM_APPROVAL_AMOUNT_CHANGE',
        requestId,
        amountRaw
      })) as unknown
      if (typeof response !== 'object' || response === null || Array.isArray(response)) {
        throw new Error(t('dapp.capUpdateFailed'))
      }
      const responseError = Reflect.get(response, 'error')
      if (typeof responseError === 'string') throw new Error(responseError)
      const updatedData = Reflect.get(response, 'data')
      if (typeof updatedData !== 'object' || updatedData === null || Array.isArray(updatedData)) {
        throw new Error(t('dapp.invalidCapReview'))
      }
      setData(updatedData)
    } finally {
      setIsLoading(false)
    }
  }

  const handleEvmFeeSelectionChange = async (feeSelection: EvmFeeSelection) => {
    if (!requestId) throw new Error(t('dapp.approvalUnavailable'))
    setIsLoading(true)
    try {
      const response = (await chrome.runtime.sendMessage({
        type: 'DAPP_EVM_FEE_SELECTION_CHANGE',
        requestId,
        feeSelection
      })) as unknown
      if (typeof response !== 'object' || response === null || Array.isArray(response)) {
        throw new Error(t('send.updateFeeFailed'))
      }
      const responseError = Reflect.get(response, 'error')
      if (typeof responseError === 'string') throw new Error(responseError)
      const updatedData = Reflect.get(response, 'data')
      if (typeof updatedData !== 'object' || updatedData === null || Array.isArray(updatedData)) {
        throw new Error(t('dapp.invalidFeeReview'))
      }
      setData(updatedData)
    } finally {
      setIsLoading(false)
    }
  }

  const handleEvmTransferPrivacyChange = async (enabled: boolean) => {
    if (!requestId || isLoading) return
    setPrivacyUpdateError('')
    setIsLoading(true)
    try {
      const response = (await chrome.runtime.sendMessage({
        type: 'DAPP_EVM_TRANSFER_PRIVACY_CHANGE',
        requestId,
        enabled
      })) as unknown
      if (typeof response !== 'object' || response === null || Array.isArray(response)) {
        throw new Error(t('dapp.updateRouteFailed'))
      }
      const responseError = Reflect.get(response, 'error')
      if (typeof responseError === 'string') throw new Error(responseError)
      const updatedData = Reflect.get(response, 'data')
      if (typeof updatedData !== 'object' || updatedData === null || Array.isArray(updatedData)) {
        throw new Error(t('dapp.invalidTransferReview'))
      }
      setData(updatedData)
      setPrivacyRetryEnabled(null)
    } catch (cause) {
      setPrivacyRetryEnabled(enabled)
      setPrivacyUpdateError(cause instanceof Error ? cause.message : t('dapp.updateRouteFailed'))
    } finally {
      setIsLoading(false)
    }
  }

  const dappNetworkFeeTier = parseNetworkFeeTier(data.feeTier ?? 'standard')
  const dappEvmFeeSelection = (() => {
    try {
      return parseEvmFeeSelection(data.feeSelection ?? { kind: 'tier', tier: dappNetworkFeeTier })
    } catch {
      return { kind: 'tier' as const, tier: 'standard' as const }
    }
  })()
  const loadEvmFeeTierPreviews = useCallback(async (): Promise<NetworkFeePreviews> => {
    if (!requestId) throw new Error(t('dapp.approvalUnavailable'))
    const response: unknown = await chrome.runtime.sendMessage({
      type: 'DAPP_EVM_FEE_TIER_PREVIEWS',
      requestId
    })
    if (!response || typeof response !== 'object' || Array.isArray(response)) {
      throw new Error(t('dapp.feePreviewUnavailable'))
    }
    const error = Reflect.get(response, 'error')
    if (typeof error === 'string') throw new Error(error)
    const values = Reflect.get(response, 'previews')
    if (!values || typeof values !== 'object' || Array.isArray(values)) {
      throw new Error(t('dapp.invalidFeePreview'))
    }
    const decimals =
      Number.isInteger(data.nativeCurrency?.decimals) &&
      data.nativeCurrency.decimals >= 0 &&
      data.nativeCurrency.decimals <= 255
        ? data.nativeCurrency.decimals
        : 18
    const symbol =
      typeof data.nativeCurrency?.symbol === 'string' ? data.nativeCurrency.symbol : 'Native'
    return estimateNetworkFeeTierPreviews(
      async tier => {
        const raw = Reflect.get(values, tier)
        return typeof raw === 'string' && /^(0|[1-9]\d{0,77})$/.test(raw) ? raw : null
      },
      { symbol, decimals },
      dappEvmFeeSelection.kind === 'tier' ? dappEvmFeeSelection.tier : undefined
    )
  }, [
    requestId,
    data.nativeCurrency?.decimals,
    data.nativeCurrency?.symbol,
    data.feeSelection,
    data.feeTier,
    t
  ])

  const fetchedRequestId = useRef<string | null>(null)

  useEffect(() => {
    if (!requestId) return

    if (fetchedRequestId.current === requestId) return

    fetchedRequestId.current = requestId
    setLoadedRequest(null)
    setError('')
    setCanRetryLoad(false)
    let cancelled = false

    chrome.runtime.sendMessage({ type: 'GET_PENDING_REQUEST', requestId }, (response: unknown) => {
      if (cancelled) return
      const runtimeError = chrome.runtime.lastError
      if (runtimeError) {
        setCanRetryLoad(true)
        setError({ key: 'dapp.loadApprovalFailed' })
        return
      }

      const parsed = parsePendingApprovalResponse(response, requestId)
      if (parsed.status === 'error') {
        setCanRetryLoad(canRetryPendingApprovalLoad(parsed.error))
        setError(parsed.error)
        return
      }

      const requestData: Record<string, unknown> = { ...parsed.request.data }
      const preselectedIds = Array.isArray(requestData.preselectedIds)
        ? requestData.preselectedIds.filter((id): id is string => typeof id === 'string')
        : []
      setData(requestData)
      if (
        [
          'connect',
          'sendTransaction',
          'signMessage',
          'shieldFunds',
          'shieldReceive',
          'shieldTransfer'
        ].includes(parsed.request.action) &&
        parsed.request.walletId &&
        parsed.request.accountId
      ) {
        setApprovalBinding({
          walletId: parsed.request.walletId,
          accountId: parsed.request.accountId
        })
        setWalletReady(true)
      }
      setSelectedIds(preselectedIds)
      const scopeSelections: Record<string, string[]> = Object.create(null)
      if (Array.isArray(requestData.scopes)) {
        for (const scope of requestData.scopes) {
          if (
            typeof scope === 'object' &&
            scope !== null &&
            typeof Reflect.get(scope, 'chainId') === 'string' &&
            Array.isArray(Reflect.get(scope, 'preselectedIds'))
          ) {
            scopeSelections[Reflect.get(scope, 'chainId')] = Reflect.get(
              scope,
              'preselectedIds'
            ).filter((id: unknown): id is string => typeof id === 'string')
          }
        }
      }
      setSelectedScopes(scopeSelections)
      setLoadedRequest(parsed.request)
    })

    return () => {
      cancelled = true
      if (fetchedRequestId.current === requestId) fetchedRequestId.current = null
    }
  }, [requestId, loadAttempt])

  useEffect(() => {
    if ((!isSend && !isShield) || walletReady || approvalBinding) return
    let cancelled = false
    zcashWalletRuntimeClient
      .waitForAccountReady(20000)
      .then(() => !cancelled && setWalletReady(true))
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [isSend, isShield, walletReady, approvalBinding])

  const toggleAccount = (id: string) => {
    const option = Array.isArray(data.accounts)
      ? data.accounts.find((item: unknown) =>
          typeof item === 'object' && item !== null ? Reflect.get(item, 'id') === id : false
        )
      : undefined
    if (option && Reflect.get(option, 'required') === true) return
    setSelectedIds(prev => (prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]))
  }

  const toggleScopeAccount = (scope: MultichainScopeOption, account: ChainAccountOption) => {
    if (account.required) return
    setSelectedScopes(previous => {
      const selected = previous[scope.chainId] ?? []
      return {
        ...previous,
        [scope.chainId]: selected.includes(account.id)
          ? selected.filter(id => id !== account.id)
          : [...selected, account.id]
      }
    })
  }

  const handleDecision = async (
    approved: boolean,
    viewingKeyAcknowledged = false,
    options?: {
      readonly inlineSigning?: boolean
      readonly onFailure?: (message: string) => void
    }
  ): Promise<boolean> => {
    setCanRetryLoad(false)
    if (approved && !site) return false
    if (approved && viewingKeyReview && !viewingKeyAcknowledged) return false
    if (
      approved &&
      (isLoading ||
        (isBonsai && (!walletReady || !bonsaiFee)) ||
        !!privacyUpdateError ||
        !privacyRevisionReady ||
        (sendPrivately && !privateTransferReady))
    )
      return false
    if (decisionInFlight.current) return false
    decisionInFlight.current = true
    shieldFeeSubscription.current?.abort()

    if (!approved) {
      setIsLoading(true)
      try {
        await chrome.runtime.sendMessage({
          type: 'DAPP_APPROVAL_RESULT',
          requestId,
          success: false
        })
      } catch (err) {
        console.error('Failed to send rejection:', err)
      }
      finishExtensionPrompt()
      return false
    }

    setIsLoading(true)
    try {
      if (requiresZcashAccountReady) {
        const response = await chrome.runtime.sendMessage({
          type: 'GET_PENDING_REQUEST',
          requestId
        })
        if (response?.error || !response?.request) {
          throw new Error(getResponseErrorMessage(response) || 'Request not found or expired')
        }
        if (
          isBonsai &&
          (response.request.action !== action ||
            response.request.data?.fundingSource !== 'bonsai' ||
            response.request.data.bonsaiFeeZats !== data.bonsaiFeeZats ||
            response.request.data.sourceAddress !== data.sourceAddress ||
            response.request.data.to !== data.to ||
            response.request.data.amount !== data.amount)
        ) {
          throw new Error(t('dapp.invalidFeeReview'))
        }
      }

      if (isSend || isShield) {
        const approvalFee = isBonsai
          ? bonsaiFee && { feeZats: bonsaiFee.feeZats }
          : await recheckTieredFee()
        if (!approvalFee) {
          feeEstimate.retry()
          setIsLoading(false)
          decisionInFlight.current = false
          return false
        }
        setResult(
          {
            type: 'zcash',
            step: 'pending',
            amount: data.amount || '0',
            toAddress: action === 'shieldFunds' ? 'Shielded Pool' : data.to,
            showTo: action === 'sendTransaction'
          },
          '/'
        )
        setShowResult(true)

        const resultListener = (msg: any, sender: chrome.runtime.MessageSender) => {
          if (getOwnExtensionSenderContext(sender, chrome.runtime.id) !== 'service-worker') return
          if (msg.type === 'DAPP_TX_RESULT' && msg.requestId === requestId) {
            chrome.runtime.onMessage.removeListener(resultListener)
            if (resultListenerRef.current === resultListener) resultListenerRef.current = null
            if (msg.success) {
              updateStep('submitted', { txHash: msg.txHash })
            } else if (msg.completionPending === true) {
              updateStep('pending', { error: TRANSACTION_PENDING_MESSAGE })
            } else {
              updateStep('failed', { error: getZcashTransactionFailureMessage(msg.error) })
            }
          }
        }
        resultListenerRef.current = resultListener
        chrome.runtime.onMessage.addListener(resultListener)
        const response = await chrome.runtime.sendMessage({
          type: 'DAPP_APPROVAL_RESULT',
          requestId,
          success: true,
          ...approvalFee
        })
        if (response?.success !== true)
          throw new Error(
            getResponseErrorMessage(response) || 'The approval could not be completed'
          )
        return true
      } else {
        const response = (await chrome.runtime.sendMessage({
          type: 'DAPP_APPROVAL_RESULT',
          requestId,
          success: true,
          ...(options?.inlineSigning ? { inlineSigning: true } : {}),
          ...(hasShieldDepositFee ? { feeZats: readShieldDepositFee(data).feeZats } : {}),
          ...(privacyTransferEligible
            ? { transferPrivacyRevision: data.transferPrivacyRevision }
            : {}),
          ...(MULTI_ACCOUNT_CONNECT_ACTIONS.has(action) && (data.accounts?.length ?? 0) > 0
            ? { selectedIds }
            : {}),
          ...(isMultichainConnect ? { selectedScopes } : {})
        })) as { success?: boolean; error?: string; review?: unknown } | undefined
        if (hasShieldDepositFee && fetchedRequestId.current !== requestId) return false
        if (hasShieldDepositFee && response?.review !== undefined) {
          applyShieldFee(readShieldDepositFee(response.review))
        } else if (response?.success !== true) {
          throw new Error(
            getResponseErrorMessage(response) || 'The approval could not be completed'
          )
        } else if (options?.inlineSigning) {
          setIsLoading(false)
          decisionInFlight.current = false
          return true
        } else {
          finishExtensionPrompt()
          return true
        }
      }
    } catch (err) {
      if (hasShieldDepositFee && fetchedRequestId.current !== requestId) return false
      if (resultListenerRef.current) {
        chrome.runtime.onMessage.removeListener(resultListenerRef.current)
        resultListenerRef.current = null
      }
      if (action === 'exportViewingKey') {
        setError({ key: 'dapp.shareKeyFailed' })
      } else if (hasShieldDepositFee) {
        toast.error(classifyError(err).userMessage)
      } else {
        console.error('Failed to send decision:', err)
        const message = classifyError(err).userMessage
        if (options?.onFailure) options.onFailure(message)
        else setError(message)
      }
    }
    setIsLoading(false)
    decisionInFlight.current = false
    return false
  }

  if (error) {
    return (
      <div className="page-container h-full flex flex-col">
        <div className="flex-1 flex items-center justify-center">
          <div className="w-full px-5 text-center space-y-4">
            <Icon icon="lucide:triangle-alert" className="mx-auto size-9 text-warning" />
            <h2 className="text-xl font-semibold">{t('dapp.requestIncomplete')}</h2>
            <InlineError
              tone="muted"
              role="alert"
              message={typeof error === 'string' ? error : t(error.key)}
              onRetry={canRetryLoad ? () => setLoadAttempt(value => value + 1) : undefined}
            />
            <div className="flex justify-center gap-3">
              <Button onClick={() => finishExtensionPrompt()} variant="outline">
                {t('common.close')}
              </Button>
            </div>
          </div>
        </div>
      </div>
    )
  }

  if (!site) {
    return (
      <ApprovalWindowLayout
        footer={
          <Button
            variant="outline"
            className="w-full"
            onClick={() => handleDecision(false)}
            isLoading={isLoading}
            disabled={isLoading}
            size="lg"
          >
            {t('dapp.reject')}
          </Button>
        }
      >
        <div role="status" aria-label={t('dapp.loadingApproval')} className="space-y-8 pt-6">
          <div className="flex flex-col items-center gap-4">
            <Skeleton className="size-16 rounded-2xl bg-foreground/[0.08]" />
            <div className="flex w-full flex-col items-center gap-2">
              <Skeleton className="h-5 w-40 bg-foreground/[0.08]" />
              <Skeleton className="h-3 w-52 bg-foreground/[0.05]" />
            </div>
          </div>
          <div className="space-y-3 rounded-xl border border-border/50 bg-card/50 p-4">
            <Skeleton className="h-3 w-28 bg-foreground/[0.08]" />
            <Skeleton className="h-3 w-full bg-foreground/[0.05]" />
            <Skeleton className="h-3 w-4/5 bg-foreground/[0.05]" />
          </div>
          <div className="space-y-3 rounded-xl border border-border/50 bg-muted/10 p-4">
            <Skeleton className="h-3 w-24 bg-foreground/[0.08]" />
            <Skeleton className="h-3 w-full bg-foreground/[0.05]" />
            <Skeleton className="h-3 w-3/4 bg-foreground/[0.05]" />
          </div>
        </div>
      </ApprovalWindowLayout>
    )
  }

  if (showResult && resultData && resultData.type === 'zcash') {
    return (
      <div className="page-container">
        <StandardTransactionResult
          step={resultData.step}
          amount={resultData.amount}
          toAddress={resultData.toAddress}
          txHash={resultData.txHash}
          error={resultData.error}
          showTo={resultData.showTo}
          onDone={() => {
            clear()
            finishExtensionPrompt()
          }}
          onCancel={() => {
            clear()
            finishExtensionPrompt()
          }}
        />
      </div>
    )
  }

  if (isEvmGasFunding) {
    return (
      <EvmGasFundingApproval
        data={data}
        requestId={requestId}
        walletId={storageV2Account?.walletId ?? currentWalletId}
        accountId={storageV2Account?.accountId ?? currentAccount?.id ?? null}
        accountLoading={accountNetworksLoading}
        onRefreshAccount={() => void refreshAccountNetworks()}
        site={site}
        fundingComplete={fundingComplete}
        isLoading={isLoading}
        onDecision={approved => void handleDecision(approved)}
        onFund={navigate}
      />
    )
  }

  const renderInvalidSigningRequest = (message: string, messageRequest: boolean) => (
    <div className="space-y-5">
      <DAppRequestHeader
        {...site}
        action={t(messageRequest ? 'dapp.signMessage' : 'dapp.reviewTransaction')}
        tone="blocked"
      />
      <div className="space-y-3 rounded-xl border border-danger/40 bg-danger/10 p-4 text-center">
        <Icon icon="lucide:shield-alert" className="mx-auto size-10 text-danger" />
        <h2 className="text-sm font-semibold">{t('dapp.reviewFailed')}</h2>
        <p className="text-xs leading-5 text-foreground/70">{message}</p>
      </div>
    </div>
  )

  const selectedAccountLabel = (count: number) =>
    isEvmConnect
      ? t(count === 1 ? 'dapp.selectedEvmAccount' : 'dapp.selectedEvmAccounts', { count })
      : t(count === 1 ? 'dapp.selectedAccount' : 'dapp.selectedAccounts', { count })

  const renderContent = () => {
    switch (action) {
      case 'multichainConnect': {
        const scopes: MultichainScopeOption[] = Array.isArray(data.scopes)
          ? data.scopes.filter(
              (scope: unknown): scope is MultichainScopeOption =>
                typeof scope === 'object' &&
                scope !== null &&
                typeof Reflect.get(scope, 'chainId') === 'string' &&
                typeof Reflect.get(scope, 'chainName') === 'string' &&
                typeof Reflect.get(scope, 'iconChain') === 'string' &&
                Array.isArray(Reflect.get(scope, 'accounts')) &&
                Array.isArray(Reflect.get(scope, 'preselectedIds'))
            )
          : []
        return (
          <div className="space-y-5">
            <DAppConnectionHeader {...site} />

            <MultichainConnectionAccounts
              scopes={scopes}
              selections={selectedScopes}
              onToggleAccount={account =>
                setSelectedScopes(previous => toggleMultichainConnectionAccount(account, previous))
              }
              onTogglePermission={toggleScopeAccount}
            />

            <ConnectionPermissionSummary />
          </div>
        )
      }

      case 'bitcoinConnect':
      case 'solanaConnect':
      case 'nearConnect':
      case 'evmConnect': {
        const address = typeof data.address === 'string' ? data.address : t('portfolio.unavailable')
        const accounts: ChainAccountOption[] = Array.isArray(data.accounts)
          ? data.accounts.filter(
              (item: unknown): item is ChainAccountOption =>
                typeof item === 'object' &&
                item !== null &&
                typeof Reflect.get(item, 'id') === 'string' &&
                typeof Reflect.get(item, 'label') === 'string' &&
                typeof Reflect.get(item, 'address') === 'string'
            )
          : []
        const selectedAccounts = accounts.filter(item => selectedIds.includes(item.id))
        const requiredIds = accounts.filter(item => item.required).map(item => item.id)
        const allSelected = accounts.length > 0 && selectedIds.length === accounts.length
        const canEdit = accounts.length > 1
        return (
          <div className="space-y-4">
            <DAppConnectionHeader {...site} />
            {evmConnectionNetwork && (
              <DAppNetworkCard
                chain={evmConnectionNetwork.icon}
                network={evmConnectionNetwork.label}
              />
            )}
            {accounts.length === 0 && (
              <div className="rounded-xl border border-border bg-card/35 p-3">
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-medium">{accountDisplayName}</div>
                  <div className="truncate font-mono text-[11px] text-muted">
                    {formatSortAddress(address)}
                  </div>
                </div>
              </div>
            )}
            {accounts.length > 0 &&
              (editingAccounts ? (
                <div className="space-y-3">
                  <div className="flex items-center justify-between">
                    <button
                      type="button"
                      className="flex items-center gap-1 text-xs font-medium text-primary"
                      onClick={() => setEditingAccounts(false)}
                    >
                      <ApprovalBackIcon />
                      {t('common.done')}
                    </button>
                    <button
                      type="button"
                      className="text-xs font-medium text-primary"
                      onClick={() =>
                        setSelectedIds(allSelected ? requiredIds : accounts.map(item => item.id))
                      }
                    >
                      {t(allSelected ? 'dapp.deselectOptional' : 'dapp.selectAll')}
                    </button>
                  </div>
                  <div className="space-y-2">
                    {accounts.map(item => {
                      const checked = selectedIds.includes(item.id)
                      return (
                        <button
                          key={item.id}
                          type="button"
                          disabled={item.required}
                          data-dapp-account-option="true"
                          data-dapp-account-required={item.required ? 'true' : 'false'}
                          onClick={() => toggleAccount(item.id)}
                          className={cn(
                            'w-full rounded-xl border p-3 text-left transition-colors',
                            checked ? 'border-primary bg-primary/5' : 'border-border/50 bg-card/40',
                            item.required && 'cursor-default'
                          )}
                        >
                          <div className="flex items-start gap-3">
                            <div
                              className={cn(
                                'mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-md border',
                                checked ? 'border-primary bg-primary' : 'border-muted-foreground/40'
                              )}
                            >
                              {checked && (
                                <span className="text-background">
                                  <ApprovalCheckIcon />
                                </span>
                              )}
                            </div>
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center justify-between gap-2">
                                <span className="truncate text-sm font-medium">{item.label}</span>
                                {item.required && (
                                  <span className="shrink-0 text-[10px] text-muted-foreground">
                                    {t('dapp.current')}
                                  </span>
                                )}
                              </div>
                              <div className="mt-1 truncate font-mono text-[11px] text-muted-foreground">
                                {item.address}
                              </div>
                            </div>
                          </div>
                        </button>
                      )
                    })}
                  </div>
                </div>
              ) : (
                <div className="space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="text-xs text-muted-foreground">
                      {selectedAccountLabel(selectedAccounts.length)}
                    </span>
                    {canEdit && (
                      <button
                        type="button"
                        className="flex items-center gap-1 text-xs font-medium text-primary"
                        onClick={() => setEditingAccounts(true)}
                      >
                        <Icon icon="lucide:pencil" className="size-3.5" />
                        {t('dapp.editAccounts')}
                      </button>
                    )}
                  </div>
                  <div className="space-y-2">
                    {selectedAccounts.map(item => (
                      <div
                        key={item.id}
                        className="w-full overflow-hidden rounded-xl border border-primary bg-primary/5 p-3"
                      >
                        <div className="truncate text-sm font-medium">{item.label}</div>
                        <div className="mt-1 truncate font-mono text-[11px] text-muted-foreground">
                          {item.address}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            {!editingAccounts && <ConnectionPermissionSummary />}
          </div>
        )
      }

      case 'evmNetwork':
        if (data.action === 'add' && evmAddNetwork === null) {
          return renderInvalidSigningRequest(t('dapp.invalidNetwork'), false)
        }
        return (
          <div className="space-y-5">
            <DAppRequestHeader
              {...site}
              action={t(data.action === 'add' ? 'dapp.addNetwork' : 'dapp.switchNetwork')}
            />
            {evmAddNetwork ? (
              <EvmAddNetworkDetails network={evmAddNetwork} />
            ) : (
              <DAppNetworkCard
                chain={typeof data.iconChain === 'string' ? data.iconChain : 'custom-evm'}
                network={data.chainName}
                chainId={data.chainId}
              />
            )}
          </div>
        )

      case 'evmTransaction':
      case 'evmMessage': {
        return renderInvalidSigningRequest(t('dapp.invalidSummary'), action === 'evmMessage')
      }

      case 'bitcoinTransaction':
      case 'bitcoinMessage':
        return renderInvalidSigningRequest(
          t('dapp.invalidBitcoinSummary'),
          action === 'bitcoinMessage'
        )

      case 'connect': {
        const accounts: BatchAccountOption[] = data.accounts || []
        const requiredIds = accounts.filter(item => item.required).map(item => item.id)
        const multi = accounts.length > 0
        const allSelected = accounts.length > 0 && selectedIds.length === accounts.length
        const selectedAccounts = accounts.filter(a => selectedIds.includes(a.id))
        const canEdit = accounts.length > 1
        return (
          <div className="space-y-4">
            <DAppConnectionHeader {...site} />

            {!multi ? (
              <div className="bg-card/50 rounded-xl p-4 border border-border/50 space-y-3 backdrop-blur-sm">
                <div className="flex items-center gap-3 pb-3 border-b border-border/50">
                  <div className="w-10 h-10 rounded-full bg-gradient-to-br from-primary/20 to-primary/5 flex items-center justify-center ring-2 ring-primary/20">
                    <span className="font-semibold text-primary text-sm">
                      {accountDisplayName[0]?.toUpperCase() || 'A'}
                    </span>
                  </div>
                  <div className="flex-1 overflow-hidden">
                    <div className="font-medium text-sm">
                      {formatAccountName(accountDisplayName, 16)}
                    </div>
                    <div className="text-xs text-muted-foreground">
                      {t('dapp.connectedAccount')}
                    </div>
                  </div>
                </div>
                {currentAccount && (
                  <ZcashConnectionAddresses addresses={currentAccount.addresses} />
                )}
              </div>
            ) : editingAccounts ? (
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <button
                    type="button"
                    className="text-xs text-primary font-medium flex items-center gap-1"
                    onClick={() => setEditingAccounts(false)}
                  >
                    <ApprovalBackIcon />
                    {t('common.done')}
                  </button>
                  <button
                    type="button"
                    className="text-xs text-primary font-medium"
                    onClick={() =>
                      setSelectedIds(allSelected ? requiredIds : accounts.map(item => item.id))
                    }
                  >
                    {t(allSelected ? 'dapp.deselectOptional' : 'dapp.selectAll')}
                  </button>
                </div>
                <div className="space-y-2">
                  {accounts.map(acc => {
                    const checked = selectedIds.includes(acc.id)
                    return (
                      <button
                        key={acc.id}
                        type="button"
                        disabled={acc.required}
                        data-dapp-account-option="true"
                        data-dapp-account-required={acc.required ? 'true' : 'false'}
                        onClick={() => toggleAccount(acc.id)}
                        className={cn(
                          'w-full text-left rounded-xl p-3 border transition-colors',
                          checked ? 'border-primary bg-primary/5' : 'border-border/50 bg-card/40'
                        )}
                      >
                        <div className="flex items-center gap-3">
                          <div
                            className={cn(
                              'w-5 h-5 rounded-md border flex items-center justify-center shrink-0',
                              checked ? 'bg-primary border-primary' : 'border-muted-foreground/40'
                            )}
                          >
                            {checked && (
                              <span className="text-background">
                                <ApprovalCheckIcon />
                              </span>
                            )}
                          </div>
                          <div className="flex-1 overflow-hidden">
                            <div className="flex items-center justify-between gap-2">
                              <span className="truncate font-medium text-sm">{acc.label}</span>
                              {acc.required && (
                                <span className="shrink-0 text-[10px] text-muted-foreground">
                                  Current
                                </span>
                              )}
                            </div>
                            <ZcashConnectionAddresses addresses={acc.addresses} />
                          </div>
                        </div>
                      </button>
                    )
                  })}
                </div>
              </div>
            ) : (
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs text-muted-foreground">
                    {selectedAccountLabel(selectedAccounts.length)}
                  </span>
                  {canEdit && (
                    <button
                      type="button"
                      className="text-xs text-primary font-medium flex items-center gap-1"
                      onClick={() => setEditingAccounts(true)}
                    >
                      <Icon icon="lucide:pencil" className="w-3.5 h-3.5" />
                      {t('dapp.editAccounts')}
                    </button>
                  )}
                </div>
                <div className="space-y-2">
                  {selectedAccounts.length === 0 ? (
                    <div className="rounded-xl p-4 border border-border/50 bg-card/40 text-xs text-muted text-center">
                      {t('dapp.noAccounts')}
                    </div>
                  ) : (
                    selectedAccounts.map(acc => (
                      <div
                        key={acc.id}
                        className="w-full rounded-xl p-3 border border-primary bg-primary/5 overflow-hidden"
                      >
                        <div className="font-medium text-sm truncate">{acc.label}</div>
                        <ZcashConnectionAddresses addresses={acc.addresses} />
                      </div>
                    ))
                  )}
                </div>
              </div>
            )}

            {!editingAccounts && multi && selectedAccounts.length > 1 && (
              <WarningBox>
                <div className="flex-1">
                  <span className="font-medium">{t('dapp.privacyNotice')}</span>
                  <p className="mt-1 text-xs">{t('dapp.linkAccounts')}</p>
                </div>
              </WarningBox>
            )}

            {!editingAccounts && <ConnectionPermissionSummary />}
          </div>
        )
      }

      case 'sendTransaction':
      case 'shieldFunds':
        return (
          <div className="space-y-5">
            <DAppRequestHeader {...site} action={t('dapp.reviewTransaction')} />
            <ApprovalDetailCard title={t('dapp.transaction')}>
              <div className="space-y-3">
                <div className="grid grid-cols-[88px_minmax(0,1fr)] gap-3">
                  <span className="text-xs text-muted">{t('send.amount')}</span>
                  <span className="text-right font-sans text-xs tabular-nums text-foreground/90">
                    <AmountDisplay value={data.amount} symbol="ZEC" />
                  </span>
                </div>
                <div className="grid grid-cols-[88px_minmax(0,1fr)] gap-3">
                  <span className="text-xs text-muted">
                    {t(isShield ? 'dapp.destination' : 'send.recipient')}
                  </span>
                  {isShield ? (
                    <span className="text-right text-xs text-foreground/90">
                      {t('dapp.shieldedPool')}
                    </span>
                  ) : (
                    <span className="break-all text-right font-mono text-xs text-foreground/90">
                      {data.to}
                    </span>
                  )}
                </div>
                {(isSend || isBonsai) && (
                  <div className="grid grid-cols-[88px_minmax(0,1fr)] gap-3">
                    <span className="text-xs text-muted">{t('dapp.fundingSource')}</span>
                    <span className="flex flex-wrap items-center justify-end gap-2 text-xs text-foreground/90">
                      <ZcashFundingBadge source={fundingSource} />
                      {isBonsai && data.sourceAddress && (
                        <span className="font-mono">{formatSortAddress(data.sourceAddress)}</span>
                      )}
                    </span>
                  </div>
                )}
              </div>
            </ApprovalDetailCard>
            {isSend && data.memo && (
              <ApprovalDetailCard title={t('activity.memo')}>
                <p className="whitespace-pre-wrap break-words font-mono text-xs leading-5 text-foreground/90">
                  {data.memo}
                </p>
              </ApprovalDetailCard>
            )}
            {isBonsai && <WarningBox>{t('portfolio.publicAddressWarning')}</WarningBox>}
            {isSend && fundingSource === 'transparent' && (
              <WarningBox>{t('dapp.transparentRisk')}</WarningBox>
            )}
            <DAppNetworkCard
              chain="Zcash"
              network={NETWORKS[currentNetwork].name}
              fee={
                isBonsai ? (
                  bonsaiFee && (
                    <span className="font-sans text-sm tabular-nums">{bonsaiFee.feeZec} ZEC</span>
                  )
                ) : (
                  <NetworkFeeTierPicker
                    chainFamily="zcash"
                    tier={feeTier}
                    onTierChange={setFeeTier}
                    feeByTier={feeEstimate.feeByTier}
                    loadingByTier={feeEstimate.loadingByTier}
                    loading={feeEstimate.loading}
                    hideLabel
                  />
                )
              }
            />
            {isBonsai && !bonsaiFee && <InlineError message={t('dapp.invalidFeeReview')} />}
            {preparationError && <InlineError message={preparationError} />}
            {!hasEnoughShieldingBalance && (
              <p className="text-xs text-destructive text-center">{minimumShieldMessage(t)}</p>
            )}
          </div>
        )

      case 'exportViewingKey':
        if (!viewingKeyReview) return null
        return (
          <div className="space-y-4">
            <DAppRequestHeader {...site} action={t('dapp.viewingKey')} />
            <ApprovalContextCard
              rows={[
                { label: t('dapp.origin'), value: site.origin },
                { label: t('portfolio.account'), value: viewingKeyReview.data.accountName },
                { label: t('send.network'), value: NETWORKS[viewingKeyReview.network].name }
              ]}
            />
            <TransactionNotice message={t('dapp.viewingKeyNotice')} />
          </div>
        )

      case 'signMessage':
        return (
          <div className="space-y-5">
            <DAppRequestHeader {...site} action={t('dapp.signMessage')} />
            <CopyToast show={showCopyToast} />
            {data.signingMode === 'bonsai' && (
              <ApprovalContextCard
                rows={[
                  { label: 'Account', value: data.accountName },
                  {
                    label: 'Network',
                    value: NETWORKS[data.network === 'testnet' ? 'testnet' : 'mainnet'].name
                  },
                  { label: 'Signing', value: 'Quantum-Safe' },
                  { label: 'Address', value: data.address, code: true }
                ]}
              />
            )}
            <ApprovalDetailCard ariaLabel={t('dapp.message')}>
              <div className="flex items-center justify-between gap-3">
                <h2 className="text-sm text-foreground/80">{t('dapp.message')}</h2>
                <button
                  type="button"
                  aria-label={t('dapp.copyMessage')}
                  title={t('dapp.copyMessage')}
                  className="flex size-7 items-center justify-center rounded-lg text-muted transition-colors hover:bg-foreground/10 hover:text-foreground"
                  onClick={() => void copyToClipboard(data.message)}
                >
                  <CopyFeedbackIcon copied={isCopied()} className="size-4" />
                </button>
              </div>
              <p className="max-h-40 overflow-y-auto whitespace-pre-wrap break-words font-mono text-sm leading-6 text-foreground">
                {data.message}
              </p>
            </ApprovalDetailCard>
            {data.signingMode !== 'bonsai' && (
              <DAppNetworkCard chain="Zcash" network={NETWORKS[currentNetwork].name} />
            )}
          </div>
        )

      case 'solanaTransaction':
      case 'solanaMessage':
      case 'nearTransaction':
      case 'nearMessage':
      case 'nearDelegateAction':
        return renderInvalidSigningRequest(
          t('dapp.invalidSummary'),
          action === 'solanaMessage' || action === 'nearMessage'
        )

      default:
        return (
          <div className="space-y-5">
            <DAppRequestHeader {...site} action={t('dapp.reviewRequest')} tone="blocked" />
            <div className="rounded-xl border border-danger/40 bg-danger/10 p-4 text-center">
              <Icon icon="lucide:help-circle" className="mx-auto mb-3 size-10 text-danger" />
              <p className="text-sm text-foreground/80">{t('dapp.unknownRequest')}</p>
            </div>
          </div>
        )
    }
  }

  const evmTokenMetadata = bundledTrustedErc20Metadata(
    currentNetwork,
    evmMessageSummary?.chainId ?? evmTransactionSummary?.chainId
  )
  const evmDisplayTokenMetadata = readDisplayedErc20MetadataList(data.displayTokenMetadata)
  const evmApprovalChainId = evmMessageSummary?.chainId ?? evmTransactionSummary?.chainId
  const catalogNativeCurrency = evmApprovalChainId
    ? resolveEvmNetworkCatalog(currentNetwork, chainEndpointSettings).find(
        network => network.chainId === evmApprovalChainId
      )?.nativeCurrency
    : undefined
  const evmNativeDecimals =
    Number.isSafeInteger(data.nativeCurrency?.decimals) &&
    data.nativeCurrency.decimals >= 0 &&
    data.nativeCurrency.decimals <= 255
      ? data.nativeCurrency.decimals
      : (catalogNativeCurrency?.decimals ?? 18)
  const evmNativeSymbol =
    typeof data.nativeCurrency?.symbol === 'string'
      ? data.nativeCurrency.symbol
      : (catalogNativeCurrency?.symbol ?? 'Native')
  const evmLocalAccounts = evmReviewLocalAccountsFromCatalog(catalog)

  const renderSigningReview = (review: ReactElement<SigningSummaryReviewProps>) => {
    if (accountNetworksLoading && storageV2Account === null) {
      return (
        <div className="flex h-full items-center p-5">
          <Skeleton className="h-48 w-full" />
        </div>
      )
    }
    const account = storageV2Account
    const DeviceApproval = inlineApprovalFor(account?.walletSource)
    if (requestId && account && DeviceApproval) {
      return (
        <Suspense
          fallback={
            <div className="flex h-full items-center p-5">
              <Skeleton className="h-48 w-full" />
            </div>
          }
        >
          <DeviceApproval
            review={review.props}
            walletId={account.walletId}
            network={currentNetwork === 'testnet' ? 'testnet' : 'mainnet'}
            requestId={requestId}
            onSigningChange={setInlineSigningActive}
            onApprove={() => handleDecision(true, false, { inlineSigning: true })}
            onApproveExternal={onFailure => handleDecision(true, false, { onFailure })}
            onReject={() => handleDecision(false)}
          />
        </Suspense>
      )
    }
    return review
  }

  if (isEvmMessage && evmMessageSummary) {
    return renderSigningReview(
      <SigningSummaryReview
        summary={evmMessageSummary}
        chainName="EVM"
        iconChain={evmApprovalIconChain(
          evmMessageSummary.chainId,
          typeof data.iconChain === 'string' ? data.iconChain : undefined
        )}
        networkName={typeof data.chainName === 'string' ? data.chainName : t('dapp.unknownNetwork')}
        accountName={accountDisplayName}
        accountAddress={evmMessageSummary.fields.signer}
        source={{ kind: 'dapp', site }}
        accountMode={evmExecutionMode}
        evmPresentation={{
          nativeCurrency: { symbol: evmNativeSymbol, decimals: evmNativeDecimals },
          tokenMetadata: evmTokenMetadata,
          displayTokenMetadata: evmDisplayTokenMetadata,
          localAccounts: evmLocalAccounts
        }}
        typedDataJson={typeof data.typedDataJson === 'string' ? data.typedDataJson : undefined}
        isSubmitting={isLoading}
        onReject={() => void handleDecision(false)}
        onConfirm={() => void handleDecision(true)}
      />
    )
  }

  const evmPrivacyControl = privacyTransferEligible ? (
    <section aria-label={t('dapp.transferPrivacy')} className="space-y-2">
      {privacyTransferAvailable && (
        <button
          type="button"
          role="switch"
          aria-checked={sendPrivately}
          disabled={isLoading}
          onClick={() => void handleEvmTransferPrivacyChange(!sendPrivately)}
          className="flex w-full items-center justify-between gap-3 rounded-lg border border-border bg-card/35 px-3 py-2.5 text-sm text-foreground disabled:opacity-50"
        >
          <span>{t('send.sendPrivately')}</span>
          <Switch checked={sendPrivately} size="sm" />
        </button>
      )}
      {!sendPrivately && !privacyUpdateError && (
        <p className="px-1 text-xs leading-5 text-warning">{t('dapp.publicLink')}</p>
      )}
      {(privacyUpdateError || (sendPrivately && data.privacyError)) && (
        <InlineError
          message={privacyUpdateError || data.privacyError}
          onRetry={() => void handleEvmTransferPrivacyChange(privacyRetryEnabled ?? true)}
          retrying={isLoading}
        />
      )}
    </section>
  ) : undefined

  if (isEvmTransaction && sendPrivately) {
    const transfer = selectedPrivateTransfer
    const formatAsset = (raw: string) =>
      transfer ? formatBaseUnitDecimalAmount(raw, transfer.asset.decimals) : ''
    return (
      <ApprovalWindowLayout
        footer={
          <div className="flex gap-3">
            <Button
              variant="outline"
              className="flex-1"
              onClick={() => void handleDecision(false)}
              disabled={isLoading}
              size="lg"
            >
              {t('dapp.reject')}
            </Button>
            <Button
              className="flex-1 bg-primary hover:bg-primary/90"
              onClick={() => void handleDecision(true)}
              isLoading={isLoading}
              disabled={!privateTransferReady || isLoading || !!privacyUpdateError}
              size="lg"
            >
              {t('common.confirm')}
            </Button>
          </div>
        }
      >
        <div className="space-y-4">
          <DAppRequestHeader {...site} action={t('dapp.confidentialTransfer')} />
          {evmPrivacyControl}
          {transfer?.exactOutput &&
          transfer.nativeCurrency &&
          transfer.networkFeeRaw !== undefined ? (
            <>
              <DAppNetworkCard
                chain={transfer.iconChain}
                network={transfer.chainName}
                chainId={String(transfer.chainId)}
              />
              <ApprovalDetailCard title={t('activity.transfer')}>
                <div className="space-y-3 text-sm">
                  <div className="flex justify-between gap-3">
                    <span className="text-muted">{t('activity.recipientReceives')}</span>
                    <span className="font-sans font-medium tabular-nums">
                      <AmountDisplay
                        value={formatAsset(transfer.estimatedOutputRaw)}
                        symbol={transfer.asset.symbol}
                      />
                    </span>
                  </div>
                  <div className="flex justify-between gap-3">
                    <span className="text-muted">{t('dapp.totalSent')}</span>
                    <span className="font-sans font-medium tabular-nums">
                      <AmountDisplay
                        value={formatAsset(transfer.amountRaw)}
                        symbol={transfer.asset.symbol}
                      />
                    </span>
                  </div>
                  <div className="flex justify-between gap-3">
                    <span className="text-muted">{t('send.from')}</span>
                    <span
                      className="flex min-w-0 flex-col items-end gap-1 font-mono"
                      title={transfer.sourceAddress}
                    >
                      {formatSortAddress(transfer.sourceAddress)}
                      <ExecutionAccountBadge mode="private" />
                    </span>
                  </div>
                  <div className="flex justify-between gap-3">
                    <span className="text-muted">{t('send.to')}</span>
                    <span className="font-mono" title={transfer.recipient}>
                      {formatSortAddress(transfer.recipient)}
                    </span>
                  </div>
                  <div className="flex justify-between gap-3">
                    <span className="text-muted">{t('send.networkFee')}</span>
                    <span className="font-sans tabular-nums">
                      <AmountDisplay
                        value={formatBaseUnitDecimalAmount(
                          transfer.networkFeeRaw,
                          transfer.nativeCurrency.decimals
                        )}
                        symbol={transfer.nativeCurrency.symbol}
                      />
                    </span>
                  </div>
                </div>
              </ApprovalDetailCard>
            </>
          ) : !data.privacyError && !privacyUpdateError ? (
            <WarningBox>{t('dapp.privateReviewUnavailable')}</WarningBox>
          ) : null}
          {transfer && transfer.expiresAt <= privacyNow && !data.privacyError && (
            <InlineError
              message={t('dapp.privateQuoteExpired')}
              onRetry={() => void handleEvmTransferPrivacyChange(true)}
              retrying={isLoading}
            />
          )}
        </div>
      </ApprovalWindowLayout>
    )
  }

  if (isEvmTransaction && evmTransactionSummary) {
    const nativeDecimals = evmNativeDecimals
    const nativeSymbol = evmNativeSymbol
    const feeAmount = formatBaseUnitDecimalAmount(
      evmTransactionSummary.fields.maximumFeeWei,
      nativeDecimals
    )
    return renderSigningReview(
      <SigningSummaryReview
        summary={evmTransactionSummary}
        chainName="EVM"
        iconChain={evmApprovalIconChain(
          evmTransactionSummary.chainId,
          typeof data.iconChain === 'string' ? data.iconChain : undefined
        )}
        networkName={typeof data.chainName === 'string' ? data.chainName : t('dapp.unknownNetwork')}
        accountName={accountDisplayName}
        accountAddress={evmTransactionSummary.fields.from}
        source={{ kind: 'dapp', site }}
        accountMode={evmExecutionMode}
        isSubmitting={isLoading}
        confirmDisabled={!!privacyUpdateError || !privacyRevisionReady}
        notice={evmPrivacyControl}
        evmPresentation={{
          nativeCurrency: { symbol: nativeSymbol, decimals: nativeDecimals },
          directContract: data.privacyRoute === 'direct-contract',
          tokenMetadata: evmTokenMetadata,
          displayTokenMetadata: evmDisplayTokenMetadata,
          localAccounts: evmLocalAccounts
        }}
        siteAmountRaw={typeof data.siteAmountRaw === 'string' ? data.siteAmountRaw : undefined}
        onEditSpendingCap={inlineSigningActive ? undefined : handleEvmApprovalAmountChange}
        feeControl={
          data.feeEditingAvailable ? (
            <NetworkFeeTierPicker
              chainFamily="evm"
              tier={dappEvmFeeSelection.kind === 'tier' ? dappEvmFeeSelection.tier : 'standard'}
              selection={dappEvmFeeSelection}
              feeModel={
                evmTransactionSummary.fields.transactionType === 'legacy' ? 'legacy' : 'eip1559'
              }
              customDefaults={evmTransactionSummary.fields}
              amount={feeAmount}
              symbol={nativeSymbol}
              onTierChange={handleNetworkFeeTierChange}
              onSelectionChange={handleEvmFeeSelectionChange}
              loadTierPreviews={loadEvmFeeTierPreviews}
              disabled={isLoading || inlineSigningActive}
            />
          ) : undefined
        }
        onReject={() => void handleDecision(false)}
        onConfirm={() => void handleDecision(true)}
      />
    )
  }

  if (isEvmPrivateTransfer) {
    const valid = evmPrivateTransfer !== null && evmPrivateTransfer.expiresAt > Date.now()
    const formatAsset = (raw: string) =>
      evmPrivateTransfer ? formatBaseUnitDecimalAmount(raw, evmPrivateTransfer.asset.decimals) : '—'
    return (
      <ApprovalWindowLayout
        footer={
          <div className="flex gap-3">
            <Button
              variant="outline"
              className="flex-1"
              onClick={() => void handleDecision(false)}
              disabled={isLoading}
              size="lg"
            >
              {t('dapp.reject')}
            </Button>
            <Button
              className="flex-1 bg-primary hover:bg-primary/90"
              onClick={() => void handleDecision(true)}
              isLoading={isLoading}
              disabled={!valid || isLoading}
              size="lg"
            >
              {t('send.sendPrivately')}
            </Button>
          </div>
        }
      >
        <div className="space-y-4">
          <DAppRequestHeader {...site} action={t('dapp.confidentialTransfer')} />
          {evmPrivateTransfer ? (
            <>
              <DAppNetworkCard
                chain={evmPrivateTransfer.iconChain}
                network={evmPrivateTransfer.chainName}
                chainId={String(evmPrivateTransfer.chainId)}
              />
              <ApprovalDetailCard title={t('activity.transfer')}>
                <div className="space-y-3 text-sm">
                  <div className="flex justify-between gap-3">
                    <span className="text-muted">{t('send.amount')}</span>
                    <span className="font-sans font-medium tabular-nums">
                      <AmountDisplay
                        value={formatAsset(evmPrivateTransfer.amountRaw)}
                        symbol={evmPrivateTransfer.asset.symbol}
                      />
                    </span>
                  </div>
                  <div className="flex justify-between gap-3">
                    <span className="text-muted">{t('send.from')}</span>
                    <span className="font-mono" title={evmPrivateTransfer.sourceAddress}>
                      {formatSortAddress(evmPrivateTransfer.sourceAddress)}
                    </span>
                  </div>
                  <div className="flex justify-between gap-3">
                    <span className="text-muted">{t('send.to')}</span>
                    <span className="font-mono" title={evmPrivateTransfer.recipient}>
                      {formatSortAddress(evmPrivateTransfer.recipient)}
                    </span>
                  </div>
                  <div className="flex justify-between gap-3">
                    <span className="text-muted">{t('activity.route')}</span>
                    <span>{t('dapp.confidentialRoute')}</span>
                  </div>
                  <div className="flex justify-between gap-3">
                    <span className="text-muted">{t('dapp.minimumReceived')}</span>
                    <span className="font-sans tabular-nums">
                      <AmountDisplay
                        value={formatAsset(evmPrivateTransfer.minimumOutputRaw)}
                        symbol={evmPrivateTransfer.asset.symbol}
                      />
                    </span>
                  </div>
                </div>
              </ApprovalDetailCard>
              {evmPrivateTransfer.approvalRequired && (
                <WarningBox>{t('dapp.exactApproval')}</WarningBox>
              )}
            </>
          ) : (
            <WarningBox>{t('dapp.confidentialInvalid')}</WarningBox>
          )}
        </div>
      </ApprovalWindowLayout>
    )
  }

  if (bitcoinSigningSummary) {
    const address =
      bitcoinSigningSummary.schema === 'bitcoin.psbt.v1'
        ? bitcoinSigningSummary.fields.signer
        : bitcoinSigningSummary.fields.address
    return renderSigningReview(
      <SigningSummaryReview
        summary={bitcoinSigningSummary}
        chainName="Bitcoin"
        networkName={typeof data.chainName === 'string' ? data.chainName : t('dapp.unknownNetwork')}
        accountName={accountDisplayName}
        accountAddress={address}
        source={{ kind: 'dapp', site }}
        isSubmitting={isLoading}
        feeControl={
          isBitcoinTransaction &&
          bitcoinSigningSummary.schema === 'bitcoin.psbt.v1' &&
          data.feeEditingAvailable ? (
            <NetworkFeeTierPicker
              chainFamily="bitcoin"
              tier={dappNetworkFeeTier}
              amount={formatBaseUnitDecimalAmount(bitcoinSigningSummary.fields.feeSats, 8)}
              symbol="BTC"
              onTierChange={handleNetworkFeeTierChange}
              disabled={isLoading || inlineSigningActive}
            />
          ) : undefined
        }
        onReject={() => void handleDecision(false)}
        onConfirm={() => void handleDecision(true)}
      />
    )
  }

  if (nativeSigningSummary) {
    const solana = nativeSigningSummary.schema.startsWith('solana.')
    const address =
      nativeSigningSummary.schema === 'solana.transaction.v1'
        ? nativeSigningSummary.fields.feePayer
        : nativeSigningSummary.schema === 'solana.message.v1'
          ? nativeSigningSummary.fields.signer
          : nativeSigningSummary.fields.signerId
    return renderSigningReview(
      <SigningSummaryReview
        summary={nativeSigningSummary}
        chainName={solana ? 'Solana' : 'NEAR'}
        networkName={typeof data.chainName === 'string' ? data.chainName : t('dapp.unknownNetwork')}
        accountName={accountDisplayName}
        accountAddress={address}
        source={{ kind: 'dapp', site }}
        isSubmitting={isLoading}
        onReject={() => void handleDecision(false)}
        onConfirm={() => void handleDecision(true)}
      />
    )
  }

  if (action === 'taskAuthorization') {
    return (
      <TaskAuthorizationApproval
        data={data}
        domain={site.domain}
        pageUrl={site.pageUrl}
        favicon={site.favicon}
        isLoading={isLoading}
        onDecision={approved => void handleDecision(approved)}
      />
    )
  }

  if (action === 'taskFunding') {
    return (
      <TaskFundingApproval
        data={data}
        domain={site.domain}
        pageUrl={site.pageUrl}
        favicon={site.favicon}
        isLoading={isLoading}
        onDecision={approved => void handleDecision(approved)}
      />
    )
  }

  if (requestId && action === 'taskKeyExport') {
    return (
      <TaskKeyExportApproval
        data={data}
        domain={site.domain}
        pageUrl={site.pageUrl}
        favicon={site.favicon}
        requestId={requestId}
        onCancel={() => void handleDecision(false)}
      />
    )
  }

  if (action === 'workbenchConnect') {
    return (
      <WorkbenchConnectApproval
        origin={site.origin}
        data={data}
        domain={site.domain}
        pageUrl={site.pageUrl}
        favicon={site.favicon}
        isLoading={isLoading}
        onDecision={approved => void handleDecision(approved)}
      />
    )
  }

  if (action === 'shieldReceive' || action === 'shieldTransfer') {
    return (
      <ShieldDappApproval
        action={action}
        data={data}
        showExactNetworkFee={hasShieldDepositFee}
        site={site}
        accountDisplayName={accountDisplayName}
        isLoading={isLoading}
        onDecision={approved => void handleDecision(approved)}
      />
    )
  }

  let confirmLabel = t('activity.approve')
  if (isMultichainConnect) {
    confirmLabel = t('dapp.connect')
  } else if (MULTI_ACCOUNT_CONNECT_ACTIONS.has(action)) {
    confirmLabel = connectLabel
  } else if (
    action === 'connect' ||
    isEvmConnect ||
    isBitcoinConnect ||
    isSolanaConnect ||
    isNearConnect
  ) {
    confirmLabel = t('dapp.connect')
  } else if (isEvmNetwork) {
    confirmLabel = t(
      data.action !== 'add'
        ? 'dapp.confirmSwitchNetwork'
        : data.switchOnAdd === true
          ? 'dapp.addAndSwitch'
          : 'networks.addNetwork'
    )
  } else if (isEvmMessage || isSolanaMessage || isNearMessage || action === 'signMessage') {
    confirmLabel = t('dapp.signMessage')
  } else if (isEvmTransaction || isSend || isShield) {
    confirmLabel = t('common.confirm')
  }

  return (
    <ApprovalWindowLayout
      footer={
        <div className="flex gap-3">
          <Button
            variant="outline"
            className="flex-1"
            onClick={() => handleDecision(false)}
            disabled={isLoading}
            size="lg"
          >
            {t(
              isMultichainConnect || MULTI_ACCOUNT_CONNECT_ACTIONS.has(action)
                ? 'common.cancel'
                : 'dapp.reject'
            )}
          </Button>
          {viewingKeyReview ? (
            <ViewingKeyShareConfirmation
              key={viewingKeyReview.id}
              site={site}
              isLoading={isLoading}
              onConfirm={() => void handleDecision(true, true)}
            />
          ) : (
            <Button
              className="flex-1 bg-primary hover:bg-primary/90"
              onClick={retryFee ? feeEstimate.retry : () => handleDecision(true)}
              isLoading={isLoading}
              disabled={
                isLoading ||
                !hasEnoughShieldingBalance ||
                (isBonsai && (!walletReady || !bonsaiFee)) ||
                (usesFeeTiers && !tieredFeeReady && !retryFee) ||
                (isEvmTransaction && evmTransactionSummary === null) ||
                (isEvmNetwork && data.action === 'add' && evmAddNetwork === null) ||
                (isEvmMessage && evmMessageSummary === null) ||
                ((isBitcoinTransaction || isBitcoinMessage) && bitcoinSigningSummary === null) ||
                ((isSolanaTransaction ||
                  isSolanaMessage ||
                  isNearTransaction ||
                  isNearMessage ||
                  isNearDelegateAction) &&
                  nativeSigningSummary === null) ||
                (MULTI_ACCOUNT_CONNECT_ACTIONS.has(action) &&
                  (data.accounts?.length ?? 0) > 0 &&
                  selectedIds.length === 0) ||
                (isMultichainConnect &&
                  (!Array.isArray(data.scopes) ||
                    data.scopes.length === 0 ||
                    !Object.values(selectedScopes).some(ids => ids.length > 0)))
              }
              size="lg"
            >
              {retryFee ? t('common.retry') : confirmLabel}
            </Button>
          )}
        </div>
      }
    >
      {renderContent()}
    </ApprovalWindowLayout>
  )
}
