import { EVM_DAPP_RUNTIME_METHODS, type EvmDAppRuntimeMethod } from '@/core/dapp/eip1193'
import { parseDAppExecutionModeScope } from '@/core/dapp/dapp-execution-mode'
import {
  BITCOIN_DAPP_RUNTIME_METHODS,
  type BitcoinDAppRuntimeMethod
} from '@/core/dapp/bitcoin-provider'
import {
  NEAR_DAPP_RUNTIME_METHODS,
  SOLANA_DAPP_RUNTIME_METHODS,
  type NearDAppRuntimeMethod,
  type NativeTransferDAppRuntimeMethod,
  type SolanaDAppRuntimeMethod
} from '@/core/dapp/native-transfer-provider'
import { CAIP25_RUNTIME_METHODS, type Caip25RuntimeMethod } from '@/core/dapp/caip25'
import {
  SHIELD_DAPP_RUNTIME_METHODS,
  type ShieldDAppRuntimeMethod
} from '@/core/dapp/shield-provider'
import {
  RHEA_SWAP_CHAIN_CATALOG,
  parseRheaSwapQuoteRequest
} from '@/core/transactions/rhea-swap/rhea-swap-model'
import { isNymRouteGroup } from '@/core/nym/private-broadcast-protocol'
import { isNymTunnelStatusTime } from '@/core/nym/tunnel-status'
import { parseNearAccountId } from '@/core/chains/near/identifiers'
import { PRIVATE_KEY_IMPORT_MAX_CHARACTERS } from '@/core/keyring/application/private-key-import-detection'
import { parseRheaSwapTransactionBinding } from '@/core/transactions/domain'
import { isZcashOperationAnalyticsContext } from './analytics/operations'
import { isDiagnosticContextId } from './logger'
import type { ZcashTransactionContext } from '@/core/worker/types'
import { parseSelectedNetworkFamilies } from '@/core/wallet/account-network-selection'
import { parseEvmFeeSelection } from '@/infrastructure/chains/evm/evm-fee-tier'
import { isBalanceChannel } from '@/store/balance/updates'

export interface RuntimeMessageSenderLike {
  readonly id?: string
  readonly origin?: string
  readonly url?: string
  readonly documentUrl?: string
  readonly frameId?: number
  readonly tab?: {
    readonly id?: number
    readonly url?: string
    readonly windowId?: number
  }
}

export type OwnExtensionSenderContext = 'service-worker' | 'offscreen-document' | 'extension-page'

export const ZCASH_DAPP_RUNTIME_METHODS = Object.freeze([
  'zcash_getAccounts',
  'zcash_requestAccounts',
  'zcash_getBalance',
  'zcash_getMaxTransfer',
  'zcash_getPublicKey',
  'zcash_getAddresses',
  'zcash_sendTransaction',
  'zcash_signMessage',
  'zcash_exportViewingKey',
  'zcash_shieldFunds',
  'zcash_switchNetwork',
  'zcash_checkLendingMcaAccount',
  'zcash_disconnect'
] as const)

export const DAPP_RUNTIME_METHODS = Object.freeze([
  ...ZCASH_DAPP_RUNTIME_METHODS,
  ...EVM_DAPP_RUNTIME_METHODS,
  ...BITCOIN_DAPP_RUNTIME_METHODS,
  ...SOLANA_DAPP_RUNTIME_METHODS,
  ...NEAR_DAPP_RUNTIME_METHODS,
  ...CAIP25_RUNTIME_METHODS,
  ...SHIELD_DAPP_RUNTIME_METHODS
] as const)

export type ZcashDAppRuntimeMethod = (typeof ZCASH_DAPP_RUNTIME_METHODS)[number]
export type DAppRuntimeMethod =
  | ZcashDAppRuntimeMethod
  | EvmDAppRuntimeMethod
  | BitcoinDAppRuntimeMethod
  | NativeTransferDAppRuntimeMethod
  | SolanaDAppRuntimeMethod
  | NearDAppRuntimeMethod
  | Caip25RuntimeMethod
  | ShieldDAppRuntimeMethod

export interface DAppRuntimeRequestMessage {
  readonly type: 'dapp/request'
  readonly requestId: string
  readonly chainId: 'zcash' | 'evm' | 'bitcoin' | 'solana' | 'near' | 'multichain' | 'shield'
  readonly siteMetadata?: {
    readonly faviconUrl: string
  }
  readonly request: {
    readonly method: DAppRuntimeMethod
    readonly params?: readonly unknown[] | Readonly<Record<string, unknown>>
  }
}

export interface WorkerRpcRuntimeMessage {
  readonly type: 'platform/worker/rpc'
  readonly method: string
  readonly payload: Readonly<Record<string, unknown>>
}

export interface KeyringWorkerRpcRuntimeMessage {
  readonly type: 'platform/keyring/rpc'
  readonly method: string
  readonly payload: Readonly<Record<string, unknown>>
  readonly transactionContext?: ZcashTransactionContext
}

export interface NoirRuntimeEventMessage {
  readonly type: 'dapp/event'
  readonly chainId: 'zcash' | 'evm' | 'bitcoin' | 'solana' | 'near' | 'multichain'
  readonly eventName:
    | 'accountsChanged'
    | 'accountCapabilitiesChanged'
    | 'chainChanged'
    | 'networkChanged'
    | 'connect'
    | 'disconnect'
    | 'wallet_sessionChanged'
  readonly data: unknown
}

export interface DAppApprovalResultMessage {
  readonly type: 'dapp/approval-result'
  readonly requestId: string
  readonly success: boolean
  readonly marginalFeeZats?: number
  readonly feeQuoteId?: string
  readonly feeTier?: 'standard' | 'fast'
  readonly feeZats?: number
  readonly selectedIds?: readonly string[]
  readonly selectedScopes?: Readonly<Record<string, readonly string[]>>
  readonly transferPrivacyRevision?: number
}

export type HardwareSignResultMessage =
  | {
      readonly type: 'hardware/sign-result'
      readonly requestId: string
      readonly success: true
      readonly txHash: string
    }
  | {
      readonly type: 'hardware/sign-result'
      readonly requestId: string
      readonly success: false
      readonly error?: string
    }

type CopyLimits = {
  readonly maxDepth: number
  readonly maxNodes: number
  readonly maxStringBytes: number
}

type CopyState = {
  nodes: number
  stringBytes: number
}

type RuntimeFieldValidator = (value: unknown) => boolean

type RuntimeMessageSchema = {
  readonly required?: Readonly<Record<string, RuntimeFieldValidator>>
  readonly optional?: Readonly<Record<string, RuntimeFieldValidator>>
}

const DAPP_LIMITS: CopyLimits = {
  maxDepth: 16,
  maxNodes: 4_096,
  maxStringBytes: 256 * 1024
}

const WORKER_LIMITS: CopyLimits = {
  maxDepth: 32,
  maxNodes: 100_000,
  maxStringBytes: 8 * 1024 * 1024
}

const isBoolean: RuntimeFieldValidator = value => typeof value === 'boolean'
const isFiniteNumber: RuntimeFieldValidator = value =>
  typeof value === 'number' && Number.isFinite(value)
const isNullableNumber: RuntimeFieldValidator = value => value === null || isFiniteNumber(value)
const isShortString: RuntimeFieldValidator = value =>
  typeof value === 'string' && value.length > 0 && value.length <= 4_096
const isWalletBackupVerification: RuntimeFieldValidator = value => {
  if (!isRuntimeRecord(value) || !hasExactRuntimeKeys(value, ['wordIndices', 'words'])) return false
  const { wordIndices, words } = value
  return (
    Array.isArray(wordIndices) &&
    wordIndices.length === 2 &&
    wordIndices.every(index => Number.isInteger(index) && index >= 0 && index < 24) &&
    wordIndices[0] !== wordIndices[1] &&
    Array.isArray(words) &&
    words.length === 2 &&
    words.every(word => typeof word === 'string' && word.length > 0 && word.length <= 64)
  )
}
const isEvmAddress: RuntimeFieldValidator = value =>
  typeof value === 'string' && /^0x[0-9a-fA-F]{40}$/.test(value)
const isNativeZecNearIntentsQuoteId: RuntimeFieldValidator = value =>
  typeof value === 'string' && /^[a-zA-Z0-9:_-]{1,160}$/.test(value)
const isNativeZecNearIntentsSwapRequest: RuntimeFieldValidator = value => {
  if (!isRuntimeRecord(value)) return false
  const fields = [
    'network',
    'walletId',
    'accountId',
    'amountZats',
    'destination',
    'refundAddress',
    'slippageBps',
    ...(value.recipientType === undefined ? [] : ['recipientType']),
    ...(value.userAction === undefined ? [] : ['userAction']),
    ...(value.fundingSource === undefined ? [] : ['fundingSource']),
    ...(value.requestId === undefined ? [] : ['requestId'])
  ]
  if (!hasExactRuntimeKeys(value, fields) || !isRuntimeRecord(value.destination)) return false
  const destination = value.destination
  return (
    value.network === 'mainnet' &&
    isNativeZecNearIntentsQuoteId(value.walletId) &&
    isNativeZecNearIntentsQuoteId(value.accountId) &&
    typeof value.amountZats === 'string' &&
    /^[1-9][0-9]{0,77}$/.test(value.amountZats) &&
    (value.userAction === undefined ||
      (value.recipientType === 'CONFIDENTIAL_INTENTS' && value.userAction === 'swap')) &&
    hasExactRuntimeKeys(destination, [
      'chainId',
      'assetId',
      'protocolAssetId',
      ...(value.recipientType === 'CONFIDENTIAL_INTENTS' ? [] : ['recipient'])
    ]) &&
    [destination.chainId, destination.assetId, destination.protocolAssetId].every(
      field => typeof field === 'string' && field.length > 0 && field.length <= 256
    ) &&
    (value.recipientType === 'CONFIDENTIAL_INTENTS'
      ? destination.recipient === undefined &&
        (value.fundingSource === 'transparent' || value.fundingSource === 'shielded')
      : (value.recipientType === undefined || value.recipientType === 'DESTINATION_CHAIN') &&
        (value.fundingSource === undefined || value.fundingSource === 'shielded') &&
        typeof destination.recipient === 'string' &&
        destination.recipient.length > 0 &&
        destination.recipient.length <= 1024) &&
    typeof value.refundAddress === 'string' &&
    value.refundAddress.length > 0 &&
    value.refundAddress.length <= 512 &&
    typeof value.slippageBps === 'number' &&
    Number.isSafeInteger(value.slippageBps) &&
    value.slippageBps >= 0 &&
    value.slippageBps <= 10_000 &&
    (value.requestId === undefined || isNativeZecNearIntentsQuoteId(value.requestId))
  )
}
const isEvmWeiFeeCap: RuntimeFieldValidator = value =>
  typeof value === 'string' &&
  /^(?:0|[1-9][0-9]{0,77})$/.test(value) &&
  BigInt(value) <= (1n << 256n) - 1n
