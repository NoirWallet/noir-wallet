import type { Translator } from '@/i18n'
import { MULTI_ACCOUNT_CONNECT_ACTIONS, type ApprovalActionFlags } from './actions'

export function selectedAccountLabel(t: Translator, isEvmConnect: boolean, count: number): string {
  return isEvmConnect
    ? t(count === 1 ? 'dapp.selectedEvmAccount' : 'dapp.selectedEvmAccounts', { count })
    : t(count === 1 ? 'dapp.selectedAccount' : 'dapp.selectedAccounts', { count })
}

export function approvalConfirmLabel(
  t: Translator,
  input: {
    readonly action: string
    readonly flags: ApprovalActionFlags
    readonly connectLabel: string
    readonly dataAction: unknown
    readonly switchOnAdd: unknown
  }
): string {
  const { action, flags, connectLabel, dataAction, switchOnAdd } = input
  if (flags.isMultichainConnect) return t('dapp.connect')
  if (MULTI_ACCOUNT_CONNECT_ACTIONS.has(action)) return connectLabel
  if (
    action === 'connect' ||
    flags.isEvmConnect ||
    flags.isBitcoinConnect ||
    flags.isSolanaConnect ||
    flags.isNearConnect
  ) {
    return t('dapp.connect')
  }
  if (flags.isEvmNetwork) {
    return t(
      dataAction !== 'add'
        ? 'dapp.confirmSwitchNetwork'
        : switchOnAdd === true
          ? 'dapp.addAndSwitch'
          : 'networks.addNetwork'
    )
  }
  if (
    flags.isEvmMessage ||
    flags.isSolanaMessage ||
    flags.isNearMessage ||
    action === 'signMessage'
  ) {
    return t('dapp.signMessage')
  }
  if (flags.isEvmTransaction || flags.isSend || flags.isShield) return t('common.confirm')
  return t('activity.approve')
}

export function approvalRejectLabel(
  t: Translator,
  action: string,
  isMultichainConnect: boolean
): string {
  return t(
    isMultichainConnect || MULTI_ACCOUNT_CONNECT_ACTIONS.has(action)
      ? 'common.cancel'
      : 'dapp.reject'
  )
}

export function isApprovalConfirmDisabled(input: {
  readonly isLoading: boolean
  readonly hasEnoughShieldingBalance: boolean
  readonly isBonsai: boolean
  readonly walletReady: boolean
  readonly bonsaiFee: unknown
  readonly usesFeeTiers: boolean
  readonly tieredFeeReady: boolean
  readonly retryFee: boolean
  readonly flags: ApprovalActionFlags
  readonly evmTransactionSummary: unknown
  readonly evmAddNetwork: unknown
  readonly dataAction: unknown
  readonly evmMessageSummary: unknown
  readonly bitcoinSigningSummary: unknown
  readonly nativeSigningSummary: unknown
  readonly action: string
  readonly accountsLength: number
  readonly selectedIdsLength: number
  readonly scopes: unknown
  readonly selectedScopes: Record<string, string[]>
}): boolean {
  const { flags } = input
  return (
    input.isLoading ||
    !input.hasEnoughShieldingBalance ||
    (input.isBonsai && (!input.walletReady || !input.bonsaiFee)) ||
    (input.usesFeeTiers && !input.tieredFeeReady && !input.retryFee) ||
    (flags.isEvmTransaction && input.evmTransactionSummary === null) ||
    (flags.isEvmNetwork && input.dataAction === 'add' && input.evmAddNetwork === null) ||
    (flags.isEvmMessage && input.evmMessageSummary === null) ||
    ((flags.isBitcoinTransaction || flags.isBitcoinMessage) &&
      input.bitcoinSigningSummary === null) ||
    ((flags.isSolanaTransaction ||
      flags.isSolanaMessage ||
      flags.isNearTransaction ||
      flags.isNearMessage ||
      flags.isNearDelegateAction) &&
      input.nativeSigningSummary === null) ||
    (MULTI_ACCOUNT_CONNECT_ACTIONS.has(input.action) &&
      input.accountsLength > 0 &&
      input.selectedIdsLength === 0) ||
    (flags.isMultichainConnect &&
      (!Array.isArray(input.scopes) ||
        input.scopes.length === 0 ||
        !Object.values(input.selectedScopes).some(ids => ids.length > 0)))
  )
}
