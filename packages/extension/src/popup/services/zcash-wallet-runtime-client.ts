import { isRuntimeReply, runtimeReplyRecord } from '@/background/runtime/response'
import { request } from '@/lib/runtime-request'
import { withTimeout } from '@/lib/async-utils'
import type { MnemonicWordCount } from '@/config/wallet'
import type { AccountNetworkFamily } from '@/core/wallet/account-network-selection'
import type { NearMnemonicCreateRouteName } from '@/core/chains/near/mnemonic-create'
import type { SoftwareWalletAddressPreview } from '@/background/credentials/software-wallet-provisioning'
import {
  parseNearImportPreviewCandidate,
  parseNearYoctoBalance
} from '@/core/chains/near/mnemonic-import'
import { getResponseErrorMessage } from '@/lib/errors'
import type { WalletBackupVerification } from '@/core/wallet/secret-phrase-backup'
import type { AccountAddresses, FundingSource } from '@/types'
import type { BirthdayHeightSource } from '@/lib/zcash-birthday'
import type { BallotDecision } from '@/core/worker/types'
import { isValidMarginalFeeZats, type FeeQuote, type QuotedFeeEstimate } from '@/config/fee'
import { decodeZcashPreBroadcastError } from '@/core/zcash/transfer-result'
import { useWalletStore } from '@/store/wallet-store'

type RuntimeResponse = Record<string, unknown>

export interface UnlockResult {
  readonly success: boolean
  readonly upgradeFailed?: boolean
  readonly detail?: string
  readonly needsWalletImport?: boolean
  readonly isLocked?: boolean
  readonly remainingAttempts?: number
  readonly lockRemainingMs?: number
  readonly failure?:
    | 'wrong_password'
    | 'credential_missing'
    | 'credential_invalid'
    | 'operation_failed'
}

export interface MaxTransferEstimate {
  readonly maxAmountZats: string
  readonly feeZats: string
  readonly marginalFeeZats: string
  readonly feeQuote: FeeQuote
}

export interface ResolvedBirthdayHeight {
  readonly height: number
  readonly source: BirthdayHeightSource
}

export type NextZcashAccountHistoryInspection = {
  readonly derivationIndex: number
  readonly status: 'used' | 'unknown'
  readonly birthdayHeight?: number
}

function responseRecord(value: unknown): RuntimeResponse | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as RuntimeResponse)
    : null
}

function hasSecretPreviewField(value: RuntimeResponse): boolean {
  return PREVIEW_SECRET_FIELDS.some(field => field in value)
}

function parseDuplicateAddressPreview(value: unknown): SoftwareWalletAddressPreviewResult {
  const item = responseRecord(value)
  if (
    !item ||
    hasSecretPreviewField(item) ||
    item.status !== 'duplicate' ||
    typeof item.walletId !== 'string' ||
    item.walletId.length === 0
  ) {
    throw new Error('Wallet Background returned invalid address previews')
  }
  return { status: 'duplicate', walletId: item.walletId }
}

function parseNearPreviewCandidates(value: unknown) {
  if (!Array.isArray(value)) throw new Error('Wallet Background returned invalid address previews')
  return value.map(item => {
    const candidate = parseNearImportPreviewCandidate(item)
    if (!candidate) throw new Error('Wallet Background returned invalid address previews')
    return candidate
  })
}

function isRetryableDisconnect(error: unknown): boolean {
  const message = error instanceof Error ? error.message : ''
  return /message channel closed before a response was received|message port closed before a response was received|Receiving end does not exist/i.test(
    message
  )
}

async function deliver(message: Readonly<Record<string, unknown>>): Promise<unknown> {
  try {
    return runtimeReplyRecord(await request(message))
  } catch (error) {
    // Unlock can outlive one service-worker lifetime. One retry reaches the restarted worker.
    if (message.type !== 'wallet/unlock' || !isRetryableDisconnect(error)) throw error
    await new Promise(resolve => setTimeout(resolve, 300))
    return runtimeReplyRecord(await request(message))
  }
}