const isEvmChainId: RuntimeFieldValidator = value =>
  typeof value === 'string' && /^eip155:(0|[1-9][0-9]{0,19})$/.test(value)
const isBoundedString: RuntimeFieldValidator = value =>
  typeof value === 'string' && value.length <= 4_096
const isLegacyPasswordString: RuntimeFieldValidator = value =>
  typeof value === 'string' &&
  value.length > 0 &&
  new TextEncoder().encode(value).byteLength <= 1024 * 1024
const isNullableShortString: RuntimeFieldValidator = value => value === null || isShortString(value)
const isRecord: RuntimeFieldValidator = value => isRuntimeRecord(value)
const isArray: RuntimeFieldValidator = value => Array.isArray(value)
const isSelectedNetworkFamilies: RuntimeFieldValidator = value => {
  try {
    parseSelectedNetworkFamilies(value)
    return true
  } catch {
    return false
  }
}
const isChainIdArray: RuntimeFieldValidator = value =>
  Array.isArray(value) &&
  value.length > 0 &&
  value.length <= 64 &&
  value.every(
    chainId => typeof chainId === 'string' && /^[a-z0-9-]{3,16}:[A-Za-z0-9._-]{1,64}$/.test(chainId)
  ) &&
  new Set(value).size === value.length
const isPortfolioAction: RuntimeFieldValidator = value => value === 'read' || value === 'refresh'
const rheaSwapTokenListChainIds = new Set(
  RHEA_SWAP_CHAIN_CATALOG.map(chain => chain.tokenListChainId)
)
const isRheaSwapDirection: RuntimeFieldValidator = value =>
  value === 'from' || value === 'cross-chain-to'
const isRheaSwapTokenListChainIdArray: RuntimeFieldValidator = value =>
  Array.isArray(value) &&
  value.length > 0 &&
  value.length <= RHEA_SWAP_CHAIN_CATALOG.length &&
  value.every(
    chainId => Number.isSafeInteger(chainId) && rheaSwapTokenListChainIds.has(chainId as number)
  ) &&
  new Set(value).size === value.length
const isRheaSwapQuoteRequest: RuntimeFieldValidator = value => {
  try {
    parseRheaSwapQuoteRequest(value)
    return true
  } catch {
    return false
  }
}
const isRheaSwapQuoteHandle: RuntimeFieldValidator = value =>
  typeof value === 'string' && /^rhea-quote:[0-9A-Za-z:_-]{1,128}$/.test(value)
const isNearRuntimeAccountId: RuntimeFieldValidator = value => {
  try {
    parseNearAccountId(value)
    return true
  } catch {
    return false
  }
}
const isRheaSwapRouteIndex: RuntimeFieldValidator = value =>
  Number.isSafeInteger(value) && (value as number) >= 1 && (value as number) <= 12
const isRheaSwapSourceHash: RuntimeFieldValidator = value =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= 256 &&
  value.trim() === value &&
  !/[\u0000-\u001f\u007f-\u009f]/.test(value)
const isRheaSwapBinding: RuntimeFieldValidator = value => {
  try {
    parseRheaSwapTransactionBinding(value)
    return true
  } catch {
    return false
  }
}
const isNetworkFeeTier: RuntimeFieldValidator = value =>
  value === 'low' || value === 'standard' || value === 'fast'
const isEvmFeeSelection: RuntimeFieldValidator = value => {
  if (!isRuntimeRecord(value)) return false
  try {
    parseEvmFeeSelection(value)
    return true
  } catch {
    return false
  }
}
const isAssetMarketHistoryRange: RuntimeFieldValidator = value =>
  value === '1d' ||
  value === '1w' ||
  value === '1m' ||
  value === '3m' ||
  value === '1y' ||
  value === 'all'
const isNetworkMode: RuntimeFieldValidator = value => value === 'mainnet' || value === 'testnet'
const isDAppExecutionMode: RuntimeFieldValidator = value => value === 'main' || value === 'private'
const isDAppExecutionModeScope: RuntimeFieldValidator = value => {
  try {
    parseDAppExecutionModeScope(value)
    return true
  } catch {
    return false
  }
}
const isEvmPayloadFingerprint: RuntimeFieldValidator = value =>
  typeof value === 'string' && /^[0-9a-f]{64}$/.test(value)
const isShieldProvider: RuntimeFieldValidator = value =>
  value === 'near-confidential' || value === 'zcash-shield'
const isCanonicalBitcoinPsbtBase64: RuntimeFieldValidator = value =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= 2 * 1024 * 1024 &&
  value.length % 4 === 0 &&
  /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)
const isCanonicalKeystoneEvmSignatureBase64: RuntimeFieldValidator = value =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= 512 * 1024 &&
  value.length % 4 === 0 &&
  /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)
const isCanonicalHardwarePcztBase64: RuntimeFieldValidator = value =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= 3 * 1024 * 1024 &&
  value.length % 4 === 0 &&
  /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)
const isMnemonicWordCount: RuntimeFieldValidator = value => value === 12 || value === 24
const isSoftwareWalletProvisioningMode: RuntimeFieldValidator = value =>
  value === 'create' || value === 'import'
const isMnemonicPhrase: RuntimeFieldValidator = value =>
  typeof value === 'string' && value.length > 0 && new TextEncoder().encode(value).byteLength <= 512
const isPrivateKey: RuntimeFieldValidator = value =>
  typeof value === 'string' && value.length > 0 && value.length <= PRIVATE_KEY_IMPORT_MAX_CHARACTERS
const isNearAccessKeyScheme: RuntimeFieldValidator = value =>
  value === 'ed25519' || value === 'ml-dsa-65'
const isNearAccessKeySource: RuntimeFieldValidator = value =>
  value === 'wallet-seed' || value === 'draft'
const isNearAccessKeyAnswers: RuntimeFieldValidator = value =>
  Array.isArray(value) &&
  value.length === 2 &&
  value.every(answer => typeof answer === 'string' && answer.length > 0 && answer.length <= 64)
const isNearAccessKeyIndexes: RuntimeFieldValidator = value =>
  Array.isArray(value) &&
  value.length === 2 &&
  value.every(index => Number.isInteger(index) && index >= 0 && index <= 23) &&
  value[0] !== value[1]
const isPrivateKeyChainFamily: RuntimeFieldValidator = value =>
  value === 'eip155' || value === 'bip122' || value === 'solana' || value === 'near'
const isBitcoinAddressType: RuntimeFieldValidator = value =>
  value === 'p2pkh' || value === 'p2sh-p2wpkh' || value === 'p2wpkh' || value === 'p2tr'
const isBirthdayHeight: RuntimeFieldValidator = value =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
const isPositiveBirthdayHeight: RuntimeFieldValidator = value =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0
const isFundingSource: RuntimeFieldValidator = value =>
  value === 'shielded' || value === 'transparent'
const isPositiveSafeInteger: RuntimeFieldValidator = value =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0
const isAccountReadyTimeout: RuntimeFieldValidator = value =>
  isPositiveSafeInteger(value) && (value as number) <= 60_000
const isLogLevel: RuntimeFieldValidator = value =>
  value === 'log' || value === 'info' || value === 'warn' || value === 'error'
const isForwardWalletLogPayload: RuntimeFieldValidator = value =>
  isRuntimeRecord(value) &&
  hasExactRuntimeKeys(value, ['level', 'walletId', 'message']) &&
  isLogLevel(value.level) &&
  isShortString(value.walletId) &&
  isShortString(value.message)
const isDiagnosticLogDraft: RuntimeFieldValidator = value =>
  isRuntimeRecord(value) &&
  hasExactRuntimeKeys(value, [
    'source',
    'level',
    'message',
    'timestamp',
    'sequence',
    ...(Object.prototype.hasOwnProperty.call(value, 'contextId') ? ['contextId'] : [])
  ]) &&
  (value.contextId === undefined || isDiagnosticContextId(value.contextId)) &&
  (value.source === 'background' ||
    value.source === 'popup' ||
    value.source === 'offscreen' ||
    value.source === 'worker') &&
  (value.level === 'debug' ||
    value.level === 'info' ||
    value.level === 'warn' ||
    value.level === 'error') &&
  isShortString(value.message) &&
  isFiniteNumber(value.timestamp) &&
  Number.isSafeInteger(value.sequence) &&
  (value.sequence as number) >= 0

