import { transferAdapters } from '@/services/chains/transfer-adapters'
import { Icon } from '@iconify/react'
import { useEffect, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { useTranslation } from '@/i18n'
import { collectNearDirectoryIncognitoAccountIds } from '@/core/accounts/near-address-role'
import type { SendAsset } from '@/services/send/send-asset-order'
import { isSendFamily, type SendFamily } from '@/services/send/send-family'
import type { useSendAssetFlow } from '@/popup/pages/send/hooks/use-send-asset-flow'
import { availableUsdPrice } from '@/popup/pages/send/utils/available-usd-price'
import { createCrossChainSendCapabilities } from '@/services/send/cross-chain-send-assets'
import { readEvmSendDestinationSupport } from '@/services/send/evm-send-catalog'
import { ListSkeleton } from '@/popup/components/ui/skeleton'
import { TransactionNotice } from '@/popup/components/transaction/TransactionNotice'
import type { ComponentType } from 'react'
import { resolveChainIconAlias } from '@/lib/chain-icon'
import { bitcoinAccountTypeDescription } from '@/popup/components/bitcoin/BitcoinAccountTypeSelector'
import { formatPortfolioNetworkName } from '@/services/portfolio/portfolio-format'
import type { ChainSelectorOption } from '@/popup/components/common/ChainSelector'
import { EvmSendAdapter } from '../evm/EvmSendAdapter'
import { NearPrivateSendForm } from '@/popup/components/transaction/NearPrivateSendForm'
import { NetworkFeeTierPicker } from '@/popup/components/transaction/NetworkFeeTierPicker'
import { SendTransferView } from '@/popup/components/transaction/SendTransferView'
import { useBitcoinSendTransfer } from '@/popup/hooks/useBitcoinSendTransfer'
import { useSendTransfer, type SendTransferConfig } from '@/popup/hooks/useSendTransfer'
import { useActiveAccountNetworks } from '@/popup/hooks/useActiveAccountNetworks'
import { approveWalletTransfer, usesWalletSigning } from '@/services/hardware/wallet-signing'
import { projectNearPublicSendAsset } from '@/services/swap/near-quote-asset-execution'
import { swapTokenCatalogClient } from '@/services/tokens/swap-token-catalog-client'
import {
  type NearTransferReview,
  type NearTransferSubmission
} from '@/services/chains/near/near-wallet-client'
import { estimateBitcoinSendTime, estimateNearSendTime } from '@/services/send/send-time-estimate'
import {
  matchesNearReview,
  matchesSolanaReview,
  nearTokenRegistrationDepositRaw
} from '@/services/send/send-transfer-model'
import {
  type SolanaTransferReview,
  type SolanaTransferSubmission
} from '@/services/chains/solana/solana-wallet-client'
import {
  describeNearSendPrepareError,
  getNearSendApprovalError
} from '@/services/send/near-send-validation'
import { nearAccessKeyUnavailableNotice } from '@/popup/pages/near/access-keys/near-access-key-unavailable'
import { useNavigate } from '@/popup/provider/Router'
import {
  guardNearPublicPrepare,
  isNearPrivateSendAsset,
  selectNearSendCatalogAccount
} from '@/services/send/near-send-policy'
import {
  getSolanaSendApprovalError,
  getSolanaSendPrepareError
} from '@/services/send/solana-send-validation'

type SendFlow = ReturnType<typeof useSendAssetFlow>
type Draft = Readonly<{ recipient: string; amount: string }>
interface NetworkSendFormProps {
  readonly flow: SendFlow
  readonly selection: SendAsset
}
interface RegisteredFormProps extends NetworkSendFormProps {
  readonly active: boolean
  readonly onSelectAsset: (draft: Draft) => void
}

const forms = {
  evm: EvmTransfer,
  bitcoin: BitcoinTransfer,
  solana: SolanaTransfer,
  near: NearSendBranch
} satisfies Record<SendFamily, ComponentType<RegisteredFormProps>>

export function NetworkSendForm({ flow, selection }: NetworkSendFormProps) {
  const family = selection.chain.chain.family
  if (!isSendFamily(family)) return null
  const Form = forms[family]
  return (
    <Form
      flow={flow}
      selection={selection}
      active={!flow.shieldActive && !flow.assetPickerOpen}
      onSelectAsset={draft =>
        flow.setAssetPickerState({
          key: flow.sendEntryKey,
          open: true,
          draft: {
            ...draft,
            destinationAssetId: selection.asset.asset.id,
            destinationChainId: selection.chain.chain.id
          }
        })
      }
    />
  )
}

const crossChainCapabilities = Object.freeze(
  createCrossChainSendCapabilities(__ENABLED_CHAIN_FEATURE_FLAGS__)
)

function destinationNetworks(flow: SendFlow, selection: SendAsset) {
  return flow.destinationNetworks.map(({ chainId, switchesAsset, ...option }) => {
    if (switchesAsset) return { ...option, id: chainId }
    const support = readEvmSendDestinationSupport({
      sourceAssetId: selection.asset.asset.id,
      destinationChainId: chainId,
      capabilities: crossChainCapabilities
    })
    return {
      ...option,
      id: chainId,
      disabled: chainId !== selection.chain.chain.id && support.status === 'unavailable',
      note: chainId === selection.chain.chain.id ? undefined : support.disabledReason
    }
  })
}

function EvmTransfer({ flow, selection, active, onSelectAsset }: RegisteredFormProps) {
  if (!flow.visibleModel) return null
  return flow.requestedSourceMode === 'private' ? null : flow.formCatalogAccount ? (
    <EvmSendAdapter
      active={active}
      walletMode="public"
      catalogAccount={flow.formCatalogAccount}
      catalog={flow.accountCatalog}
      onSelectAsset={onSelectAsset}
      onSelectShield={(recipient, amount) =>
        flow.switchSource(
          'shield',
          selection.asset.asset.id,
          recipient,
          selection.chain.chain.id,
          amount
        )
      }
      shieldModeRequest={flow.shieldModeRequest}
      onOpenDestinationNetworks={() => flow.requestDestinationCache(attempt => attempt + 1)}
      destinationNetworks={flow.destinationNetworks}
      onSelectDestinationNetwork={flow.selectDestinationNetwork}
      selection={selection}
      portfolio={flow.visibleModel}
      priceUsd={availableUsdPrice(selection.asset, flow.assetPrices)}
      sourceMode="main"
      onFundPrivate={
        flow.canFundPrivate
          ? () =>
              flow.navigate(
                `/transfer?${new URLSearchParams({
                  assetId: selection.asset.asset.id,
                  from: 'public',
                  to: 'private',
                  intent: 'deposit',
                  mode: 'public'
                })}`
              )
          : undefined
      }
      initialRecipient={
        flow.returnDraft?.recipient ??
        (/^0x[0-9a-fA-F]{40}$/.test(flow.currentSession.publicRecipient)
          ? flow.currentSession.publicRecipient
          : undefined)
      }
      initialAmount={flow.returnDraft?.amount ?? flow.currentSession.publicAmount}
      initialDraft={flow.publicPrivateDraft ?? undefined}
      onSubmitted={value => flow.setSubmission({ family: 'evm', value })}
    />
  ) : (
    <div className="px-4 py-6">
      {flow.accountCatalogLoading ? (
        <ListSkeleton rows={1} label={flow.t('portfolio.loadingAccount')} />
      ) : (
        <TransactionNotice
          message={flow.t('portfolio.accountLoadFailed')}
          onRetry={() => void flow.refreshAccountCatalog()}
        />
      )}
    </div>
  )
}

function SolanaTransfer({ flow, selection, active }: RegisteredFormProps) {
  const { t } = useTranslation()
  const { activeAccount } = useActiveAccountNetworks()
  const hostedSigning = usesWalletSigning(activeAccount?.walletSource)
  const initialRecipient = flow.returnDraft?.recipient ?? flow.publicPrivateDraft?.recipient
  const initialAmount = flow.returnDraft?.amount ?? flow.publicPrivateDraft?.amount

  return (
    <ConfiguredTransfer
      key="solana"
      shareForm={active}
      destinationNetworks={destinationNetworks(flow, selection)}
      onSelectDestinationNetwork={flow.selectDestinationNetwork}
      config={{
        family: 'solana',
        nativeChain: 'solana',
        allowMaximumFallback: true,
        selection,
        initialRecipient,
        initialAmount,
        onSubmitted: value => flow.setSubmission({ family: 'solana', value }),
        parseRecipient: value =>
          transferAdapters.solana.address.validateAddress(value, selection.chain.chain),
        recipientPlaceholder: t('onboarding.networkAddress', {
          network: formatPortfolioNetworkName(selection.chain)
        }),
        invalidRecipientMessage: t('send.validAddress', { network: 'Solana' }),
        reviewDescription: t('transaction.reviewSolana'),
        reviewMismatchMessage: t('transaction.reviewMismatch', { network: 'Solana' }),
        feeDecimals: 9,
        feeSymbol: 'SOL',
        totalLabel: t('portfolio.total'),
        prepare: transferAdapters.solana.buildTransaction,
        approve: review =>
          approveWalletTransfer(hostedSigning, () =>
            transferAdapters.solana.sendTransaction(review)
          ),
        reject: transferAdapters.solana.reject,
        estimateFee: intent =>
          transferAdapters.solana.estimateFee(intent, selection.chain.chain.id),
        matchesReview: matchesSolanaReview,
        reviewFee: transferAdapters.solana.reviewFee,
        reviewSender: value => value.review.summary.fields.feePayer,
        prepareError: getSolanaSendPrepareError,
        approvalError: getSolanaSendApprovalError
      }}
    />
  )
}

function NearSendBranch({ flow, selection, onSelectAsset }: RegisteredFormProps) {
  const initialRecipient = flow.returnDraft?.recipient ?? flow.publicPrivateDraft?.recipient
  const initialAmount = flow.returnDraft?.amount ?? flow.publicPrivateDraft?.amount
  const initialSendPrivately =
    flow.publicPrivateDraft?.sendPrivately ??
    (flow.entryScopeValid &&
      !flow.currentReturnedDraft &&
      flow.requestedAssetId === selection.asset.asset.id &&
      flow.searchParamsMode === 'private')
  const onSelectDestinationNetwork = flow.selectDestinationNetwork
  const onSubmitted = (value: NearTransferSubmission) =>
    flow.setSubmission({ family: 'near', value })
  const [params] = useSearchParams()
  const { t } = useTranslation()
  const { navigate } = useNavigate()
  const { activeAccount } = useActiveAccountNetworks()
  const hostedSigning = usesWalletSigning(activeAccount?.walletSource)
  const source = params.get('source') === 'incognito' ? 'incognito' : 'main'
  const [sendPrivately, setSendPrivately] = useState(source === 'incognito' || initialSendPrivately)
  const [draft, setDraft] = useState({
    recipient: initialRecipient ?? '',
    amount: initialAmount ?? ''
  })
  const chainId = selection.chain.chain.id
  const assetId = selection.asset.asset.id
  const scope = flow.assetSelectionProps.accountScope
  const catalog = flow.accountCatalog
  const loading = flow.accountLoading
  const accounts = catalog?.accounts ?? []
  const account = scope ? selectNearSendCatalogAccount({ accounts, ...scope, chainId }) : null
  const accountStatus = account ? 'ready' : loading ? 'loading' : 'error'
  const [catalogAssetIds, setCatalogAssetIds] = useState(() =>
    swapTokenCatalogClient.getCachedTokens().map(token => token.assetId)
  )
  useEffect(
    () =>
      swapTokenCatalogClient.subscribeIcons(() => {
        setCatalogAssetIds(swapTokenCatalogClient.getCachedTokens().map(token => token.assetId))
      }),
    []
  )
  const mainnetPrivateAsset = isNearPrivateSendAsset(selection.asset.asset, catalogAssetIds)
  const publicNetworks = source === 'incognito' ? [] : destinationNetworks(flow, selection)
  const selectPublicNetwork = source === 'incognito' ? undefined : onSelectDestinationNetwork
  if (source === 'incognito' || (sendPrivately && mainnetPrivateAsset)) {
    return (
      <NearPrivateSendForm
        selection={selection}
        source={source}
        accountState={{ scope, account, status: accountStatus }}
        initialRecipient={draft.recipient}
        initialAmount={draft.amount}
        destinationNetworks={publicNetworks}
        onSelectDestinationNetwork={selectPublicNetwork}
        onSelectAsset={onSelectAsset}
        onDraftChange={setDraft}
        onTogglePrivacy={source === 'incognito' ? undefined : () => setSendPrivately(false)}
        onSubmitted={onSubmitted}
      />
    )
  }
  return (
    <ConfiguredTransfer
      key="near"
      destinationNetworks={publicNetworks}
      onSelectDestinationNetwork={selectPublicNetwork}
      routeInfo={{ time: estimateNearSendTime() }}
      config={{
        family: 'near',
        nativeChain: 'near',
        gasStation: {
          prepare: intent =>
            transferAdapters.near.buildTransaction(intent, { stationPaysGas: true }),
          debit: review => review.debit
        },
        selection: {
          ...selection,
          asset: projectNearPublicSendAsset(selection.asset)
        },
        initialRecipient: draft.recipient,
        initialAmount: draft.amount,
        onDraftChange: setDraft,
        onSelectAsset,
        onSubmitted,
        parseRecipient: value =>
          transferAdapters.near.address.validateAddress(value, selection.chain.chain),
        recipientPlaceholder: t('transaction.nearAccountExample', {
          example: selection.chain.chain.network.kind === 'testnet' ? 'alice.testnet' : 'alice.near'
        }),
        invalidRecipientMessage: t('transaction.invalidNearAccount'),
        reviewDescription: t('transaction.reviewNear'),
        reviewMismatchMessage: t('transaction.reviewMismatch', { network: 'NEAR' }),
        feeDecimals: 24,
        feeSymbol: 'NEAR',
        totalLabel: t('portfolio.total'),
        prepare: transferAdapters.near.buildTransaction,
        approve: review =>
          approveWalletTransfer(hostedSigning, () => transferAdapters.near.sendTransaction(review)),
        reject: transferAdapters.near.reject,
        estimateFee: transferAdapters.near.estimateFee,
        registrationDepositRaw: nearTokenRegistrationDepositRaw,
        matchesReview: matchesNearReview,
        reviewFee: transferAdapters.near.reviewFee,
        reviewSender: value => value.review.summary.fields.signerId,
        prepareError: (prepareFailure, networkName) => {
          const notice = describeNearSendPrepareError(prepareFailure, networkName)
          if (notice.kind === 'literal') return { message: notice.message }
          const message = t(`send.${notice.messageKey}`)
          if (!notice.manageKeys) return { message }
          return (
            nearAccessKeyUnavailableNotice(
              message,
              t,
              navigate,
              scope?.walletId ?? null,
              scope?.accountId ?? null
            ) ?? { message }
          )
        },
        approvalError: getNearSendApprovalError,
        recipientSelection: {
          sendingAddress: account?.mainAccountId,
          disablePrivateExecutionAddresses: true,
          recipientExecutionMode: 'main'
        },
        blockPublicPrepare: ({ recipient, amountRaw }) =>
          guardNearPublicPrepare({
            recipient,
            amountRaw,
            chainId,
            assetId,
            accountStatus,
            account,
            now: Date.now(),
            localIncognito: collectNearDirectoryIncognitoAccountIds(chainId, accounts).has(
              recipient
            )
          }),
        privacy: mainnetPrivateAsset
          ? { checked: false, onChange: () => setSendPrivately(true) }
          : undefined
      }}
    />
  )
}

function ConfiguredTransfer<
  R extends SolanaTransferReview | NearTransferReview,
  S extends SolanaTransferSubmission | NearTransferSubmission
>({
  config,
  shareForm = false,
  destinationNetworks = [],
  onSelectDestinationNetwork,
  routeInfo
}: {
  readonly destinationNetworks?: readonly ChainSelectorOption[]
  readonly onSelectDestinationNetwork?: (chainId: string, draft: Draft) => void
  readonly config: SendTransferConfig<R, S>
  readonly shareForm?: boolean
  readonly routeInfo?: { readonly time: string }
}) {
  const state = useSendTransfer(config)
  const [networkPickerOpen, setNetworkPickerOpen] = useState(false)
  const sourceChain = config.selection.chain.chain
  const networkIcon =
    destinationNetworks.find(option => option.id === sourceChain.id)?.icon ??
    resolveChainIconAlias(sourceChain.family, sourceChain.displayName, sourceChain.id)
  const canSelectNetwork = Boolean(onSelectDestinationNetwork) && destinationNetworks.length > 1
  return (
    <SendTransferView
      state={state}
      shareForm={shareForm}
      routeInfo={routeInfo}
      networkSelection={{
        trigger: {
          icon: networkIcon,
          ...(canSelectNetwork
            ? {
                onSelect: () => setNetworkPickerOpen(true),
                disabled: state.continueLoading || state.approving || state.review !== null
              }
            : {})
        },
        ...(canSelectNetwork && onSelectDestinationNetwork
          ? {
              picker: {
                open: networkPickerOpen,
                onOpenChange: setNetworkPickerOpen,
                selectedId: sourceChain.id,
                options: destinationNetworks,
                onSelect: (id: string) => {
                  if (id !== sourceChain.id) {
                    onSelectDestinationNetwork(id, {
                      recipient: state.recipient,
                      amount: state.maxSelected ? '' : state.amount
                    })
                  }
                }
              }
            }
          : {})
      }}
    />
  )
}

function BitcoinTransfer({ selection, flow }: RegisteredFormProps) {
  const { t } = useTranslation()
  const {
    input,
    feeTier,
    bitcoinAddressType,
    changeFeeTier,
    review,
    updatingFee,
    changeReviewFeeTier
  } = useBitcoinSendTransfer({
    selection,
    onSubmitted: value => flow.setSubmission({ family: 'bitcoin', value })
  })

  return (
    <SendTransferView
      state={{
        ...input,
        review: review && {
          ...review,
          asset: { symbol: 'BTC', nativeChain: 'bitcoin' },
          beforeFeeRows: [{ label: t('transaction.inputs'), content: review.inputCount }],
          afterTotalRows: [{ label: t('account.addressType'), content: review.inputAddressType }],
          preparing: updatingFee,
          feeContent: (
            <NetworkFeeTierPicker
              chainFamily="bitcoin"
              tier={review.feeTier}
              amount={review.fee}
              symbol="BTC"
              onTierChange={changeReviewFeeTier}
              disabled={updatingFee || input.approving}
            />
          )
        }
      }}
      routeInfo={{
        fee: (
          <div className="flex min-w-0 items-center gap-1.5">
            {input.feePreviewLoading && (
              <Icon
                icon="lucide:loader-circle"
                width={14}
                height={14}
                className="animate-spin text-muted"
              />
            )}
            <NetworkFeeTierPicker
              chainFamily="bitcoin"
              tier={feeTier}
              amount={input.previewFee}
              symbol="BTC"
              layout="inline"
              onTierChange={changeFeeTier}
            />
          </div>
        ),
        time: estimateBitcoinSendTime(feeTier),
        extra: (
          <div className="border-t border-white/10 pt-3 text-muted">
            {bitcoinAccountTypeDescription(bitcoinAddressType)}
          </div>
        )
      }}
    />
  )
}