function requestWalletUnlock(password: string): Promise<RuntimeResponse> {
  const port = chrome.runtime.connect({ name: 'wallet-unlock' })
  return new Promise((resolve, reject) => {
    let settled = false
    const finish = (settle: () => void) => {
      if (settled) return
      settled = true
      window.clearTimeout(timer)
      settle()
      try {
        port.disconnect()
      } catch {
        // The background already disconnected.
      }
    }
    const timer = window.setTimeout(() => {
      finish(() => reject(new Error('Unlock timed out. Try again.')))
    }, 90_000)
    const sendPassword = () => {
      if (settled) return
      try {
        port.postMessage({ type: 'wallet/unlock', password })
      } catch {
        // onDisconnect reports the closed port.
      }
    }
    port.onMessage.addListener(message => {
      const response = responseRecord(message)
      if (!response) {
        finish(() => reject(new Error('Wallet Background returned an invalid response')))
        return
      }
      // READY means the background listener is installed. Resend in case the
      // first post raced ahead of that listener and was dropped.
      if (response.type === 'wallet/unlock-ready') {
        sendPassword()
        return
      }
      finish(() => resolve(response))
    })
    port.onDisconnect.addListener(() => {
      const reason = chrome.runtime.lastError?.message || 'The wallet background disconnected.'
      finish(() => reject(new Error(reason)))
    })
    sendPassword()
  })
}

async function send(message: Readonly<Record<string, unknown>>): Promise<RuntimeResponse> {
  const pending = deliver(message)
  const isFeeRequest =
    message.type === 'network/wallet' &&
    (message.action === 'fee-quote' ||
      message.action === 'estimate-fee' ||
      message.action === 'estimate-max' ||
      message.action === 'estimate-shield-fee')
  const response = responseRecord(
    await (isFeeRequest ? withTimeout(pending, 60_000, 'Zcash fee estimate') : pending)
  )
  if (!response) throw new Error('Wallet Background returned an invalid response')
  return response
}

async function expectSuccess(
  message: Readonly<Record<string, unknown>>,
  fallback: string
): Promise<RuntimeResponse> {
  const response = await send(message)
  if (response.success !== true) {
    throw (
      decodeZcashPreBroadcastError(response.errorCode) ??
      new Error(getResponseErrorMessage(response) ?? fallback)
    )
  }
  return response
}

function requireString(response: RuntimeResponse, key: string, fallback: string): string {
  const value = response[key]
  if (typeof value !== 'string') throw new Error(fallback)
  return value
}

function requireFiniteNumber(response: RuntimeResponse, key: string, fallback: string): number {
  const value = response[key]
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(fallback)
  return value
}

function requireFeeQuote(response: RuntimeResponse): FeeQuote {
  const value = response.feeQuote
  const quote = responseRecord(value)
  if (
    !quote ||
    typeof quote.id !== 'string' ||
    !quote.id ||
    !isValidMarginalFeeZats(quote.standardMarginalFeeZats) ||
    typeof quote.expiresAt !== 'number' ||
    !Number.isSafeInteger(quote.expiresAt)
  )
    throw new Error('Wallet Background returned an invalid network fee quote')
  return {
    id: quote.id,
    standardMarginalFeeZats: quote.standardMarginalFeeZats,
    expiresAt: quote.expiresAt
  }
}

function requireFeeEstimate(response: RuntimeResponse): QuotedFeeEstimate {
  return {
    feeZats: requireString(response, 'feeZats', 'Wallet Background returned an invalid fee'),
    marginalFeeZats: requireString(
      response,
      'marginalFeeZats',
      'Wallet Background returned an invalid marginal fee'
    ),
    feeQuote: requireFeeQuote(response)
  }
}

export type SoftwareWalletAddressPreviewResult =
  | { readonly status: 'duplicate'; readonly walletId: string }
  | { readonly status: 'ready'; readonly addresses: readonly SoftwareWalletAddressPreview[] }

const PREVIEW_SECRET_FIELDS = ['publicKey', 'mnemonic', 'password'] as const