const TRUSTED_RUNTIME_SCHEMAS: Readonly<Record<string, RuntimeMessageSchema>> = Object.freeze({
  'account/assets/updated||': {
    required: {
      walletId: isShortString,
      accountId: isShortString,
      network: isNetworkMode,
      channel: isBalanceChannel,
      epoch: value => isFiniteNumber(value) && Number(value) >= 0,
      revision: isPositiveSafeInteger
    }
  },
  'network/sync|progress|': {
    optional: {
      network: isNetworkMode,
      walletId: isShortString,
      accountId: isShortString,
      isSyncing: isBoolean,
      syncProgress: isFiniteNumber,
      currentHeight: isFiniteNumber,
      latestHeight: isFiniteNumber,
      balance: isRecord,
      etaMs: isNullableNumber,
      syncReason: isNullableShortString
    }
  },
  'platform/log|worker|': {
    required: { level: isLogLevel, message: isShortString },
    optional: { walletId: isShortString }
  },
  'platform/log|forward|': { required: { payload: isForwardWalletLogPayload } },
  'platform/diagnostic-log|append|': {
    required: { entry: isDiagnosticLogDraft },
    optional: { walletId: isShortString, accountId: isShortString }
  },
  'platform/diagnostic-log|export|': {},
  'platform/analytics|event|': {
    required: { name: isShortString },
    optional: {
      options: isRecord,
      timestamp: isFiniteNumber,
      engagementTimeMsec: value =>
        isFiniteNumber(value) && Number(value) >= 0 && Number(value) <= 3_600_000
    }
  },
  'platform/analytics|page-view|': {
    required: { page: isShortString },
    optional: {
      timestamp: isFiniteNumber,
      engagementTimeMsec: value =>
        isFiniteNumber(value) && Number(value) >= 0 && Number(value) <= 3_600_000
    }
  },
  'wallet/unlock||': { required: { password: isLegacyPasswordString } },
  'credentials/password|change|': {
    required: { currentPassword: isLegacyPasswordString, newPassword: isShortString }
  },
  'dapp/connections|list|': {},
  'dapp/connections|current-tab|': {},
  'dapp/connections|networks|evm': {},
  'dapp/connections|network|evm': {
    required: {
      chainId: value => typeof value === 'string' && /^eip155:[1-9][0-9]*$/.test(value),
      selectionContext: value =>
        isRuntimeRecord(value) &&
        hasExactRuntimeKeys(value, [
          'origin',
          'walletId',
          'accountId',
          'networkMode',
          'activeChainId',
          'authorizationRevision',
          'authorizationSnapshot',
          'unlockEpoch',
          'runtimeKey'
        ]) &&
        isShortString(value.origin) &&
        isShortString(value.walletId) &&
        isShortString(value.accountId) &&
        (value.networkMode === 'mainnet' || value.networkMode === 'testnet') &&
        typeof value.activeChainId === 'string' &&
        /^eip155:[1-9][0-9]*$/.test(value.activeChainId) &&
        Number.isSafeInteger(value.authorizationRevision) &&
        Number(value.authorizationRevision) >= 0 &&
        isBoundedString(value.authorizationSnapshot) &&
        isShortString(value.unlockEpoch) &&
        isShortString(value.runtimeKey)
    }
  },
  'dapp/connections|execution-mode|': {},
  'dapp/connections|incognito|': { required: { scope: isDAppExecutionModeScope } },
  'dapp/connections|incognito-complete|': {
    required: { scope: isDAppExecutionModeScope, confirmPrivateSetup: value => value === true }
  },
  'dapp/connections|set-execution-mode|': {
    required: { mode: isDAppExecutionMode },
    optional: { confirmPrivateSetup: isBoolean, confirmAffectedOperations: isBoolean }
  },
  'dapp/connections|connect|': { required: { origin: isShortString } },
  'dapp/connections|disconnect|': { required: { origin: isShortString } },
  'wallet/created||': { required: { password: isLegacyPasswordString } },
  'credentials/software|primary-mnemonic|': {
    required: { wordCount: isMnemonicWordCount, password: isLegacyPasswordString }
  },
  'credentials/software|provision-primary|': {
    required: {
      mode: isSoftwareWalletProvisioningMode,
      mnemonic: isMnemonicPhrase,
      password: isLegacyPasswordString,
      accountName: isShortString
    },
    optional: {
      birthdayHeight: isBirthdayHeight,
      selectedNetworkFamilies: isSelectedNetworkFamilies
    }
  },
  'credentials/software|add-mnemonic|': { required: { wordCount: isMnemonicWordCount } },
  'credentials/software|add|': {
    required: {
      mode: isSoftwareWalletProvisioningMode,
      mnemonic: isMnemonicPhrase,
      accountName: isShortString
    },
    optional: {
      birthdayHeight: isBirthdayHeight,
      selectedNetworkFamilies: isSelectedNetworkFamilies
    }
  },
  'credentials/software|preview|': {
    required: { mnemonic: isMnemonicPhrase, selectedNetworkFamilies: isSelectedNetworkFamilies }
  },
  'credentials/private-key|preview|': {
    required: {
      privateKey: isPrivateKey,
      chainFamily: isPrivateKeyChainFamily
    }
  },
  'credentials/private-key|import|': {
    required: {
      privateKey: isPrivateKey,
      chainFamily: isPrivateKeyChainFamily,
      displayName: isShortString
    }
  },
  'credentials/private-key|export|': {
    required: {
      walletId: isShortString,
      accountId: isShortString,
      chainId: isShortString,
      password: isLegacyPasswordString
    },
    optional: { bitcoinAddressType: isBitcoinAddressType }
  },
  'credentials/reveal|viewing-key|': {
    required: {
      walletId: isShortString,
      accountId: isShortString,
      password: isLegacyPasswordString
    }
  },
  'network/wallet|resync|zcash': {
    required: {
      walletId: isShortString,
      accountId: isShortString,
      birthdayHeight: isPositiveBirthdayHeight
    }
  },
  'credentials/reveal|seed-phrase|': {
    required: { password: isLegacyPasswordString },
    optional: { walletId: isShortString }
  },
  'network/wallet|block-by-time|zcash': { required: { timestamp: isFiniteNumber } },
  'network/wallet|block-time|zcash': { required: { height: isBirthdayHeight } },
  'network/wallet|birthday|zcash': {
    required: { walletId: isShortString, accountId: isShortString }
  },
  'network/wallet|fee-quote|zcash': {},
  'network/wallet|estimate-fee|zcash': {
    required: {
      to: isShortString,
      amount: isShortString,
      marginalFeeZats: isPositiveSafeInteger,
      fundingSource: isFundingSource
    },
    optional: { memo: isBoundedString, debugRequestId: isShortString, feeQuoteId: isShortString }
  },
  'network/wallet|estimate-max|zcash': {
    required: {
      to: isShortString,
      marginalFeeZats: isPositiveSafeInteger,
      fundingSource: isFundingSource
    },
    optional: { memo: isBoundedString, debugRequestId: isShortString, feeQuoteId: isShortString }
  },
  'network/wallet|estimate-shield-fee|zcash': {
    required: { marginalFeeZats: isPositiveSafeInteger },
    optional: { feeQuoteId: isShortString }
  },
  'network/wallet|wait-ready|zcash': { required: { timeoutMs: isAccountReadyTimeout } },
  'hardware/provisioning|keystone|': {
    required: { credential: isRecord, displayName: isShortString },
    optional: { password: isLegacyPasswordString, birthdayHeight: isBirthdayHeight }
  },
  'hardware/provisioning|ledger|': {
    required: { credential: isRecord, displayName: isShortString },
    optional: {
      password: isLegacyPasswordString,
      birthdayHeight: isBirthdayHeight,
      existingKeyDomainId: isShortString,
      anchorProof: isRecord
    }
  },
  'hardware/ledger-connect|credential|': { required: { walletId: isShortString } },
  'hardware/ledger-sign|get|': { required: { requestId: isShortString } },
  'hardware/ledger-sign|submit|': { required: { requestId: isShortString, response: isRecord } },
  'hardware/ledger-sign|cancel|': { required: { requestId: isShortString } },
  'hardware/vendor|transfer|': {
    required: {
      transactionId: isShortString,
      family: value => value === 'evm' || value === 'bitcoin'
    }
  },
  'wallet/state||': {},
  'wallet/auto-lock||': {},
  'wallet/initialization||': {},
  'network/settings|mode|': {},
  'network/privacy|options|': { required: { network: isNetworkMode } },
  'network/privacy|enabled|': {},
  'network/privacy|set-enabled|': { required: { enabled: isBoolean } },
  'network/privacy|nym-enabled|': {},
  'network/privacy|set-nym|': { required: { enabled: isBoolean } },
  'network/privacy|nym-route|': { required: { group: isNymRouteGroup, enabled: isBoolean } },
  'network/privacy|prewarm|': {},
  'network/privacy|tunnel-status|': {
    required: { connectingSince: isNymTunnelStatusTime, failedAt: isNymTunnelStatusTime }
  },
  'network/privacy|node-status|': { optional: { refresh: isBoolean } },
  'network/privacy|select-node|': { required: { endpointId: isNullableShortString } },
  'network/privacy|add-node|': {
    required: { label: isBoundedString, url: isShortString }
  },
  'network/privacy|remove-node|': { required: { endpointId: isShortString } },
  'platform/display-mode|get|': {},
  'platform/display-mode|set|': { required: { sidePanelMode: isBoolean } },
  'network/settings|switch-mode|': { required: { networkMode: isNetworkMode } },
  'activity/clear||evm': {
    required: {
      networkMode: isNetworkMode,
      chainId: isEvmChainId,
      walletId: isShortString,
      accountId: isShortString
    }
  },
  'activity/read||': {
    optional: {
      action: isPortfolioAction,
      executionMode: value => value === 'all' || isDAppExecutionMode(value),
      chainIds: isChainIdArray,
      protocolProvider: value => value === 'Confidential Intents',
      historyPageCount: value =>
        typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 && value <= 10
    }
  },
  'activity/read/bitcoin||': { optional: { action: isPortfolioAction } },
  'bitcoin/identity||': {},
  'price/refresh||': {
    required: { network: value => value === 'mainnet' || value === 'testnet' },
    optional: {
      assetId: isShortString,
      swapTokenDecimals: value =>
        typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 255
    }
  },
  'token/icon||': {
    required: {
      identity: value =>
        typeof value === 'string' && /^eip155:[1-9][0-9]*\/erc20:0x[0-9a-f]{40}$/.test(value)
    }
  },
  'swap/rhea-tokens||': {
    required: {
      direction: isRheaSwapDirection,
      tokenListChainIds: isRheaSwapTokenListChainIdArray
    },
    optional: { refresh: isBoolean }
  },
  'swap/quote|rhea|': {
    required: { request: isRheaSwapQuoteRequest },
    optional: {
      purpose: (value: unknown) =>
        value === 'wallet-swap' ||
        value === 'public-cross-chain-send' ||
        value === 'confidential-funding' ||
        value === 'private-swap' ||
        value === 'private-transfer' ||
        value === 'private-cross-chain-send' ||
        value === 'private-cross-chain-withdraw' ||
        value === 'public-private-move' ||
        value === 'public-private-send',
      zcashFundingSource: (value: unknown) => value === 'transparent' || value === 'shielded'
    }
  },
  'swap/quote|best|': {
    required: { request: isRheaSwapQuoteRequest },
    optional: {
      zcashFundingSource: (value: unknown) => value === 'transparent' || value === 'shielded',
      nearIntents: isNativeZecNearIntentsSwapRequest
    }
  },
  'swap/quote|select|': {
    required: { quoteHandle: isRheaSwapQuoteHandle, routeIndex: isRheaSwapRouteIndex }
  },
  'swap/quote|prepare|': { required: { quoteHandle: isRheaSwapQuoteHandle } },
  'swap/evm|plan|': { required: { quoteHandle: isRheaSwapQuoteHandle } },
  'swap/signature|plan|evm': { required: { quoteHandle: isRheaSwapQuoteHandle } },
  'swap/signature|prepare|evm': {
    required: { quoteHandle: isRheaSwapQuoteHandle, binding: isRheaSwapBinding },
    optional: { executionMode: value => value === 'main' || value === 'private' }
  },
  'swap/signature|confirm|evm': {
    required: { quoteHandle: isRheaSwapQuoteHandle, payloadFingerprint: isEvmPayloadFingerprint }
  },
  'swap/signature|cancel|evm': { required: { quoteHandle: isRheaSwapQuoteHandle } },
  'swap/solana|prepare|': {
    required: { quoteHandle: isRheaSwapQuoteHandle, binding: isRheaSwapBinding }
  },
  'swap/solana|confirm|': {
    required: { quoteHandle: isRheaSwapQuoteHandle, payloadFingerprint: isEvmPayloadFingerprint }
  },
  'swap/solana|cancel|': { required: { quoteHandle: isRheaSwapQuoteHandle } },
  'swap/near|prepare|': {
    required: { quoteHandle: isRheaSwapQuoteHandle, binding: isRheaSwapBinding }
  },
  'swap/near|native-hold|': {
    required: { quoteHandle: isRheaSwapQuoteHandle, sender: isNearRuntimeAccountId }
  },
  'swap/near|network-fee|': {
    required: { quoteHandle: isRheaSwapQuoteHandle, sender: isNearRuntimeAccountId }
  },
  'swap/near|confirm|': {
    required: { quoteHandle: isRheaSwapQuoteHandle, payloadFingerprint: isEvmPayloadFingerprint }
  },
  'swap/near|cancel|': { required: { quoteHandle: isRheaSwapQuoteHandle } },
  'swap/submission|record|': {
    required: { quoteHandle: isRheaSwapQuoteHandle, sourceHash: isRheaSwapSourceHash }
  },
  'swap/submission|report|': { required: { quoteHandle: isRheaSwapQuoteHandle } },
  'swap/submission|status|': { required: { quoteHandle: isRheaSwapQuoteHandle } },
  'swap/submission|monitor|': { required: { transaction: isRecord } },
  'swap/submission|discard|': { required: { quoteHandle: isRheaSwapQuoteHandle } },
  'shield/native-zec|prepare|': { required: { request: isNativeZecNearIntentsSwapRequest } },
  'shield/native-zec|get|': { required: { quoteId: isNativeZecNearIntentsQuoteId } },
  'shield/native-zec|status|': { required: { quoteId: isNativeZecNearIntentsQuoteId } },
  'shield/native-zec|cancel|': { required: { quoteId: isNativeZecNearIntentsQuoteId } },
  'shield/account|balances|': {
    required: { provider: isShieldProvider, scope: isRecord },
    optional: { force: isBoolean }
  },
  'shield/account|receive-targets|': { required: { provider: isShieldProvider, scope: isRecord } },
  'shield/funding|estimate|': {
    required: { provider: isShieldProvider, request: isRecord },
    optional: { intent: isRecord, clusterFeeOnly: isBoolean }
  },
  'shield/funding|prepare|': {
    required: { provider: isShieldProvider },
    optional: { intent: isRecord, request: isRecord, execution: isRecord }
  },
  'shield/account|confirm|': {
    required: {
      provider: isShieldProvider,
      reviewId: isShortString,
      payloadFingerprint: isEvmPayloadFingerprint
    },
    optional: { planId: isShortString }
  },
  'shield/account|operation|': {
    required: { provider: isShieldProvider },
    optional: { operationId: isShortString, planId: isShortString }
  },
  'shield/account|cancel|': {
    required: { provider: isShieldProvider, planId: isShortString },
    optional: { operationId: isShortString }
  },
  'shield/funding|extension|': {
    required: { provider: isShieldProvider, method: isShortString, params: isRecord }
  },
  'assets/market/history||': {
    required: {
      assetId: isShortString,
      range: isAssetMarketHistoryRange,
      action: isPortfolioAction
    }
  },
  'receive/targets||': {
    required: { walletId: isShortString, accountId: isShortString }
  },
  'network/list||': { optional: { deriveMissingAddresses: isBoolean } },
  'account/bitcoin-balances||': {},
  'bitcoin/address-type||': {
    required: {
      walletId: isShortString,
      accountId: isShortString,
      addressType: isBitcoinAddressType
    }
  },
  'network/settings|endpoints|': {},
  'network/settings|apply|': {
    required: { settings: isRecord },
    optional: { expectedSettings: isRecord }
  },
  'network/settings|save-custom|': {
    required: { network: isRecord },
    optional: { expectedNetwork: isRecord }
  },
  'network/settings|remove-custom|': { required: { network: isRecord } },
  'network/settings|select-chain|': { required: { chainId: isShortString } },
  'account/user||': {},
  'account/assets/managed||': {},
  'account/assets/inspect||': {
    required: { chainId: isShortString, contractAddress: isShortString }
  },
  'account/assets/add||': { required: { candidate: isRecord } },
  'account/assets/enable-intents||': {
    required: { assets: isArray, show: isBoolean }
  },
  'account/assets/remove||': { required: { assetId: isShortString } },
  'account/assets/hidden||': { required: { assetId: isShortString, hidden: isBoolean } },
  'swap/refresh-assets||': { optional: { force: isBoolean } },
  'swap/tokens||': {},
  'account/assets||': {
    required: { action: isPortfolioAction },
    optional: {
      channel: value => value === 'confidential',
      authorize: isBoolean,
      forceDiscovery: isBoolean,
      waitForTokenDiscovery: isBoolean,
      refreshConfidential: isBoolean,
      automatic: isBoolean,
      chainIds: isChainIdArray,
      detailAssetId: isShortString,
      expectedWalletId: isShortString,
      expectedAccountId: isShortString
    }
  },
  'account||': { required: { action: isPortfolioAction } },
  'network/transfer|confirmation|evm': {
    required: {
      chainId: isShortString,
      maxFeePerGasWei: isEvmWeiFeeCap,
      maxPriorityFeePerGasWei: isEvmWeiFeeCap
    }
  },
  'network/transfer|allowance|evm': {
    required: {
      chainId: isShortString,
      token: isEvmAddress,
      spender: isEvmAddress,
      expectedOwner: isEvmAddress
    },
    optional: { executionMode: value => value === 'main' || value === 'private' }
  },
  'network/transfer|prepare|evm': {
    required: { intent: isRecord },
    optional: {
      nearIntentsBinding: isRecord,
      rheaSwapBinding: isRecord,
      feeTier: isNetworkFeeTier,
      feeSelection: isEvmFeeSelection,
      executionMode: value => value === 'main' || value === 'private',
      debugRequestId: isShortString
    }
  },
  'network/transfer|estimate-fee|evm': {
    required: { intent: isRecord },
    optional: {
      feeSelection: isEvmFeeSelection,
      executionMode: value => value === 'main' || value === 'private'
    }
  },
  'network/transfer|estimate-contract-fee|evm': {
    required: { intent: isRecord },
    optional: {
      feeSelection: isEvmFeeSelection,
      executionMode: value => value === 'main' || value === 'private'
    }
  },
  'network/transfer|prepare-contract|evm': {
    required: { intent: isRecord },
    optional: {
      rheaSwapBinding: isRecord,
      feeTier: isNetworkFeeTier,
      feeSelection: isEvmFeeSelection,
      executionMode: value => value === 'main' || value === 'private',
      debugRequestId: isShortString
    }
  },
  'network/transfer|cancel|evm': {
    required: { chainId: isShortString, originalTransactionId: isShortString },
    optional: {
      executionMode: value => value === 'main' || value === 'private',
      feeSelection: isEvmFeeSelection
    }
  },
  'network/transfer|speed-up|evm': {
    required: { chainId: isShortString, originalTransactionId: isShortString },
    optional: {
      executionMode: value => value === 'main' || value === 'private',
      feeSelection: isEvmFeeSelection
    }
  },
  'network/transfer|estimate-replacement-fee|evm': {
    required: {
      chainId: isShortString,
      originalTransactionId: isShortString,
      replacement: value => value === 'cancel' || value === 'speed-up',
      feeSelection: isEvmFeeSelection
    },
    optional: { executionMode: value => value === 'main' || value === 'private' }
  },
  'network/transfer|estimate-nonce-fee|evm': {
    required: { chainId: isShortString, feeSelection: isEvmFeeSelection },
    optional: { executionMode: value => value === 'main' || value === 'private' }
  },
  'network/transfer|nonce|evm': {
    required: { chainId: isShortString },
    optional: { executionMode: value => value === 'main' || value === 'private' }
  },
  'network/transfer|prepare-nonce|evm': {
    required: { chainId: isShortString },
    optional: {
      executionMode: value => value === 'main' || value === 'private',
      feeSelection: isEvmFeeSelection
    }
  },
  'network/transfer|pending|evm': { required: { transactionId: isShortString } },
  'network/transfer|approve|evm': {
    required: { transactionId: isShortString, payloadFingerprint: isEvmPayloadFingerprint }
  },
  'network/transfer|keystone-sign|evm': { required: { transactionId: isShortString } },
  'network/transfer|keystone-submit|evm': {
    required: {
      transactionId: isShortString,
      payloadFingerprint: isEvmPayloadFingerprint,
      signatureCborBase64: value =>
        isCanonicalKeystoneEvmSignatureBase64(value) ||
        (typeof value === 'string' && /^0x[0-9a-fA-F]{130}$/.test(value))
    }
  },
  'network/transfer|reject|evm': { required: { transactionId: isShortString } },
  'network/transfer|resume|evm': { required: { transactionId: isShortString } },
  'network/transfer|prepare|solana': {
    required: { intent: isRecord },
    optional: { nearIntentsBinding: isRecord }
  },
  'network/transfer|pending|solana': { required: { transactionId: isShortString } },
  'network/transfer|approve|solana': {
    required: { transactionId: isShortString, payloadFingerprint: isEvmPayloadFingerprint }
  },
  'network/transfer|reject|solana': { required: { transactionId: isShortString } },
  'network/transfer|resume|solana': { required: { transactionId: isShortString } },
  'network/transfer|prepare|near': {
    required: { intent: isRecord },
    optional: { nearIntentsBinding: isRecord }
  },
  'network/transfer|pending|near': { required: { transactionId: isShortString } },
  'network/transfer|approve|near': {
    required: { transactionId: isShortString, payloadFingerprint: isEvmPayloadFingerprint }
  },
  'network/transfer|reject|near': { required: { transactionId: isShortString } },
  'network/transfer|resume|near': { required: { transactionId: isShortString } },
  'network/named-account|check|near': {
    required: { walletId: isShortString, accountId: isShortString, nearAccountId: isShortString }
  },
  'network/named-account|create|near': {
    required: { walletId: isShortString, accountId: isShortString, nearAccountId: isShortString }
  },
  'network/named-account|status|near': {
    required: { walletId: isShortString, accountId: isShortString }
  },
  'network/named-account|abandon|near': {
    required: { walletId: isShortString, accountId: isShortString }
  },
  'network/access-key|list|near': {
    required: { walletId: isShortString, accountId: isShortString }
  },
  'network/access-key|draft-create|near': {
    required: { walletId: isShortString, accountId: isShortString, scheme: isNearAccessKeyScheme }
  },
  'network/access-key|draft-discard|near': {
    required: { walletId: isShortString, accountId: isShortString, draftId: isShortString }
  },
  'network/access-key|add|near': {
    required: {
      walletId: isShortString,
      accountId: isShortString,
      password: isLegacyPasswordString,
      source: isNearAccessKeySource
    },
    optional: {
      draftId: isShortString,
      answers: isNearAccessKeyAnswers,
      confirmIndexes: isNearAccessKeyIndexes
    }
  },
  'network/access-key|import|near': {
    required: {
      walletId: isShortString,
      accountId: isShortString,
      privateKey: isPrivateKey,
      password: isLegacyPasswordString
    }
  },
  'network/access-key|verify-password|near': {
    required: {
      walletId: isShortString,
      accountId: isShortString,
      password: isLegacyPasswordString
    }
  },
  'network/access-key|import-hardware|near': {
    required: {
      walletId: isShortString,
      accountId: isShortString,
      publicKey: isShortString,
      derivationPath: isShortString,
      password: isLegacyPasswordString
    }
  },
  'network/access-key|add-hardware|near': {
    required: {
      walletId: isShortString,
      accountId: isShortString,
      publicKey: isShortString,
      derivationPath: isShortString,
      password: isLegacyPasswordString
    }
  },
  'network/access-key|export|near': {
    required: {
      walletId: isShortString,
      accountId: isShortString,
      publicKey: isShortString,
      password: isLegacyPasswordString
    }
  },
  'network/access-key|export-phrase|near': {
    required: {
      walletId: isShortString,
      accountId: isShortString,
      publicKey: isShortString,
      password: isLegacyPasswordString
    }
  },
  'network/access-key|wallet-phrase|near': {
    required: { walletId: isShortString, accountId: isShortString }
  },
  'network/access-key|set-primary|near': {
    required: {
      walletId: isShortString,
      accountId: isShortString,
      publicKey: isShortString,
      password: isLegacyPasswordString
    }
  },
  'network/access-key|revoke|near': {
    required: {
      walletId: isShortString,
      accountId: isShortString,
      publicKey: isShortString,
      password: isLegacyPasswordString
    }
  },
  'network/access-key|op-status|near': {
    required: { walletId: isShortString, accountId: isShortString, opId: isShortString }
  },
  'network/transfer|prepare|bitcoin': {
    required: { intent: isRecord },
    optional: {
      nearIntentsBinding: isRecord,
      rheaSwapBinding: isRecord,
      feeTier: isNetworkFeeTier,
      bitcoinAddressType: isBitcoinAddressType
    }
  },
  'network/transfer|pending|bitcoin': { required: { transactionId: isShortString } },
  'network/transfer|approve|bitcoin': {
    required: { transactionId: isShortString, payloadFingerprint: isEvmPayloadFingerprint }
  },
  'network/transfer|keystone-sign|bitcoin': { required: { transactionId: isShortString } },
  'network/transfer|keystone-submit|bitcoin': {
    required: {
      transactionId: isShortString,
      payloadFingerprint: isEvmPayloadFingerprint,
      signedPsbtBase64: isCanonicalBitcoinPsbtBase64
    }
  },
  'network/transfer|reject|bitcoin': { required: { transactionId: isShortString } },
  'network/transfer|resume|bitcoin': { required: { transactionId: isShortString } },
  'account/inspect-zcash-history||': {
    required: { walletId: isShortString }
  },
  'account/add||': {
    required: { walletId: isShortString },
    optional: {
      accountName: isShortString,
      birthdayHeight: isPositiveBirthdayHeight,
      expectedDerivationIndex: isBirthdayHeight
    }
  },
  'network/selection||': {
    required: {
      walletId: isShortString,
      accountId: isShortString,
      families: isSelectedNetworkFamilies,
      chainIds: isChainIdArray
    },
    optional: { birthdayHeight: isPositiveBirthdayHeight }
  },
  'account/switch||': {
    required: { walletId: isShortString, accountId: isShortString }
  },
  'account/remove||': {
    required: { walletId: isShortString, accountId: isShortString },
    optional: { verification: isWalletBackupVerification }
  },
  'credentials/backup|word-indices|': {
    required: { walletId: isShortString }
  },
  'credentials/backup|confirm|': {
    required: { walletId: isShortString, verification: isWalletBackupVerification }
  },
  'account/rename||': {
    required: { walletId: isShortString, accountId: isShortString, displayName: isShortString }
  },
  'account/pin||': {
    required: { walletId: isShortString, accountId: isShortString, pinned: isBoolean }
  },
  'account/hide||': {
    required: { walletId: isShortString, accountId: isShortString, hidden: isBoolean }
  },
  'wallet/rename||': {
    required: { walletId: isShortString, displayName: isShortString }
  },
  'wallet/remove||': {
    required: { walletId: isShortString },
    optional: { verification: isWalletBackupVerification }
  },
  'wallet/reset||': {},
  'wallet/lock||': {},
  'account/switched||': {
    optional: { walletId: isShortString, accountId: isShortString }
  },
  'network/sync|rpc-changed|': { required: { preferences: isRecord } },
  'dapp/approvals|pending|': { required: { requestId: isShortString } },
  'dapp/approvals|estimate-fee|': {
    required: { requestId: isShortString },
    optional: {
      feeTier: value => value === 'standard' || value === 'fast',
      marginalFeeZats: isPositiveSafeInteger,
      feeQuoteId: isShortString
    }
  },
  'network/sync|state|': {
    optional: { walletId: isShortString, accountId: isShortString }
  },
  'network/sync|abort|': { optional: { walletId: isShortString } },
  'network/sync|start|': {},
  'network/sync|tx|': {
    required: {
      operation: isShortString,
      walletId: isShortString,
      accountId: isShortString,
      accountKey: isShortString,
      transactionId: isShortString
    },
    optional: {
      txType: isShortString,
      sendParams: isRecord,
      marginalFeeZats: isFiniteNumber,
      feeQuoteId: isShortString,
      feeTier: value => value === 'standard' || value === 'fast',
      monitorParams: isRecord,
      analytics: isZcashOperationAnalyticsContext
    }
  },
  'hardware/pczt|build|': {
    required: {
      requestId: isShortString,
      walletId: isShortString,
      accountId: isShortString,
      kind: isShortString
    },
    optional: {
      to: isShortString,
      amount: isShortString,
      memo: value => typeof value === 'string' && value.length <= 4_096,
      fundingSource: isFundingSource,
      maxTransfer: value => typeof value === 'boolean',
      marginalFeeZats: isFiniteNumber,
      feeQuoteId: isShortString
    }
  },
  'hardware/pczt|submit|': {
    required: {
      requestId: isShortString,
      transactionId: isShortString,
      signedPcztBase64: isCanonicalHardwarePcztBase64
    }
  },
  'hardware/pczt|ledger-signatures|': {
    required: { requestId: isShortString, transactionId: isShortString, signatures: isRecord }
  },
  'activity/monitor|start|': { required: { swap: isRecord } },
  'activity/monitor|stop|': { required: { depositAddress: isShortString } },
  'activity/monitor|zcash-start|': { required: { tx: isRecord } },
  'activity/monitor|recheck|': { optional: { accountKey: isShortString } },
  'activity/monitor|recheck-fast|': {
    optional: { family: value => value === 'evm' }
  },
  'activity/record|history|': {
    required: { walletId: isShortString, accountId: isShortString }
  },
  'activity/record|add|': {
    required: { accountKey: isShortString, transaction: isRecord }
  },
  'activity/record|update|': {
    required: {
      accountKey: isShortString,
      transactionId: isShortString,
      updates: isRecord
    }
  },
  'activity/record|mark-notified|': {
    required: {
      accountKey: isShortString,
      transactionId: isShortString,
      status: value => value === 'success' || value === 'failed'
    }
  }
})

