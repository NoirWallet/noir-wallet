export const MULTI_ACCOUNT_CONNECT_ACTIONS = new Set([
  'connect',
  'evmConnect',
  'bitcoinConnect',
  'solanaConnect',
  'nearConnect'
])

const ZCASH_BOUND_ACTIONS = new Set([
  'connect',
  'sendTransaction',
  'signMessage',
  'shieldFunds',
  'shieldReceive',
  'shieldTransfer'
])

export type ApprovalActionFlags = {
  readonly isSend: boolean
  readonly isShield: boolean
  readonly isEvmConnect: boolean
  readonly isEvmNetwork: boolean
  readonly isEvmTransaction: boolean
  readonly isEvmPrivateTransfer: boolean
  readonly isEvmGasFunding: boolean
  readonly isEvmMessage: boolean
  readonly isBitcoinConnect: boolean
  readonly isBitcoinTransaction: boolean
  readonly isBitcoinMessage: boolean
  readonly isSolanaConnect: boolean
  readonly isSolanaTransaction: boolean
  readonly isSolanaMessage: boolean
  readonly isNearConnect: boolean
  readonly isNearTransaction: boolean
  readonly isNearMessage: boolean
  readonly isNearDelegateAction: boolean
  readonly isMultichainConnect: boolean
  readonly requiresZcashAccountReady: boolean
}

export function approvalActionFlags(action: string): ApprovalActionFlags {
  return {
    isSend: action === 'sendTransaction',
    isShield: action === 'shieldFunds',
    isEvmConnect: action === 'evmConnect',
    isEvmNetwork: action === 'evmNetwork',
    isEvmTransaction: action === 'evmTransaction',
    isEvmPrivateTransfer: action === 'evmPrivateTransfer',
    isEvmGasFunding: action === 'evmGasFunding',
    isEvmMessage: action === 'evmMessage',
    isBitcoinConnect: action === 'bitcoinConnect',
    isBitcoinTransaction: action === 'bitcoinTransaction',
    isBitcoinMessage: action === 'bitcoinMessage',
    isSolanaConnect: action === 'solanaConnect',
    isSolanaTransaction: action === 'solanaTransaction',
    isSolanaMessage: action === 'solanaMessage',
    isNearConnect: action === 'nearConnect',
    isNearTransaction: action === 'nearTransaction',
    isNearMessage: action === 'nearMessage',
    isNearDelegateAction: action === 'nearDelegateAction',
    isMultichainConnect: action === 'multichainConnect',
    requiresZcashAccountReady:
      action === 'connect' ||
      action === 'sendTransaction' ||
      action === 'signMessage' ||
      action === 'shieldFunds'
  }
}

export function isZcashBoundApprovalAction(action: string): boolean {
  return ZCASH_BOUND_ACTIONS.has(action)
}
