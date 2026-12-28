import { useEffect, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { collectNearDirectoryIncognitoAccountIds } from '@/core/accounts/near-address-role'
import { addressAdapters } from '@/core/chains/registry/addresses'
import { useTranslation } from '@/i18n'
import { useActiveAccountNetworks } from '@/popup/hooks/useActiveAccountNetworks'
import { nearAccessKeyUnavailableNotice } from '@/popup/pages/near/access-keys/near-access-key-unavailable'
import { useNavigate } from '@/popup/provider/Router'
import type { NearTransferSubmission } from '@/services/chains/near/near-wallet-client'
import { transferAdapters } from '@/services/chains/transfer-adapters'
import { approveWalletTransfer, usesWalletSigning } from '@/services/hardware/wallet-signing'
import {
  guardNearPublicPrepare,
  isNearPrivateSendAsset,
  selectNearSendCatalogAccount
} from '@/services/send/near-send-policy'
import {
  describeNearSendPrepareError,
  getNearSendApprovalError
} from '@/services/send/near-send-validation'
import { estimateNearSendTime } from '@/services/send/send-time-estimate'
import {
  matchesNearReview,
  nearTokenRegistrationDepositRaw
} from '@/services/send/send-transfer-model'
import { projectNearPublicSendAsset } from '@/services/swap/near-quote-asset-execution'
import { swapTokenCatalogClient } from '@/services/tokens/swap-token-catalog-client'
import { NearPrivateSendForm } from '../transaction/NearPrivateSendForm'
import { ConfiguredSendTransfer } from '../transaction/ConfiguredSendTransfer'
import {
  destinationNetworks,
  type RegisteredNetworkSendFormProps
} from '../transaction/network-send-form-shared'

export function NearNetworkSendForm({
  flow,
  selection,
  onSelectAsset
}: RegisteredNetworkSendFormProps) {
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
    <ConfiguredSendTransfer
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
        parseRecipient: value => addressAdapters.near.validateAddress(value, selection.chain.chain),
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