const TRUSTED_RUNTIME_CONTEXTS: Readonly<Record<string, readonly OwnExtensionSenderContext[]>> =
  Object.freeze({
    'account/assets/updated||': ['service-worker'],
    'network/sync|progress|': ['extension-page'],
    'platform/log|worker|': ['offscreen-document'],
    'platform/log|forward|': ['offscreen-document'],
    'platform/diagnostic-log|append|': ['extension-page', 'offscreen-document'],
    'platform/diagnostic-log|export|': ['extension-page'],
    'platform/analytics|event|': ['extension-page'],
    'platform/analytics|page-view|': ['extension-page'],
    'wallet/unlock||': ['extension-page'],
    'credentials/password|change|': ['extension-page'],
    'dapp/connections|list|': ['extension-page'],
    'dapp/connections|current-tab|': ['extension-page'],
    'dapp/connections|networks|evm': ['extension-page'],
    'dapp/connections|network|evm': ['extension-page'],
    'dapp/connections|connect|': ['extension-page'],
    'dapp/connections|disconnect|': ['extension-page'],
    'wallet/created||': ['extension-page'],
    'credentials/software|primary-mnemonic|': ['extension-page'],
    'credentials/software|provision-primary|': ['extension-page'],
    'credentials/software|add-mnemonic|': ['extension-page'],
    'credentials/software|add|': ['extension-page'],
    'credentials/software|preview|': ['extension-page'],
    'credentials/private-key|preview|': ['extension-page'],
    'credentials/private-key|import|': ['extension-page'],
    'credentials/private-key|export|': ['extension-page'],
    'credentials/reveal|viewing-key|': ['extension-page'],
    'network/wallet|resync|zcash': ['extension-page'],
    'credentials/reveal|seed-phrase|': ['extension-page'],
    'network/wallet|block-by-time|zcash': ['extension-page'],
    'network/wallet|block-time|zcash': ['extension-page'],
    'network/wallet|birthday|zcash': ['extension-page'],
    'network/wallet|fee-quote|zcash': ['extension-page'],
    'network/wallet|estimate-fee|zcash': ['extension-page'],
    'network/wallet|estimate-max|zcash': ['extension-page'],
    'network/wallet|estimate-shield-fee|zcash': ['extension-page'],
    'network/wallet|wait-ready|zcash': ['extension-page'],
    'hardware/provisioning|keystone|': ['extension-page'],
    'hardware/provisioning|ledger|': ['extension-page'],
    'hardware/ledger-connect|credential|': ['extension-page'],
    'hardware/ledger-sign|get|': ['extension-page'],
    'hardware/ledger-sign|submit|': ['extension-page'],
    'hardware/ledger-sign|cancel|': ['extension-page'],
    'hardware/vendor|transfer|': ['extension-page'],
    'wallet/state||': ['extension-page'],
    'wallet/auto-lock||': ['extension-page'],
    'wallet/initialization||': ['extension-page'],
    'network/settings|mode|': ['extension-page'],
    'network/privacy|options|': ['offscreen-document'],
    'network/privacy|enabled|': ['extension-page'],
    'network/privacy|set-enabled|': ['extension-page'],
    'network/privacy|nym-enabled|': ['extension-page', 'offscreen-document'],
    'network/privacy|set-nym|': ['extension-page'],
    'network/privacy|nym-route|': ['extension-page'],
    'network/privacy|prewarm|': ['offscreen-document'],
    'network/privacy|tunnel-status|': ['offscreen-document'],
    'network/privacy|node-status|': ['extension-page'],
    'network/privacy|select-node|': ['extension-page'],
    'network/privacy|add-node|': ['extension-page'],
    'network/privacy|remove-node|': ['extension-page'],
    'platform/display-mode|get|': ['extension-page'],
    'platform/display-mode|set|': ['extension-page'],
    'dapp/connections|execution-mode|': ['extension-page'],
    'dapp/connections|incognito|': ['extension-page'],
    'dapp/connections|incognito-complete|': ['extension-page'],
    'dapp/connections|set-execution-mode|': ['extension-page'],
    'network/settings|switch-mode|': ['extension-page'],
    'activity/clear||evm': ['extension-page'],
    'activity/read||': ['extension-page'],
    'activity/read/bitcoin||': ['extension-page'],
    'bitcoin/identity||': ['extension-page'],
    'price/refresh||': ['extension-page'],
    'token/icon||': ['extension-page'],
    'swap/rhea-tokens||': ['extension-page'],
    'swap/quote|rhea|': ['extension-page'],
    'swap/quote|best|': ['extension-page'],
    'swap/quote|select|': ['extension-page'],
    'swap/quote|prepare|': ['extension-page'],
    'swap/evm|plan|': ['extension-page'],
    'swap/signature|plan|evm': ['extension-page'],
    'swap/signature|prepare|evm': ['extension-page'],
    'swap/signature|confirm|evm': ['extension-page'],
    'swap/signature|cancel|evm': ['extension-page'],
    'swap/solana|prepare|': ['extension-page'],
    'swap/solana|confirm|': ['extension-page'],
    'swap/solana|cancel|': ['extension-page'],
    'swap/near|prepare|': ['extension-page'],
    'swap/near|native-hold|': ['extension-page'],
    'swap/near|network-fee|': ['extension-page'],
    'swap/near|confirm|': ['extension-page'],
    'swap/near|cancel|': ['extension-page'],
    'swap/submission|record|': ['extension-page'],
    'swap/submission|report|': ['extension-page'],
    'swap/submission|status|': ['extension-page'],
    'swap/submission|monitor|': ['extension-page'],
    'swap/submission|discard|': ['extension-page'],
    'shield/native-zec|prepare|': ['extension-page'],
    'shield/native-zec|get|': ['extension-page'],
    'shield/native-zec|status|': ['extension-page'],
    'shield/native-zec|cancel|': ['extension-page'],
    'shield/account|balances|': ['extension-page'],
    'shield/account|receive-targets|': ['extension-page'],
    'shield/funding|estimate|': ['extension-page'],
    'shield/funding|prepare|': ['extension-page'],
    'shield/account|confirm|': ['extension-page'],
    'shield/account|operation|': ['extension-page'],
    'shield/account|cancel|': ['extension-page'],
    'shield/funding|extension|': ['extension-page'],
    'assets/market/history||': ['extension-page'],
    'receive/targets||': ['extension-page'],
    'network/list||': ['extension-page'],
    'account/bitcoin-balances||': ['extension-page'],
    'bitcoin/address-type||': ['extension-page'],
    'network/settings|endpoints|': ['extension-page'],
    'network/settings|apply|': ['extension-page'],
    'network/settings|save-custom|': ['extension-page'],
    'network/settings|remove-custom|': ['extension-page'],
    'network/settings|select-chain|': ['extension-page'],
    'account/user||': ['extension-page'],
    'account/assets/managed||': ['extension-page'],
    'account/assets/inspect||': ['extension-page'],
    'account/assets/add||': ['extension-page'],
    'account/assets/enable-intents||': ['extension-page'],
    'account/assets/remove||': ['extension-page'],
    'account/assets/hidden||': ['extension-page'],
    'swap/refresh-assets||': ['extension-page'],
    'swap/tokens||': ['extension-page'],
    'account/assets||': ['extension-page'],
    'account||': ['extension-page'],
    'network/transfer|confirmation|evm': ['extension-page'],
    'network/transfer|allowance|evm': ['extension-page'],
    'network/transfer|prepare|evm': ['extension-page'],
    'network/transfer|estimate-fee|evm': ['extension-page'],
    'network/transfer|estimate-contract-fee|evm': ['extension-page'],
    'network/transfer|prepare-contract|evm': ['extension-page'],
    'network/transfer|cancel|evm': ['extension-page'],
    'network/transfer|speed-up|evm': ['extension-page'],
    'network/transfer|estimate-replacement-fee|evm': ['extension-page'],
    'network/transfer|estimate-nonce-fee|evm': ['extension-page'],
    'network/transfer|nonce|evm': ['extension-page'],
    'network/transfer|prepare-nonce|evm': ['extension-page'],
    'network/transfer|pending|evm': ['extension-page'],
    'network/transfer|approve|evm': ['extension-page'],
    'network/transfer|keystone-sign|evm': ['extension-page'],
    'network/transfer|keystone-submit|evm': ['extension-page'],
    'network/transfer|reject|evm': ['extension-page'],
    'network/transfer|resume|evm': ['extension-page'],
    'network/transfer|prepare|solana': ['extension-page'],
    'network/transfer|pending|solana': ['extension-page'],
    'network/transfer|approve|solana': ['extension-page'],
    'network/transfer|reject|solana': ['extension-page'],
    'network/transfer|resume|solana': ['extension-page'],
    'network/transfer|prepare|near': ['extension-page'],
    'network/transfer|pending|near': ['extension-page'],
    'network/transfer|approve|near': ['extension-page'],
    'network/transfer|reject|near': ['extension-page'],
    'network/transfer|resume|near': ['extension-page'],
    'network/named-account|check|near': ['extension-page'],
    'network/named-account|create|near': ['extension-page'],
    'network/named-account|status|near': ['extension-page'],
    'network/named-account|abandon|near': ['extension-page'],
    'network/access-key|list|near': ['extension-page'],
    'network/access-key|draft-create|near': ['extension-page'],
    'network/access-key|draft-discard|near': ['extension-page'],
    'network/access-key|add|near': ['extension-page'],
    'network/access-key|import|near': ['extension-page'],
    'network/access-key|verify-password|near': ['extension-page'],
    'network/access-key|import-hardware|near': ['extension-page'],
    'network/access-key|add-hardware|near': ['extension-page'],
    'network/access-key|export|near': ['extension-page'],
    'network/access-key|export-phrase|near': ['extension-page'],
    'network/access-key|wallet-phrase|near': ['extension-page'],
    'network/access-key|set-primary|near': ['extension-page'],
    'network/access-key|revoke|near': ['extension-page'],
    'network/access-key|op-status|near': ['extension-page'],
    'network/transfer|prepare|bitcoin': ['extension-page'],
    'network/transfer|pending|bitcoin': ['extension-page'],
    'network/transfer|approve|bitcoin': ['extension-page'],
    'network/transfer|keystone-sign|bitcoin': ['extension-page'],
    'network/transfer|keystone-submit|bitcoin': ['extension-page'],
    'network/transfer|reject|bitcoin': ['extension-page'],
    'network/transfer|resume|bitcoin': ['extension-page'],
    'account/inspect-zcash-history||': ['extension-page'],
    'account/add||': ['extension-page'],
    'network/selection||': ['extension-page'],
    'account/switch||': ['extension-page'],
    'account/remove||': ['extension-page'],
    'credentials/backup|word-indices|': ['extension-page'],
    'credentials/backup|confirm|': ['extension-page'],
    'account/rename||': ['extension-page'],
    'account/pin||': ['extension-page'],
    'account/hide||': ['extension-page'],
    'wallet/rename||': ['extension-page'],
    'wallet/remove||': ['extension-page'],
    'wallet/reset||': ['extension-page'],
    'wallet/lock||': ['extension-page'],
    'account/switched||': ['extension-page'],
    'network/sync|rpc-changed|': ['extension-page'],
    'dapp/approvals|pending|': ['extension-page'],
    'dapp/approvals|estimate-fee|': ['extension-page'],
    'network/sync|state|': ['extension-page'],
    'network/sync|abort|': ['extension-page'],
    'network/sync|start|': ['extension-page'],
    'network/sync|tx|': ['extension-page'],
    'hardware/pczt|build|': ['extension-page'],
    'hardware/pczt|submit|': ['extension-page'],
    'hardware/pczt|ledger-signatures|': ['extension-page'],
    'activity/monitor|start|': ['extension-page'],
    'activity/monitor|stop|': ['extension-page'],
    'activity/monitor|zcash-start|': ['extension-page'],
    'activity/monitor|recheck|': ['extension-page'],
    'activity/monitor|recheck-fast|': ['extension-page'],
    'activity/record|history|': ['extension-page'],
    'activity/record|add|': ['extension-page'],
    'activity/record|update|': ['extension-page'],
    'activity/record|mark-notified|': ['extension-page']
  })