export const zcashWalletRuntimeClient = Object.freeze({
  async previewSoftwareWalletAddresses(input: {
    readonly mnemonic: string
    readonly selectedNetworkFamilies: readonly AccountNetworkFamily[]
  }): Promise<SoftwareWalletAddressPreviewResult> {
    const response = await expectSuccess(
      {
        type: 'credentials/software',
        action: 'preview',
        mnemonic: input.mnemonic,
        selectedNetworkFamilies: input.selectedNetworkFamilies
      },
      'Address preview failed'
    )
    if (!Array.isArray(response.addresses)) return parseDuplicateAddressPreview(response.addresses)
    const counts = new Map<AccountNetworkFamily, number>()
    const addresses: SoftwareWalletAddressPreview[] = []
    for (const value of response.addresses) {
      const item = responseRecord(value)
      if (!item || hasSecretPreviewField(item)) {
        throw new Error('Wallet Background returned invalid address previews')
      }
      if (!input.selectedNetworkFamilies.includes(item.family as AccountNetworkFamily)) {
        throw new Error('Wallet Background returned invalid address previews')
      }
      const family = item.family as AccountNetworkFamily
      if (
        typeof item.chainId !== 'string' ||
        item.chainId.length === 0 ||
        typeof item.address !== 'string' ||
        item.address.length === 0
      ) {
        throw new Error('Wallet Background returned invalid address previews')
      }
      const nearCandidates =
        item.nearCandidates === undefined
          ? undefined
          : parseNearPreviewCandidates(item.nearCandidates)
      if (nearCandidates !== undefined && family !== 'near') {
        throw new Error('Wallet Background returned invalid address previews')
      }
      if (
        item.nearCandidatesTruncated !== undefined &&
        (family !== 'near' || typeof item.nearCandidatesTruncated !== 'boolean')
      ) {
        throw new Error('Wallet Background returned invalid address previews')
      }
      if (item.nearImplicitBalanceYocto !== undefined && family !== 'near') {
        throw new Error('Wallet Background returned invalid address previews')
      }
      if (
        item.nearImplicitMlDsaFullAccess !== undefined &&
        (family !== 'near' || typeof item.nearImplicitMlDsaFullAccess !== 'boolean')
      ) {
        throw new Error('Wallet Background returned invalid address previews')
      }
      const nearImplicitBalanceYocto =
        item.nearImplicitBalanceYocto === undefined
          ? undefined
          : parseNearYoctoBalance(item.nearImplicitBalanceYocto)
      counts.set(family, (counts.get(family) ?? 0) + 1)
      addresses.push({
        family,
        chainId: item.chainId,
        address: item.address,
        ...(nearCandidates === undefined ? {} : { nearCandidates }),
        ...(item.nearCandidatesTruncated === undefined
          ? {}
          : { nearCandidatesTruncated: item.nearCandidatesTruncated }),
        ...(nearImplicitBalanceYocto === undefined ? {} : { nearImplicitBalanceYocto }),
        ...(item.nearImplicitMlDsaFullAccess === undefined
          ? {}
          : { nearImplicitMlDsaFullAccess: item.nearImplicitMlDsaFullAccess })
      })
    }
    for (const family of input.selectedNetworkFamilies) {
      const count = counts.get(family) ?? 0
      if (count < 1 || (family !== 'near' && count !== 1)) {
        throw new Error('Wallet Background returned invalid address previews')
      }
    }
    return { status: 'ready', addresses }
  },
  async initialize(): Promise<void> {
    const response = await send({ type: 'wallet/initialization' })
    if (response.ready !== true) {
      throw new Error(getResponseErrorMessage(response) ?? 'Wallet Background is not ready')
    }
  },

  async unlock(password: string): Promise<UnlockResult> {
    const response = await requestWalletUnlock(password)
    if (response.failure === 'network_initialization_failed') {
      return { success: false, failure: 'operation_failed' }
    }
    if (typeof response.error === 'string' && response.success !== false) {
      return {
        success: false,
        upgradeFailed: true,
        detail: response.error.slice(0, 180)
      }
    }
    return {
      success: response.success === true,
      ...(response.needsWalletImport === true ? { needsWalletImport: true } : {}),
      ...(response.failure === 'wrong_password' ||
      response.failure === 'credential_missing' ||
      response.failure === 'credential_invalid' ||
      response.failure === 'operation_failed'
        ? { failure: response.failure }
        : {}),
      ...(typeof response.isLocked === 'boolean' ? { isLocked: response.isLocked } : {}),
      ...(typeof response.remainingAttempts === 'number'
        ? { remainingAttempts: response.remainingAttempts }
        : {}),
      ...(typeof response.lockRemainingMs === 'number'
        ? { lockRemainingMs: response.lockRemainingMs }
        : {})
    }
  },

  async lock(): Promise<void> {
    await expectSuccess({ type: 'wallet/lock' }, 'Wallet lock failed')
  },

  async reset(): Promise<void> {
    await expectSuccess({ type: 'wallet/reset' }, 'Wallet reset failed')
  },

  async changePassword(currentPassword: string, newPassword: string): Promise<void> {
    await expectSuccess(
      { type: 'credentials/password', action: 'change', currentPassword, newPassword },
      'Password change failed'
    )
  },

  async generatePrimaryMnemonic(wordCount: MnemonicWordCount, password: string): Promise<string[]> {
    const response = await expectSuccess(
      { type: 'credentials/software', action: 'primary-mnemonic', wordCount, password },
      'Recovery phrase generation failed'
    )
    const mnemonic = requireString(
      response,
      'mnemonic',
      'Wallet Background returned an invalid recovery phrase'
    )
    const words = mnemonic.split(' ')
    if (words.length !== wordCount) {
      throw new Error('Secure module returned an unexpected recovery phrase length')
    }
    return words
  },

  async provisionPrimarySoftwareWallet(input: {
    readonly mode: 'create' | 'import'
    readonly mnemonic: string
    readonly password: string
    readonly accountName: string
    readonly birthdayHeight?: number
    readonly selectedNetworkFamilies?: readonly AccountNetworkFamily[]
  }): Promise<NearMnemonicCreateRouteName> {
    const response = await expectSuccess(
      {
        type: 'credentials/software',
        action: 'provision-primary',
        mode: input.mode,
        mnemonic: input.mnemonic,
        password: input.password,
        accountName: input.accountName,
        ...(input.birthdayHeight === undefined ? {} : { birthdayHeight: input.birthdayHeight }),
        ...(input.selectedNetworkFamilies === undefined
          ? {}
          : { selectedNetworkFamilies: input.selectedNetworkFamilies })
      },
      'Wallet setup failed'
    )
    return response.nearCreateRoute === 'named' ? 'named' : 'congratulations'
  },

  async getSeedPhrase(password: string, walletId?: string): Promise<string | null> {
    const response = await expectSuccess(
      {
        type: 'credentials/reveal',
        action: 'seed-phrase',
        password,
        ...(walletId ? { walletId } : {})
      },
      'Failed to retrieve seed phrase'
    )
    if (response.seedPhrase === null) return null
    return requireString(response, 'seedPhrase', 'Wallet Background returned an invalid phrase')
  },

  async getWalletBackupWordIndices(walletId: string): Promise<[number, number]> {
    const response = await expectSuccess(
      { type: 'credentials/backup', action: 'word-indices', walletId },
      'Unable to prepare backup verification'
    )
    const indices = response.wordIndices
    if (
      !Array.isArray(indices) ||
      indices.length !== 2 ||
      !indices.every(value => Number.isSafeInteger(value) && value >= 0 && value < 24) ||
      indices[0] === indices[1]
    ) {
      throw new Error('Wallet Background returned invalid backup word positions')
    }
    return [indices[0], indices[1]]
  },

  async exportViewingKey(walletId: string, accountId: string, password: string): Promise<string> {
    const response = await send({
      type: 'credentials/reveal',
      action: 'viewing-key',
      walletId,
      accountId,
      password
    })
    const error = getResponseErrorMessage(response)
    if (error !== undefined) {
      if (/^(incorrect|invalid) password\.?$/i.test(error)) {
        throw new Error('Incorrect password. Please try again.')
      }
      if (/^wallet is locked\.?$/i.test(error)) throw new Error('Wallet is locked.')
      throw new Error('Could not export the Zcash viewing key.')
    }
    if (typeof response.result !== 'string' || !response.result.trim()) {
      throw new Error('Could not export the Zcash viewing key.')
    }
    return response.result
  },

  async confirmWalletBackup(
    walletId: string,
    verification: WalletBackupVerification
  ): Promise<void> {
    await expectSuccess(
      { type: 'credentials/backup', action: 'confirm', walletId, verification },
      'Backup confirmation failed'
    )
  },

  async getBlockByTime(timestamp: number): Promise<number> {
    const response = await expectSuccess(
      { type: 'network/wallet', action: 'block-by-time', chain: 'zcash', timestamp },
      'Unable to resolve Zcash block height'
    )
    return requireFiniteNumber(response, 'height', 'Wallet Background returned an invalid height')
  },

  async getBlockTime(height: number): Promise<number> {
    const response = await expectSuccess(
      { type: 'network/wallet', action: 'block-time', chain: 'zcash', height },
      'Unable to resolve Zcash block time'
    )
    return requireFiniteNumber(
      response,
      'timestamp',
      'Wallet Background returned an invalid block time'
    )
  },

  async resolveBirthdayHeight(
    walletId: string,
    accountId: string
  ): Promise<ResolvedBirthdayHeight> {
    const response = await expectSuccess(
      { type: 'network/wallet', action: 'birthday', chain: 'zcash', walletId, accountId },
      'Unable to resolve wallet birthday height'
    )
    const height = requireFiniteNumber(
      response,
      'height',
      'Wallet Background returned an invalid birthday height'
    )
    const source = response.source
    if (source !== 'stored' && source !== 'wasm' && source !== 'fallback' && source !== 'none') {
      throw new Error('Wallet Background returned an invalid birthday source')
    }
    return { height, source }
  },

  async getFeeQuote(): Promise<FeeQuote> {
    const response = await expectSuccess(
      { type: 'network/wallet', action: 'fee-quote', chain: 'zcash' },
      'Unable to get the Zcash network fee'
    )
    return requireFeeQuote(response)
  },

  async estimateTransferFee(input: {
    readonly to: string
    readonly amount: string
    readonly memo?: string
    readonly marginalFeeZats: number
    readonly fundingSource?: FundingSource
    readonly feeQuoteId?: string
    readonly debugRequestId?: string
  }): Promise<QuotedFeeEstimate> {
    const response = await expectSuccess(
      {
        type: 'network/wallet',
        action: 'estimate-fee',
        chain: 'zcash',
        to: input.to,
        amount: input.amount,
        marginalFeeZats: input.marginalFeeZats,
        ...(input.feeQuoteId === undefined ? {} : { feeQuoteId: input.feeQuoteId }),
        fundingSource: input.fundingSource ?? 'shielded',
        ...(input.debugRequestId === undefined ? {} : { debugRequestId: input.debugRequestId }),
        ...(input.memo === undefined ? {} : { memo: input.memo })
      },
      'Unable to estimate Zcash transfer fee'
    )
    return requireFeeEstimate(response)
  },

  async estimateMaxTransfer(input: {
    readonly to: string
    readonly memo?: string
    readonly marginalFeeZats: number
    readonly fundingSource?: FundingSource
    readonly feeQuoteId?: string
    readonly debugRequestId?: string
  }): Promise<MaxTransferEstimate> {
    const response = await expectSuccess(
      {
        type: 'network/wallet',
        action: 'estimate-max',
        chain: 'zcash',
        to: input.to,
        marginalFeeZats: input.marginalFeeZats,
        ...(input.feeQuoteId === undefined ? {} : { feeQuoteId: input.feeQuoteId }),
        fundingSource: input.fundingSource ?? 'shielded',
        ...(input.debugRequestId === undefined ? {} : { debugRequestId: input.debugRequestId }),
        ...(input.memo === undefined ? {} : { memo: input.memo })
      },
      'Unable to estimate maximum Zcash transfer'
    )
    return {
      maxAmountZats: requireString(
        response,
        'maxAmountZats',
        'Wallet Background returned an invalid maximum amount'
      ),
      ...requireFeeEstimate(response)
    }
  },

  async estimateShieldFee(
    marginalFeeZats: number,
    feeQuoteId?: string
  ): Promise<QuotedFeeEstimate> {
    const response = await expectSuccess(
      {
        type: 'network/wallet',
        action: 'estimate-shield-fee',
        chain: 'zcash',
        marginalFeeZats,
        ...(feeQuoteId === undefined ? {} : { feeQuoteId })
      },
      'Unable to estimate shielding fee'
    )
    return requireFeeEstimate(response)
  },

  async waitForAccountReady(timeoutMs = 30_000): Promise<void> {
    await expectSuccess(
      { type: 'network/wallet', action: 'wait-ready', chain: 'zcash', timeoutMs },
      'Zcash account initialization failed'
    )
  },

  async rotateShieldedReceiveAddress(
    walletId: string,
    accountId: string
  ): Promise<AccountAddresses> {
    const response = await request({
      type: 'shield/funding',
      action: 'extension',
      provider: 'zcash-shield',
      method: 'rotateReceiveAddress',
      params: { network: useWalletStore.getState().currentNetwork, walletId, accountId }
    })
    if (!isRuntimeReply(response) || !response.ok) {
      throw new Error(
        getResponseErrorMessage(response) ?? 'Unable to rotate shielded receive address'
      )
    }
    const addresses = response.result
    if (typeof addresses !== 'object' || addresses === null || Array.isArray(addresses)) {
      throw new Error('Wallet Background returned invalid Zcash addresses')
    }
    return addresses as AccountAddresses
  },

  async setShieldedReceiveAddress(
    walletId: string,
    accountId: string,
    shielded: string
  ): Promise<AccountAddresses> {
    const response = await request({
      type: 'shield/funding',
      action: 'extension',
      provider: 'zcash-shield',
      method: 'selectReceiveAddress',
      params: {
        network: useWalletStore.getState().currentNetwork,
        walletId,
        accountId,
        address: shielded
      }
    })
    if (!isRuntimeReply(response) || !response.ok) {
      throw new Error(
        getResponseErrorMessage(response) ?? 'Unable to select shielded receive address'
      )
    }
    const addresses = response.result
    if (typeof addresses !== 'object' || addresses === null || Array.isArray(addresses)) {
      throw new Error('Wallet Background returned invalid Zcash addresses')
    }
    return addresses as AccountAddresses
  },

  requestSync(): void {
    void request({ type: 'network/sync', action: 'start' }).catch(() => {})
  },

  async inspectNextAccountHistory(walletId: string): Promise<NextZcashAccountHistoryInspection> {
    const response = await expectSuccess(
      { type: 'account/inspect-zcash-history', walletId },
      'Unable to inspect Zcash account history'
    )
    const derivationIndex = requireFiniteNumber(
      response,
      'derivationIndex',
      'Wallet Background returned an invalid account index'
    )
    if (!Number.isSafeInteger(derivationIndex) || derivationIndex < 0) {
      throw new Error('Wallet Background returned an invalid account index')
    }
    if (response.status !== 'used' && response.status !== 'unknown') {
      throw new Error('Wallet Background returned an invalid history status')
    }
    const birthdayHeight = response.birthdayHeight
    if (
      birthdayHeight !== undefined &&
      (typeof birthdayHeight !== 'number' ||
        !Number.isSafeInteger(birthdayHeight) ||
        birthdayHeight <= 0)
    ) {
      throw new Error('Wallet Background returned an invalid birthday height')
    }
    return {
      derivationIndex,
      status: response.status,
      ...(birthdayHeight === undefined ? {} : { birthdayHeight })
    }
  },

  async addAccount(
    walletId: string,
    options: {
      readonly accountName?: string
      readonly birthdayHeight?: number
      readonly expectedDerivationIndex?: number
    } = {}
  ): Promise<{ readonly accountId: string; readonly nearNamedAccount: boolean }> {
    const response = await expectSuccess(
      {
        type: 'account/add',
        walletId,
        ...(options.accountName ? { accountName: options.accountName } : {}),
        ...(options.birthdayHeight === undefined ? {} : { birthdayHeight: options.birthdayHeight }),
        ...(options.expectedDerivationIndex === undefined
          ? {}
          : { expectedDerivationIndex: options.expectedDerivationIndex })
      },
      'Account setup failed'
    )
    return {
      accountId: requireString(
        response,
        'accountId',
        'Wallet Background returned an invalid account'
      ),
      nearNamedAccount: response.nearNamedAccount === true
    }
  },

  async switchAccount(walletId: string, accountId: string): Promise<void> {
    await expectSuccess({ type: 'account/switch', walletId, accountId }, 'Account switch failed')
  },

  async removeAccount(
    walletId: string,
    accountId: string,
    verification?: WalletBackupVerification
  ): Promise<void> {
    await expectSuccess(
      { type: 'account/remove', walletId, accountId, ...(verification ? { verification } : {}) },
      'Account cleanup failed'
    )
  },

  async renameAccount(walletId: string, accountId: string, displayName: string): Promise<void> {
    await expectSuccess(
      { type: 'account/rename', walletId, accountId, displayName },
      'Account rename failed'
    )
  },

  async setAccountPinned(walletId: string, accountId: string, pinned: boolean): Promise<void> {
    await expectSuccess(
      { type: 'account/pin', walletId, accountId, pinned },
      'Account preference update failed'
    )
  },

  async setAccountHidden(walletId: string, accountId: string, hidden: boolean): Promise<void> {
    await expectSuccess(
      { type: 'account/hide', walletId, accountId, hidden },
      'Account preference update failed'
    )
  },

  async voting<T>(
    input:
      | {
          readonly action: 'discoverRounds'
          readonly walletId: string
          readonly accountId: string
        }
      | {
          readonly action:
            | 'checkEligibility'
            | 'roundStatus'
            | 'prepareRound'
            | 'roundProposals'
            | 'submitDelegation'
            | 'submitBallot'
            | 'resumeRound'
            | 'clearRound'
          readonly walletId: string
          readonly accountId: string
          readonly roundId: string
          readonly decisions?: readonly BallotDecision[]
        }
  ): Promise<T> {
    const { action: votingAction, ...votingInput } = input
    const response = await expectSuccess(
      {
        type: 'network/voting',
        action: 'run',
        chain: 'zcash',
        operation: votingAction,
        ...votingInput
      },
      'Zcash voting request failed'
    )
    return response.result as T
  }
})
