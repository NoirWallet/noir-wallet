import { useState } from 'react'
import { CHAIN_FAMILY_POLICY } from '@/config/multichain-feature-flags'
import { useTranslation } from '@/i18n'
import { resolveChainIconAlias } from '@/lib/chain-icon'
import {
  getChainAdapter,
  requireAccountTransfer,
  type AccountTransfer,
  type ChainAdapter
} from '@/services/chains'
import type { SendFamily } from '@/services/send/send-family'
import { usesWalletSigning } from '@/services/hardware/wallet-signing'
import { formatPortfolioNetworkName } from '@/services/portfolio/portfolio-format'
import { useActiveAccountNetworks } from '@/popup/hooks/useActiveAccountNetworks'
import type { TransferReview, TransferSubmission } from '@/services/chains/wallet-runtime-client'
import { useSendTransfer, type SendTransferConfig } from '@/popup/hooks/useSendTransfer'
import type { ChainSelectorOption } from '../common/ChainSelector'
import {
  destinationNetworks,
  type NetworkSendDraft,
  type NetworkSendFormProps,
  type RegisteredNetworkSendFormProps
} from './network-send-form-shared'
import { SendTransferView } from './SendTransferView'
import { presentSigningTimeout } from '@/services/hardware/signing-error'

type StandardFamily = {
  [Family in SendFamily]: 'standardSend' extends keyof ChainAdapter<Family>['transaction']
    ? Family
    : never
}[SendFamily]

export function useStandardSend<Family extends StandardFamily>(
  family: Family,
  { flow, selection }: NetworkSendFormProps
) {
  const { t } = useTranslation()
  const { activeAccount } = useActiveAccountNetworks()
  if (selection.chain.chain.family !== family) throw new Error('Invalid Send family registration')
  const adapter = getChainAdapter(family)
  const operations = adapter.transaction
  const network = CHAIN_FAMILY_POLICY[family].label
  const transaction = () => requireAccountTransfer(family, selection.chain.chain.id, activeAccount)
  const common = {
    family,
    nativeChain: family,
    selection,
    initialRecipient: flow.returnDraft?.recipient ?? flow.publicPrivateDraft?.recipient,
    initialAmount: flow.returnDraft?.amount ?? flow.publicPrivateDraft?.amount,
    onSubmitted: (value: TransferSubmission) => flow.setSubmission({ family, value }),
    parseRecipient: (value: string) =>
      adapter.address.validateAddress(value, selection.chain.chain),
    recipientPlaceholder: t('onboarding.networkAddress', {
      network: formatPortfolioNetworkName(selection.chain)
    }),
    invalidRecipientMessage: t('send.validAddress', { network }),
    reviewDescription: t(
      operations.standardSend.feeKind === 'exact'
        ? 'transaction.reviewExactFee'
        : 'transaction.reviewMaximumFee',
      { network }
    ),
    reviewMismatchMessage: t('transaction.reviewMismatch', { network }),
    totalLabel: t('portfolio.total'),
    transaction,
    hostedSigning: usesWalletSigning(activeAccount?.walletSource),
    reject: operations.reject
  }
  type Operations = ChainAdapter<Family>['transaction']
  const config: typeof common & Operations['standardSend'] & Pick<Operations, 'reviewFee'> = {
    ...common,
    ...operations.standardSend,
    approvalError: (error: unknown) =>
      presentSigningTimeout(operations.standardSend.approvalError(error), t),
    reviewFee: operations.reviewFee
  }
  return { activeAccount, config }
}

type AccountReview<Family extends StandardFamily> = Awaited<
  ReturnType<AccountTransfer<Family>['buildTransaction']>
>

export function standardSendForm<Family extends StandardFamily>(
  useConfig: (props: RegisteredNetworkSendFormProps) => {
    config: { family: Family } & SendTransferConfig<AccountReview<Family>>
  }
) {
  return function StandardSendForm(props: RegisteredNetworkSendFormProps) {
    const { flow, selection, active } = props
    const { config } = useConfig(props)
    return (
      <ConfiguredSendTransfer<AccountReview<Family>>
        shareForm={active}
        destinationNetworks={destinationNetworks(flow, selection)}
        onSelectDestinationNetwork={flow.selectDestinationNetwork}
        config={config}
      />
    )
  }
}

export function ConfiguredSendTransfer<R extends TransferReview>({
  config,
  shareForm = false,
  destinationNetworks = [],
  onSelectDestinationNetwork,
  routeInfo
}: {
  readonly destinationNetworks?: readonly ChainSelectorOption[]
  readonly onSelectDestinationNetwork?: (chainId: string, draft: NetworkSendDraft) => void
  readonly config: SendTransferConfig<R>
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