const trustedRuntimeSchemaTypes = Object.keys(TRUSTED_RUNTIME_SCHEMAS).sort()
const trustedRuntimeContextTypes = Object.keys(TRUSTED_RUNTIME_CONTEXTS).sort()
if (
  trustedRuntimeSchemaTypes.length !== trustedRuntimeContextTypes.length ||
  trustedRuntimeSchemaTypes.some((type, index) => type !== trustedRuntimeContextTypes[index])
) {
  throw new Error('Trusted runtime message schemas and sender contexts are inconsistent')
}

const textEncoder = new TextEncoder()
const dappMethodSet = new Set<string>(DAPP_RUNTIME_METHODS)
const zcashDappMethodSet = new Set<string>(ZCASH_DAPP_RUNTIME_METHODS)
const evmDappMethodSet = new Set<string>(EVM_DAPP_RUNTIME_METHODS)
const bitcoinDappMethodSet = new Set<string>(BITCOIN_DAPP_RUNTIME_METHODS)
const solanaDappMethodSet = new Set<string>(SOLANA_DAPP_RUNTIME_METHODS)
const nearDappMethodSet = new Set<string>(NEAR_DAPP_RUNTIME_METHODS)
const caip25DappMethodSet = new Set<string>(CAIP25_RUNTIME_METHODS)
const shieldDappMethodSet = new Set<string>(SHIELD_DAPP_RUNTIME_METHODS)
const FORBIDDEN_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

