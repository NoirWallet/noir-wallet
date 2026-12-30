import { useEffect, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { useTranslation } from '@/i18n'
import { collectNearDirectoryIncognitoAccountIds } from '@/core/accounts/near-address-role'
import { parseNearAccountId } from '@/core/chains/near'
import { parseSolanaPublicKey } from '@/core/chains/solana'
import type { PortfolioAssetView, PortfolioChainView } from '@/core/portfolio'
import { resolveChainIconAlias } from '@/lib/chain-icon'
import { bitcoinAccountTypeDescription } from '@/popup/components/bitcoin/BitcoinAccountTypeSelector'
import { formatPortfolioNetworkName } from '@/popup/services/portfolio-format'
import type { ChainSelectorOption } from '@/popup/components/common/ChainSelector'
import { EvmSendAdapter, type EvmSendAdapterProps } from '../evm/EvmSendAdapter'
import { NearPrivateSendForm } from '@/popup/components/transaction/NearPrivateSendForm'
import type { NearIntentsSwapType } from '@/popup/services/near-confidential-send'
import { NetworkFeeTierPicker } from '@/popup/components/transaction/NetworkFeeTierPicker'
import { SendTransferView } from '@/popup/components/transaction/SendTransferView'
import { useBitcoinSendTransfer } from '@/popup/hooks/useBitcoinSendTransfer'
import { useSendTransfer, type SendTransferConfig } from '@/popup/hooks/useSendTransfer'
import { useActiveAccountNetworks } from '@/popup/hooks/useActiveAccountNetworks'
import { approveWalletTransfer, usesWalletSigning } from '@/popup/services/wallet-signing'
import type { ActiveAccountIdentity } from '@/popup/lib/effective-active-account'
import type { AccountNetworksCatalogView } from '@/popup/services/account-networks-client'
import type { BitcoinTransferSubmission } from '@/popup/services/bitcoin-wallet-client'
import { projectNearPublicSendAsset } from '@/popup/services/near-quote-asset-execution'
import { swapTokenCatalogClient } from '@/popup/services/swap-token-catalog-client'
import {
  nearWalletClient,
  type NearTransferReview,
  type NearTransferSubmission
} from '@/popup/services/near-wallet-client'
import { estimateBitcoinSendTime, estimateNearSendTime } from '@/popup/services/send-time-estimate'
import {
  estimateSolanaFee,
  matchesNearReview,
  matchesSolanaReview,
  nearTokenRegistrationDepositRaw
} from '@/popup/services/send-transfer-model'
import {
  solanaWalletClient,
  type SolanaTransferReview,
  type SolanaTransferSubmission
} from '@/popup/services/solana-wallet-client'
import {
  describeNearSendPrepareError,
  getNearSendApprovalError
} from '@/popup/services/near-send-validation'
import { presentSigningTimeout } from '@/popup/services/signing-error'
import { nearAccessKeyUnavailableNotice } from '@/popup/services/near-access-key-unavailable'
import { useNavigate } from '@/popup/provider/Router'
import {
  guardNearPublicPrepare,
  isNearPrivateSendAsset,
  selectNearSendCatalogAccount
} from '@/popup/services/near-send-receive-page'
import {
  getSolanaSendApprovalError,
  getSolanaSendPrepareError
} from '@/popup/services/solana-send-validation'

export type SendTransferSubmission =
  | { readonly family: 'bitcoin'; readonly value: BitcoinTransferSubmission }
  | { readonly family: 'solana'; readonly value: SolanaTransferSubmission }
  | { readonly family: 'near'; readonly value: NearTransferSubmission }

interface NetworkSendFormProps {
  readonly family: SendTransferSubmission['family']
  readonly accountContext: {
    readonly scope: ActiveAccountIdentity | null
    readonly catalog: AccountNetworksCatalogView | null
    readonly loading: boolean
  }
  readonly active: boolean
  readonly selection: { readonly asset: PortfolioAssetView; readonly chain: PortfolioChainView }
  readonly initialRecipient?: string
  readonly initialAmount?: string
  readonly initialSendPrivately?: boolean
  readonly initialSwapType?: NearIntentsSwapType
  readonly destinationNetworks?: readonly ChainSelectorOption[]
  readonly onSelectDestinationNetwork?: (
    chainId: string,
    draft: Readonly<{ recipient: string; amount: string }>
  ) => void
  readonly onSelectAsset?: (draft: Readonly<{ recipient: string; amount: string }>) => void
  readonly onSubmitted: (submission: SendTransferSubmission) => void
}

export function NetworkSendForm(
  props: NetworkSendFormProps | (EvmSendAdapterProps & { readonly family: 'evm' })
) {
  const { t } = useTranslation()
  const { activeAccount } = useActiveAccountNetworks()
  const hostedSigning = usesWalletSigning(activeAccount?.walletSource)
  if (props.family === 'evm') return <EvmSendAdapter {...props} />

  const { family, selection, initialRecipient, initialAmount, onSubmitted } = props

  switch (family) {
    case 'bitcoin':
      return <BitcoinTransfer selection={selection} onSubmitted={onSubmitted} />
    case 'solana':
      return (
        <ConfiguredTransfer
          key="solana"
          shareForm={props.active}
          destinationNetworks={props.destinationNetworks}
          onSelectDestinationNetwork={props.onSelectDestinationNetwork}
          config={{
            family,
            selection,
            initialRecipient,
            initialAmount,
            onSubmitted: value => onSubmitted({ family, value }),
            parseRecipient: parseSolanaPublicKey,
            recipientPlaceholder: t('onboarding.networkAddress', {
              network: formatPortfolioNetworkName(selection.chain)
            }),
            invalidRecipientMessage: t('send.validAddress', { network: 'Solana' }),
            reviewDescription: t('transaction.reviewSolana'),
            reviewMismatchMessage: t('transaction.reviewMismatch', { network: 'Solana' }),
            feeDecimals: 9,
            feeSymbol: 'SOL',
            totalLabel: t('portfolio.total'),
            prepare: intent => solanaWalletClient.prepareTransfer(intent),
            approve: (transactionId, payloadFingerprint) =>
              approveWalletTransfer(hostedSigning, () =>
                solanaWalletClient.approveTransfer(transactionId, payloadFingerprint)
              ),
            reject: solanaWalletClient.rejectTransfer,
            estimateFeeRaw: estimateSolanaFee,
            matchesReview: matchesSolanaReview,
            reviewSender: value => value.review.summary.fields.feePayer,
            prepareError: getSolanaSendPrepareError,
            approvalError: error => presentSigningTimeout(getSolanaSendApprovalError(error), t)
          }}
        />
      )
    case 'near':
      return (
        <NearSendBranch
          accountContext={props.accountContext}
          selection={selection}
          initialRecipient={initialRecipient}
          initialAmount={initialAmount}
          initialSendPrivately={props.initialSendPrivately}
          initialSwapType={props.initialSwapType}
          destinationNetworks={props.destinationNetworks}
          onSelectDestinationNetwork={props.onSelectDestinationNetwork}
          onSelectAsset={props.onSelectAsset}
          onSubmitted={value => onSubmitted({ family: 'near', value })}
        />
      )
  }
}

function NearSendBranch({
  accountContext,
  selection,
  initialRecipient,
  initialAmount,
  initialSendPrivately = false,
  initialSwapType,
  destinationNetworks = [],
  onSelectDestinationNetwork,
  onSelectAsset,
  onSubmitted
}: Pick<
  NetworkSendFormProps,
  | 'accountContext'
  | 'selection'
  | 'initialRecipient'
  | 'initialAmount'
  | 'initialSendPrivately'
  | 'initialSwapType'
  | 'destinationNetworks'
  | 'onSelectDestinationNetwork'
  | 'onSelectAsset'
> & {
  readonly onSubmitted: (submission: NearTransferSubmission) => void
}) {
  const [params] = useSearchParams()
  const { t } = useTranslation()
  const { navigate } = useNavigate()
  const { activeAccount } = useActiveAccountNetworks()
  const hostedSigning = usesWalletSigning(activeAccount?.walletSource)
  const source = params.get('source') === 'incognito' ? 'incognito' : 'main'
  const [sendPrivately, setSendPrivately] = useState(source === 'incognito' || initialSendPrivately)
  const [privacySwapType, setPrivacySwapType] = useState(initialSwapType)
  const [draft, setDraft] = useState({
    recipient: initialRecipient ?? '',
    amount: initialAmount ?? ''
  })
  const chainId = selection.chain.chain.id
  const assetId = selection.asset.asset.id
  const { scope, catalog, loading } = accountContext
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
  const publicNetworks = source === 'incognito' ? [] : destinationNetworks
  const selectPublicNetwork = source === 'incognito' ? undefined : onSelectDestinationNetwork
  if (source === 'incognito' || (sendPrivately && mainnetPrivateAsset)) {
    return (
      <NearPrivateSendForm
        selection={selection}
        source={source}
        accountState={{ scope, account, status: accountStatus }}
        initialRecipient={draft.recipient}
        initialAmount={draft.amount}
        initialSwapType={privacySwapType}
        destinationNetworks={publicNetworks}
        onSelectDestinationNetwork={selectPublicNetwork}
        onSelectAsset={onSelectAsset}
        onDraftChange={setDraft}
        onTogglePrivacy={
          source === 'incognito'
            ? undefined
            : () => {
                setPrivacySwapType('EXACT_INPUT')
                setSendPrivately(false)
              }
        }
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
        selection: {
          ...selection,
          asset: projectNearPublicSendAsset(selection.asset)
        },
        initialRecipient: draft.recipient,
        initialAmount: draft.amount,
        onDraftChange: setDraft,
        onSelectAsset,
        onSubmitted,
        parseRecipient: parseNearAccountId,
        recipientPlaceholder: t('transaction.nearAccountExample', {
          example: selection.chain.chain.network.kind === 'testnet' ? 'alice.testnet' : 'alice.near'
        }),
        invalidRecipientMessage: t('transaction.invalidNearAccount'),
        reviewDescription: t('transaction.reviewNear'),
        reviewMismatchMessage: t('transaction.reviewMismatch', { network: 'NEAR' }),
        feeDecimals: 24,
        feeSymbol: 'NEAR',
        totalLabel: t('portfolio.total'),
        prepare: nearWalletClient.prepareTransfer,
        approve: (transactionId, payloadFingerprint) =>
          approveWalletTransfer(hostedSigning, () =>
            nearWalletClient.approveTransfer(transactionId, payloadFingerprint)
          ),
        reject: nearWalletClient.rejectTransfer,
        estimateFeeRaw: value => {
          const amountRaw =
            value.graph.root.intent?.networkFee?.amountRaw ?? value.debit.maximumFeeRaw
          const registrationDepositRaw = nearTokenRegistrationDepositRaw(value)
          return registrationDepositRaw === null
            ? amountRaw
            : { amountRaw, details: { registrationDepositRaw } }
        },
        registrationDepositRaw: nearTokenRegistrationDepositRaw,
        attachedDepositsRaw: value => value.debit.attachedDepositsRaw,
        matchesReview: matchesNearReview,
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
        approvalError: error => presentSigningTimeout(getNearSendApprovalError(error), t),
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
          ? {
              checked: false,
              onChange: () => {
                setPrivacySwapType('EXACT_INPUT')
                setSendPrivately(true)
              }
            }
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
}: Pick<NetworkSendFormProps, 'destinationNetworks' | 'onSelectDestinationNetwork'> & {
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

function BitcoinTransfer({
  selection,
  onSubmitted
}: Pick<NetworkSendFormProps, 'selection' | 'onSubmitted'>) {
  const { t } = useTranslation()
  const { input, feeTier, bitcoinAddressType, review, updatingFee, changeReviewFeeTier } =
    useBitcoinSendTransfer({
      selection,
      onSubmitted: value => onSubmitted({ family: 'bitcoin', value })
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
