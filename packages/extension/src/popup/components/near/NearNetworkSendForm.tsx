import { useEffect, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { collectNearDirectoryIncognitoAccountIds } from '@/core/accounts/near-address-role'
import { useTranslation } from '@/i18n'
import { nearAccessKeyUnavailableNotice } from '@/popup/pages/near/access-keys/near-access-key-unavailable'
import { useNavigate } from '@/popup/provider/Router'
import type { NearTransferReview } from '@/services/chains/near/near-wallet-client'
import {
  guardNearPublicPrepare,
  isNearPrivateSendAsset,
  selectNearSendCatalogAccount
} from '@/services/send/near-send-policy'
import { describeNearSendPrepareError } from '@/services/send/near-send-validation'
import { estimateNearSendTime } from '@/services/send/send-time-estimate'
import { projectNearPublicSendAsset } from '@/core/chains/near/quote-asset-execution'
import { swapTokenCatalogClient } from '@/services/tokens/swap-token-catalog-client'
import { NearPrivateSendForm } from '../transaction/NearPrivateSendForm'
import { ConfiguredSendTransfer, useStandardSend } from '../transaction/ConfiguredSendTransfer'
import {
  destinationNetworks,
  type RegisteredNetworkSendFormProps
} from '../transaction/network-send-form-shared'

export function NearNetworkSendForm({
  flow,
  selection,
  onSelectAsset
}: RegisteredNetworkSendFormProps) {
  const { activeAccount, config } = useStandardSend('near', { flow, selection })
  const { initialRecipient, initialAmount, onSubmitted } = config
  const initialSendPrivately =
    flow.publicPrivateDraft?.sendPrivately ??
    (flow.entryScopeValid &&
      !flow.currentReturnedDraft &&
      flow.requestedAssetId === selection.asset.asset.id &&
      flow.searchParamsMode === 'private')
  const onSelectDestinationNetwork = flow.selectDestinationNetwork
  const [params] = useSearchParams()
  const { t } = useTranslation()
  const { navigate } = useNavigate()
  const source = params.get('source') === 'incognito' ? 'incognito' : 'main'
  const [sendPrivately, setSendPrivately] = useState(source === 'incognito' || initialSendPrivately)
  const [privacySwapType, setPrivacySwapType] = useState(flow.publicPrivateDraft?.swapType)
  const togglePrivacy = () => {
    setPrivacySwapType('EXACT_INPUT')
    setSendPrivately(current => !current)
  }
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
        accountState={{ scope, account, activeAccount, status: accountStatus }}
        initialRecipient={draft.recipient}
        initialAmount={draft.amount}
        initialSwapType={privacySwapType}
        destinationNetworks={publicNetworks}
        onSelectDestinationNetwork={selectPublicNetwork}
        onSelectAsset={onSelectAsset}
        onDraftChange={setDraft}
        onTogglePrivacy={source === 'incognito' ? undefined : togglePrivacy}
        onSubmitted={onSubmitted}
      />
    )
  }
  return (
    <ConfiguredSendTransfer<NearTransferReview>
      key="near"
      destinationNetworks={publicNetworks}
      onSelectDestinationNetwork={selectPublicNetwork}
      routeInfo={{ time: estimateNearSendTime() }}
      config={{
        ...config,
        gasStation: {
          buildTransaction: intent =>
            config.transaction().buildTransaction(intent, { stationPaysGas: true }),
          attachedDepositsRaw: review => review.debit.attachedDepositsRaw
        },
        selection: {
          ...selection,
          asset: projectNearPublicSendAsset(selection.asset)
        },
        initialRecipient: draft.recipient,
        initialAmount: draft.amount,
        onDraftChange: setDraft,
        onSelectAsset,
        recipientPlaceholder: t('transaction.nearAccountExample', {
          example: selection.chain.chain.network.kind === 'testnet' ? 'alice.testnet' : 'alice.near'
        }),
        invalidRecipientMessage: t('transaction.invalidNearAccount'),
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
        privacy: mainnetPrivateAsset ? { checked: false, onChange: togglePrivacy } : undefined
      }}
    />
  )
}