export function isRuntimeRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false
  }
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

export function hasExactRuntimeKeys(
  value: Record<string, unknown>,
  expected: readonly string[]
): boolean {
  const actual = Object.keys(value)
  return (
    actual.length === expected.length &&
    expected.every(key => Object.prototype.hasOwnProperty.call(value, key))
  )
}

function copyBoundedRuntimeValue(
  value: unknown,
  limits: CopyLimits,
  state: CopyState,
  depth: number
): unknown {
  state.nodes += 1
  if (state.nodes > limits.maxNodes || depth > limits.maxDepth) {
    throw new Error('Runtime message exceeds structural limits')
  }

  if (value === null || typeof value === 'boolean') {
    return value
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new Error('Runtime message contains a non-finite number')
    }
    return value
  }
  if (typeof value === 'string') {
    state.stringBytes += textEncoder.encode(value).byteLength
    if (state.stringBytes > limits.maxStringBytes) {
      throw new Error('Runtime message exceeds string limits')
    }
    return value
  }
  if (value instanceof Uint8Array) {
    if (value.byteLength > limits.maxStringBytes) {
      throw new Error('Runtime message binary payload is too large')
    }
    return new Uint8Array(value)
  }
  if (Array.isArray(value)) {
    return value.map(item => copyBoundedRuntimeValue(item, limits, state, depth + 1))
  }
  if (!isRuntimeRecord(value)) {
    throw new Error('Runtime message contains an unsupported value')
  }

  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => {
      if (FORBIDDEN_OBJECT_KEYS.has(key)) {
        throw new Error('Runtime message contains a forbidden key')
      }
      return [key, copyBoundedRuntimeValue(item, limits, state, depth + 1)]
    })
  )
}

function copyRuntimeRecord(
  value: Record<string, unknown>,
  limits: CopyLimits
): Record<string, unknown> {
  const copied = copyBoundedRuntimeValue(value, limits, { nodes: 0, stringBytes: 0 }, 0)
  if (!isRuntimeRecord(copied)) {
    throw new Error('Runtime message payload must be an object')
  }
  return copied
}

function parseUrl(value: string | undefined): URL | null {
  if (!value) return null
  try {
    return new URL(value)
  } catch {
    return null
  }
}

function isOwnExtensionUrl(url: URL | null, extensionId: string): url is URL {
  return url?.protocol === 'chrome-extension:' && url.hostname === extensionId
}

export function getOwnExtensionSenderUrl(
  sender: RuntimeMessageSenderLike,
  extensionId: string
): URL | null {
  if (sender.id !== extensionId) return null

  const explicitUrls = [sender.url, sender.documentUrl, sender.tab?.url].filter(
    (value): value is string => typeof value === 'string' && value.length > 0
  )
  if (explicitUrls.length > 0) {
    const parsed = explicitUrls.map(parseUrl)
    if (parsed.some(url => !isOwnExtensionUrl(url, extensionId))) {
      return null
    }
    return parsed[0]
  }

  const originUrl = parseUrl(sender.origin)
  return isOwnExtensionUrl(originUrl, extensionId) ? originUrl : null
}

export function isTrustedExtensionSender(
  sender: RuntimeMessageSenderLike,
  extensionId: string
): boolean {
  return getOwnExtensionSenderUrl(sender, extensionId) !== null
}

export function getOwnExtensionSenderContext(
  sender: RuntimeMessageSenderLike,
  extensionId: string
): OwnExtensionSenderContext | null {
  const url = getOwnExtensionSenderUrl(sender, extensionId)
  if (!url) return null
  if (sender.tab === undefined && url.pathname === '/service-worker-loader.js') {
    return 'service-worker'
  }
  if (sender.tab === undefined && url.pathname === '/src/offscreen/index.html') {
    return 'offscreen-document'
  }
  if (url.pathname === '/index.html') {
    return 'extension-page'
  }
  return null
}

function trustedRuntimeContexts(
  messageType: string
): readonly OwnExtensionSenderContext[] | undefined {
  const exact = TRUSTED_RUNTIME_CONTEXTS[messageType]
  if (exact) return exact
  if (messageType.includes('|')) return undefined
  const matches = Object.entries(TRUSTED_RUNTIME_CONTEXTS).filter(([key]) =>
    key.startsWith(`${messageType}|`)
  )
  const first = matches[0]?.[1]
  if (!first) return undefined
  return matches.every(([, contexts]) => contexts.join('\0') === first.join('\0'))
    ? first
    : undefined
}

export function isTrustedRuntimeMessageSender(
  messageType: string,
  sender: RuntimeMessageSenderLike,
  extensionId: string
): boolean {
  const context = getOwnExtensionSenderContext(sender, extensionId)
  return context !== null && (trustedRuntimeContexts(messageType)?.includes(context) ?? false)
}

export function getContentScriptSenderOrigin(
  sender: RuntimeMessageSenderLike,
  extensionId: string
): string | null {
  if (
    sender.id !== extensionId ||
    !Number.isInteger(sender.tab?.id) ||
    (sender.frameId !== undefined && sender.frameId !== 0)
  ) {
    return null
  }

  const candidates = [sender.url, sender.documentUrl, sender.tab?.url, sender.origin].filter(
    (value): value is string => typeof value === 'string' && value.length > 0
  )
  if (candidates.length === 0) return null

  const origins = candidates.map(value => {
    const url = parseUrl(value)
    return url && (url.protocol === 'https:' || url.protocol === 'http:') ? url.origin : null
  })
  if (origins.some(origin => origin === null)) return null

  const origin = origins[0]
  return origin && origins.every(candidate => candidate === origin) ? origin : null
}

export function isOwnExtensionRouteSender(
  sender: RuntimeMessageSenderLike,
  extensionId: string,
  route: string,
  expected?: { readonly tabId?: number; readonly windowId?: number }
): boolean {
  const url = getOwnExtensionSenderUrl(sender, extensionId)
  if (!url || url.pathname !== '/index.html') return false

  let routeUrl = url
  // Chrome omits fragments from MessageSender.url. The top-level tab URL
  // supplies the route only when it describes this exact extension document.
  if (!url.hash && sender.frameId === 0 && Number.isInteger(sender.tab?.id)) {
    const tabUrl = parseUrl(sender.tab?.url)
    if (tabUrl && tabUrl.href.split('#')[0] === url.href) routeUrl = tabUrl
  }
  const hashRoute = routeUrl.hash.slice(1).split('?')[0]
  const normalizedRoute = hashRoute.startsWith('/') ? hashRoute : `/${hashRoute}`
  if (normalizedRoute !== route) return false
  if (expected?.tabId !== undefined && sender.tab?.id !== expected.tabId) return false
  if (expected?.windowId !== undefined && sender.tab?.windowId !== expected.windowId) return false
  return true
}

export function isOwnExtensionServiceWorkerSender(
  sender: RuntimeMessageSenderLike,
  extensionId: string,
  serviceWorkerPath: string | undefined
): boolean {
  if (!serviceWorkerPath || sender.tab !== undefined) return false
  const url = getOwnExtensionSenderUrl(sender, extensionId)
  if (!url) return false

  const normalizedPath = serviceWorkerPath.startsWith('/')
    ? serviceWorkerPath
    : `/${serviceWorkerPath}`
  return url.pathname === normalizedPath
}

export function parseDAppRuntimeRequestMessage(value: unknown): DAppRuntimeRequestMessage {
  const messageKeys =
    isRuntimeRecord(value) && Object.prototype.hasOwnProperty.call(value, 'siteMetadata')
      ? ['type', 'requestId', 'chainId', 'request', 'siteMetadata']
      : ['type', 'requestId', 'chainId', 'request']
  if (
    !isRuntimeRecord(value) ||
    !hasExactRuntimeKeys(value, messageKeys) ||
    value.type !== 'dapp/request' ||
    typeof value.requestId !== 'string' ||
    value.requestId.length === 0 ||
    value.requestId.length > 128 ||
    typeof value.chainId !== 'string' ||
    value.chainId.length === 0 ||
    value.chainId.length > 128 ||
    !isRuntimeRecord(value.request)
  ) {
    throw new Error('Invalid dApp runtime request')
  }

  let siteMetadata: DAppRuntimeRequestMessage['siteMetadata']
  if (value.siteMetadata !== undefined) {
    if (
      !isRuntimeRecord(value.siteMetadata) ||
      !hasExactRuntimeKeys(value.siteMetadata, ['faviconUrl']) ||
      typeof value.siteMetadata.faviconUrl !== 'string' ||
      value.siteMetadata.faviconUrl.length === 0 ||
      value.siteMetadata.faviconUrl.length > 128 * 1024
    ) {
      throw new Error('Invalid dApp site metadata')
    }
    const faviconUrl = value.siteMetadata.faviconUrl
    if (!faviconUrl.startsWith('data:image/')) {
      if (faviconUrl.length > 4_096) {
        throw new Error('Invalid dApp favicon URL')
      }
      let parsed: URL
      try {
        parsed = new URL(faviconUrl)
      } catch {
        throw new Error('Invalid dApp favicon URL')
      }
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
        throw new Error('Invalid dApp favicon URL')
      }
    }
    siteMetadata = Object.freeze({ faviconUrl })
  }

  const requestKeys = Object.prototype.hasOwnProperty.call(value.request, 'params')
    ? ['method', 'params']
    : ['method']
  if (
    !hasExactRuntimeKeys(value.request, requestKeys) ||
    typeof value.request.method !== 'string' ||
    !dappMethodSet.has(value.request.method)
  ) {
    throw new Error('Invalid dApp runtime method')
  }
  if (
    (value.chainId === 'zcash' && !zcashDappMethodSet.has(value.request.method)) ||
    (value.chainId === 'evm' && !evmDappMethodSet.has(value.request.method)) ||
    (value.chainId === 'bitcoin' && !bitcoinDappMethodSet.has(value.request.method)) ||
    (value.chainId === 'solana' && !solanaDappMethodSet.has(value.request.method)) ||
    (value.chainId === 'near' && !nearDappMethodSet.has(value.request.method)) ||
    (value.chainId === 'multichain' && !caip25DappMethodSet.has(value.request.method)) ||
    (value.chainId === 'shield' && !shieldDappMethodSet.has(value.request.method)) ||
    (value.chainId !== 'zcash' &&
      value.chainId !== 'evm' &&
      value.chainId !== 'bitcoin' &&
      value.chainId !== 'solana' &&
      value.chainId !== 'near' &&
      value.chainId !== 'multichain' &&
      value.chainId !== 'shield')
  ) {
    throw new Error('dApp runtime method does not match its provider')
  }
  const paramsAreArray = Array.isArray(value.request.params)
  const paramsAreEvmRecord = value.chainId === 'evm' && isRuntimeRecord(value.request.params)
  const paramsAreMultichainRecord =
    value.chainId === 'multichain' && isRuntimeRecord(value.request.params)
  const paramsAreShieldRecord = value.chainId === 'shield' && isRuntimeRecord(value.request.params)
  if (
    value.request.params !== undefined &&
    ((!paramsAreArray &&
      !paramsAreEvmRecord &&
      !paramsAreMultichainRecord &&
      !paramsAreShieldRecord) ||
      (paramsAreArray && (value.request.params as unknown[]).length > 16))
  ) {
    throw new Error('Invalid dApp runtime params')
  }
  if (
    value.request.method === 'zcash_exportViewingKey' &&
    value.request.params !== undefined &&
    (!Array.isArray(value.request.params) || value.request.params.length !== 0)
  ) {
    throw new Error('Zcash viewing key export does not accept parameters')
  }

  const params =
    value.request.params === undefined
      ? undefined
      : (copyBoundedRuntimeValue(
          value.request.params,
          DAPP_LIMITS,
          { nodes: 0, stringBytes: 0 },
          0
        ) as readonly unknown[] | Readonly<Record<string, unknown>>)
  return {
    type: 'dapp/request',
    requestId: value.requestId,
    chainId: value.chainId,
    ...(siteMetadata === undefined ? {} : { siteMetadata }),
    request: {
      method: value.request.method as DAppRuntimeMethod,
      ...(params === undefined ? {} : { params })
    }
  }
}

export function parseWorkerRpcRuntimeMessage(value: unknown): WorkerRpcRuntimeMessage {
  const parsed = parseWorkerRpcMessage(value, 'platform/worker/rpc')
  return { ...parsed, type: 'platform/worker/rpc' }
}

export function parseKeyringWorkerRpcRuntimeMessage(
  value: unknown
): KeyringWorkerRpcRuntimeMessage {
  const parsed = parseWorkerRpcMessage(value, 'platform/keyring/rpc')
  return { ...parsed, type: 'platform/keyring/rpc' }
}

export function parseNoirRuntimeEventMessage(value: unknown): NoirRuntimeEventMessage {
  if (
    !isRuntimeRecord(value) ||
    !hasExactRuntimeKeys(value, ['type', 'chainId', 'eventName', 'data']) ||
    value.type !== 'dapp/event' ||
    (value.chainId !== 'zcash' &&
      value.chainId !== 'evm' &&
      value.chainId !== 'bitcoin' &&
      value.chainId !== 'solana' &&
      value.chainId !== 'near' &&
      value.chainId !== 'multichain') ||
    (value.eventName !== 'accountsChanged' &&
      value.eventName !== 'accountCapabilitiesChanged' &&
      value.eventName !== 'chainChanged' &&
      value.eventName !== 'networkChanged' &&
      value.eventName !== 'connect' &&
      value.eventName !== 'disconnect' &&
      value.eventName !== 'wallet_sessionChanged')
  ) {
    throw new Error('Invalid Noir runtime event')
  }
  if (value.eventName === 'accountCapabilitiesChanged' && value.chainId !== 'solana')
    throw new Error('Invalid account capability event chain')

  return {
    type: 'dapp/event',
    chainId: value.chainId,
    eventName: value.eventName,
    data: copyBoundedRuntimeValue(value.data, DAPP_LIMITS, { nodes: 0, stringBytes: 0 }, 0)
  }
}

export function runtimeSchemaKey(type: string, action = '', chain = ''): string {
  return `${type}|${action}|${chain}`
}

function lookupTrustedSchema(value: Record<string, unknown>): {
  schema: RuntimeMessageSchema
  routeAction: string
  routeChain: string
} {
  if (typeof value.type !== 'string') throw new Error('Invalid trusted runtime message')
  const action = typeof value.action === 'string' ? value.action : ''
  const chain = typeof value.chain === 'string' ? value.chain : ''
  const exact = TRUSTED_RUNTIME_SCHEMAS[runtimeSchemaKey(value.type, action, chain)]
  if (exact) return { schema: exact, routeAction: action, routeChain: chain }
  const payload = TRUSTED_RUNTIME_SCHEMAS[runtimeSchemaKey(value.type, '', '')]
  if (
    payload &&
    chain === '' &&
    action !== '' &&
    (payload.required?.action !== undefined || payload.optional?.action !== undefined)
  ) {
    return { schema: payload, routeAction: '', routeChain: '' }
  }
  const legacy = !value.type.includes('/') ? TRUSTED_RUNTIME_SCHEMAS[value.type] : undefined
  if (legacy) return { schema: legacy, routeAction: '', routeChain: '' }
  throw new Error('Unsupported trusted runtime message')
}

export function parseTrustedExtensionRuntimeMessage(
  value: unknown
): Readonly<Record<string, unknown>> {
  if (!isRuntimeRecord(value) || typeof value.type !== 'string') {
    throw new Error('Invalid trusted runtime message')
  }
  const { schema, routeAction, routeChain } = lookupTrustedSchema(value)

  const required = schema.required ?? {}
  const optional = schema.optional ?? {}
  const allowedKeys = new Set(['type', ...Object.keys(required), ...Object.keys(optional)])
  if (routeAction) allowedKeys.add('action')
  if (routeChain) allowedKeys.add('chain')
  if (
    Object.keys(value).some(key => !allowedKeys.has(key)) ||
    Object.entries(required).some(
      ([key, validator]) =>
        !Object.prototype.hasOwnProperty.call(value, key) || !validator(value[key])
    ) ||
    Object.entries(optional).some(
      ([key, validator]) =>
        Object.prototype.hasOwnProperty.call(value, key) && !validator(value[key])
    )
  ) {
    throw new Error('Invalid trusted runtime message schema')
  }

  return copyRuntimeRecord(value, WORKER_LIMITS)
}

function parseWorkerRpcMessage(
  value: unknown,
  expectedType: WorkerRpcRuntimeMessage['type'] | KeyringWorkerRpcRuntimeMessage['type']
): Omit<KeyringWorkerRpcRuntimeMessage, 'type'> {
  const hasTransactionContext =
    isRuntimeRecord(value) && Object.prototype.hasOwnProperty.call(value, 'transactionContext')
  if (
    !isRuntimeRecord(value) ||
    !hasExactRuntimeKeys(
      value,
      hasTransactionContext
        ? ['type', 'method', 'payload', 'transactionContext']
        : ['type', 'method', 'payload']
    ) ||
    value.type !== expectedType ||
    typeof value.method !== 'string' ||
    value.method.length === 0 ||
    value.method.length > 128 ||
    value.method.trim() !== value.method ||
    !isRuntimeRecord(value.payload)
  ) {
    throw new Error('Invalid Worker RPC message')
  }

  let transactionContext: ZcashTransactionContext | undefined
  if (hasTransactionContext) {
    const context = value.transactionContext
    if (
      expectedType !== 'platform/keyring/rpc' ||
      (value.method !== 'transaction.send' && value.method !== 'transaction.oneclick_shield') ||
      !isRuntimeRecord(context) ||
      !hasExactRuntimeKeys(context, ['accountKey', 'transactionId']) ||
      typeof context.accountKey !== 'string' ||
      context.accountKey.length === 0 ||
      context.accountKey.length > 256 ||
      typeof context.transactionId !== 'string' ||
      context.transactionId.length === 0 ||
      context.transactionId.length > 256
    ) {
      throw new Error('Invalid Worker RPC transaction context')
    }
    transactionContext = {
      accountKey: context.accountKey,
      transactionId: context.transactionId
    }
  }

  return {
    method: value.method,
    payload: copyRuntimeRecord(value.payload, WORKER_LIMITS),
    ...(transactionContext ? { transactionContext } : {})
  }
}

export function parseDAppApprovalResultMessage(
  value: unknown,
  expectedRequestId: string
): DAppApprovalResultMessage {
  if (!isRuntimeRecord(value)) throw new Error('Invalid approval result')

  const allowedKeys = new Set([
    'type',
    'requestId',
    'success',
    'marginalFeeZats',
    'feeQuoteId',
    'feeTier',
    'feeZats',
    'selectedIds',
    'selectedScopes',
    'transferPrivacyRevision'
  ])
  if (
    Object.keys(value).some(key => !allowedKeys.has(key)) ||
    value.type !== 'dapp/approval-result' ||
    value.requestId !== expectedRequestId ||
    typeof value.success !== 'boolean'
  ) {
    throw new Error('Invalid approval result')
  }
  if (
    value.marginalFeeZats !== undefined &&
    (!Number.isSafeInteger(value.marginalFeeZats) || (value.marginalFeeZats as number) <= 0)
  ) {
    throw new Error('Invalid approval fee')
  }
  if (
    (value.feeQuoteId !== undefined &&
      (typeof value.feeQuoteId !== 'string' ||
        value.feeQuoteId.length === 0 ||
        value.feeQuoteId.length > 256)) ||
    (value.feeTier !== undefined && value.feeTier !== 'standard' && value.feeTier !== 'fast')
  ) {
    throw new Error('Invalid approval fee quote')
  }
  if (
    value.feeZats !== undefined &&
    (!Number.isSafeInteger(value.feeZats) || (value.feeZats as number) <= 0)
  ) {
    throw new Error('Invalid approval fee')
  }
  if (
    value.transferPrivacyRevision !== undefined &&
    (!Number.isSafeInteger(value.transferPrivacyRevision) ||
      (value.transferPrivacyRevision as number) < 0)
  ) {
    throw new Error('Invalid transfer privacy revision')
  }
  if (
    value.selectedIds !== undefined &&
    (!Array.isArray(value.selectedIds) ||
      value.selectedIds.length > 100 ||
      value.selectedIds.some(id => typeof id !== 'string' || id.length === 0 || id.length > 256))
  ) {
    throw new Error('Invalid approval account selection')
  }
  let selectedScopes: Readonly<Record<string, readonly string[]>> | undefined
  if (value.selectedScopes !== undefined) {
    if (!isRuntimeRecord(value.selectedScopes) || Object.keys(value.selectedScopes).length > 16) {
      throw new Error('Invalid approval scope selection')
    }
    const parsed: Record<string, readonly string[]> = Object.create(null)
    for (const [scope, ids] of Object.entries(value.selectedScopes)) {
      if (
        FORBIDDEN_OBJECT_KEYS.has(scope) ||
        scope.length === 0 ||
        scope.length > 128 ||
        !Array.isArray(ids) ||
        ids.length > 100 ||
        ids.some(id => typeof id !== 'string' || id.length === 0 || id.length > 256) ||
        new Set(ids).size !== ids.length
      ) {
        throw new Error('Invalid approval scope selection')
      }
      parsed[scope] = Object.freeze([...(ids as string[])])
    }
    selectedScopes = Object.freeze(parsed)
  }
  if (
    value.success === false &&
    (value.marginalFeeZats !== undefined ||
      value.feeQuoteId !== undefined ||
      value.feeTier !== undefined ||
      value.feeZats !== undefined ||
      value.selectedIds !== undefined ||
      value.selectedScopes !== undefined ||
      value.transferPrivacyRevision !== undefined)
  ) {
    throw new Error('Rejected approval cannot include approval data')
  }

  return {
    type: 'dapp/approval-result',
    requestId: expectedRequestId,
    success: value.success,
    ...(value.marginalFeeZats === undefined
      ? {}
      : { marginalFeeZats: value.marginalFeeZats as number }),
    ...(value.feeQuoteId === undefined ? {} : { feeQuoteId: value.feeQuoteId as string }),
    ...(value.feeTier === undefined ? {} : { feeTier: value.feeTier as 'standard' | 'fast' }),
    ...(value.feeZats === undefined ? {} : { feeZats: value.feeZats as number }),
    ...(value.selectedIds === undefined
      ? {}
      : { selectedIds: Object.freeze([...(value.selectedIds as string[])]) }),
    ...(selectedScopes === undefined ? {} : { selectedScopes }),
    ...(value.transferPrivacyRevision === undefined
      ? {}
      : { transferPrivacyRevision: value.transferPrivacyRevision as number })
  }
}

export function parseHardwareSignResultMessage(
  value: unknown,
  expectedRequestId: string
): HardwareSignResultMessage {
  if (!isRuntimeRecord(value)) throw new Error('Invalid hardware sign result')

  const allowedKeys = new Set(['type', 'requestId', 'success', 'txHash', 'error'])
  if (
    Object.keys(value).some(key => !allowedKeys.has(key)) ||
    value.type !== 'hardware/sign-result' ||
    value.requestId !== expectedRequestId ||
    typeof value.success !== 'boolean'
  ) {
    throw new Error('Invalid hardware sign result')
  }
  if (value.success) {
    if (
      typeof value.txHash !== 'string' ||
      value.txHash.length === 0 ||
      value.txHash.length > 256 ||
      value.error !== undefined
    ) {
      throw new Error('Invalid successful hardware sign result')
    }
    return {
      type: 'hardware/sign-result',
      requestId: expectedRequestId,
      success: true,
      txHash: value.txHash
    }
  }
  if (
    value.txHash !== undefined ||
    (value.error !== undefined && (typeof value.error !== 'string' || value.error.length > 1_024))
  ) {
    throw new Error('Invalid failed hardware sign result')
  }
  return {
    type: 'hardware/sign-result',
    requestId: expectedRequestId,
    success: false,
    ...(value.error === undefined ? {} : { error: value.error as string })
  }
}
