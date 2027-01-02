import { isZcashHardwareKeySource } from '@/core/wallet/hardware-wallet-data'
import { getFundingSourceUnavailableReason } from '@/core/wallet/funding-source'
import { reportInlineSigningFailure } from '@/lib/inline-signing'
import { backgroundZcashWalletRuntime } from '../chains/zcash/zcash-wallet-runtime'
import {
  connectionHasEvmAuthorization,
  getConnectionAccountRefs,
  getConnectionChainAuthorization,
  type AccountRef
} from '../../core/dapp/dapp-manager'
import { dappManager } from './dapp-runtime'
import { canAutoAuthorize, type DappAccess } from '@/core/dapp/access-policy'
import {
  mergeWorkbenchSiteGrants,
  type WalletConnectedDApp
} from '@/core/dapp/workbench-site-connections'
import { syncScheduler, withTxSyncPause } from '../sync/sync-scheduler'
import type { ZcashWalletCore } from '@/infrastructure/zcash/wallet-core'
import type { AccountData, Network, SendTransactionParams, WalletItem } from '@/types'
import type { FundingSource, Nu8PaymentReview, ZcashProviderAddresses } from '@/types/wallet'
import { toZcashProviderBalance } from '@/core/wallet/balance-summary'
import { UI_CONFIG } from '@/config/extension'
import { SIGNING_ACCOUNT_INDEX, WALLET_CONFIG, ZEC_DECIMALS } from '@/config/wallet'
import { isValidMarginalFeeZats, type FeeTier } from '@/config/fee'
import { marginalFeeForTier } from '@/core/zcash/fee-policy'
import { formatBaseUnitDecimalAmount, parseDisplayUnitAmount } from '@/lib/number-format'
import type { ShieldDepositApproval } from './shield/shield-dapp-handler'
import { prepareTransparentSpend } from '@/core/wallet/transparent-spend-preflight'
import {
  isAccountProjected,
  supportsZcashViewingKeyExport
} from '@/core/wallet/account-network-selection'
import { closeAllPopupWindows } from '../surface/window-manager'
import {
  isAssignedSidePanelPromptSender,
  openExtensionPrompt,
  readPromptSourceWindowId
} from '../surface/extension-prompt-surface'
import { useWalletStore, rehydrateWalletStore } from '@/store/wallet-store'
import { useAccountDataStore, buildAccountKey } from '@/store/account-data-store'
import {
  APPROVAL_WINDOW_TIMEOUT_MS,
  longApprovalTimeoutMs,
  pendingRequestsManager
} from '../surface/pending-requests'
import { getApprovalContext, ZCASH_APPROVAL_ACTIONS } from '../surface/approval-context'
import { getTrustedChainAdapter } from '../chains/index'
import { sleep } from '@/lib/utils'
import { logger } from '@/lib/logger'
import { transactionRecorder } from '../transactions/transaction-recorder'
import { zcashTxMonitor, computeExpiryHeight } from '../chains/zcash/zcash-tx-monitor'
import { catchUpAfterOnChainTx } from '../transactions/tx-sync'
import { checkZcashMcaAccount } from '@/services/chains/zcash/zcash-mca-account'
import { TimeoutError, withTimeout } from '@/lib/async-utils'
import { TRANSACTION_PENDING_MESSAGE } from '@/core/transactions/transaction-status-copy'
import { HARDWARE_SIGN_REQUEST_TTL_MS, openHardwareSignTab } from '@/lib/hardware-tab'
import { fetchCachedIdentity, type IdentitySigningMode } from '@/core/wallet/identity-cache'
import { formatWalletName, getAccountDisplayName } from '@/lib/format'
import {
  getRetryableWalletRpcUserMessage,
  zcashSubmissionFailure,
  isRetryableWalletRpcError,
  WALLET_BUSY_MESSAGE
} from '@/core/zcash/wallet-rpc-errors'
import {
  getShieldableTransparentBalance,
  hasEnoughTransparentBalanceToShield,
  MIN_SHIELDING_BALANCE_MESSAGE
} from '@/core/zcash/shielding'
import {
  isTransactionSubmissionUnknown,
  requireSuccessfulTransfer
} from '@/core/zcash/transfer-result'
import { resolveProviderPayment } from '@/core/zcash/address'
import {
  isOwnExtensionRouteSender,
  parseDAppApprovalResultMessage,
  parseHardwareSignResultMessage,
  type NoirRuntimeEventMessage
} from '@/lib/runtime-message-security'
import { credentialSession } from '../wallet/credential-session'
import { accountContextTransition } from '../account/account-context-transition'
import { DEFAULT_NETWORK } from '@/infrastructure/chains/runtime-network'
import { isStoredAccountNetworkEnabled } from '@/lib/wallet-metadata-storage'
import { getBitcoinChainId, getZcashChainId } from '@/core/chains/registry'
import { getActiveChainEndpointSettings } from '@/infrastructure/chains/active-chain-endpoint-settings'
import { resolveNearRuntimeNetworkConfig } from '@/core/chains/near/runtime-config'
import { resolveSolanaRuntimeNetworkConfig } from '@/core/chains/solana/runtime-config'
import { Caip25ProviderError } from '@/core/dapp/caip25'
import {
  activeDAppSessionAccountMatches,
  selectDAppSessionAccounts,
  type DAppSessionAccountProposal,
  type DAppSessionAccountSelection
} from './dapp-session-accounts'
import { dappExecutionModeRequestGate } from './dapp-execution-mode'
import { type EvmFeeSelection, parseEvmFeeSelection } from '@/core/chains/evm/fee-selection'
import { createConfiguredNearRpcClient } from '@/infrastructure/chains/near/near-configured-rpc-client'
import { ChromeConfidentialFundingStore } from '../confidential/confidential-funding-store'
import { ChromeWorkbenchConnectionStore } from './workbench/workbench-connections'
import {
  approvalDocument,
  dappApprovalMetadata,
  broadcastDappEvent,
  type DappDocument,
  type DAppTabInfo
} from './dapp-document'

function promptSourceOptions(tabInfo: DAppTabInfo): ExternalApprovalOptions {
  return { sourceWindowId: readPromptSourceWindowId(tabInfo) }
}

function requireApprovedZcashFeeQuote(result: {
  readonly marginalFeeZats?: number
  readonly feeQuoteId?: string
  readonly feeTier?: FeeTier
  readonly feeZats?: number
}): { marginalFeeZats: number; feeQuoteId: string; feeTier: FeeTier; feeZats: number } {
  if (
    !isValidMarginalFeeZats(result.marginalFeeZats) ||
    !result.feeQuoteId ||
    (result.feeTier !== 'standard' && result.feeTier !== 'fast') ||
    !Number.isSafeInteger(result.feeZats) ||
    (result.feeZats ?? 0) <= 0
  ) {
    throw new Error('Approved network fee is unavailable. Review the request again.')
  }
  return {
    marginalFeeZats: result.marginalFeeZats,
    feeQuoteId: result.feeQuoteId,
    feeTier: result.feeTier,
    feeZats: result.feeZats as number
  }
}

interface DAppRequest {
  method: string
  params?: any[]
  origin: string
  tabInfo?: DAppTabInfo
}

interface DAppPermission {
  origin: string
  accounts: string[]
  timestamp: number
}

interface DAppApprovalDecision {
  paymentReview?: Nu8PaymentReview
  approved: boolean
  requestId: string
  walletId: string
  accountId: string
  authorizationRevision: number
  marginalFeeZats?: number
  feeQuoteId?: string
  feeTier?: FeeTier
  feeZats?: number
  selectedIds?: string[]
  selectedScopes?: Readonly<Record<string, readonly string[]>>
  transferPrivacyRevision?: number
  signingHostTabId?: number
  signingHostDocumentId?: string
  finishInlinePrompt?: () => void
}

type InlineSigningHost = {
  readonly hostTabId?: number
  readonly hostDocumentId?: string
}

let cancelDismissedInlineSigning: ((host: InlineSigningHost) => void) | undefined

export function setDismissedInlineSigningCanceller(
  cancel: ((host: InlineSigningHost) => void) | undefined
): void {
  cancelDismissedInlineSigning = cancel
}

const CONNECT_APPROVAL_ACTIONS = new Set([
  'connect',
  'evmConnect',
  'bitcoinConnect',
  'solanaConnect',
  'nearConnect',
  'multichainConnect',
  'workbenchConnect'
])

const APPROVAL_ACTION_PREFIXES = Object.freeze({
  zcash: ZCASH_APPROVAL_ACTIONS,
  evm: Object.freeze([
    'evmConnect',
    'evmTransaction',
    'evmPrivateTransfer',
    'evmGasFunding',
    'evmMessage',
    'evmNetwork'
  ]),
  bitcoin: Object.freeze(['bitcoinConnect', 'bitcoinTransaction', 'bitcoinMessage']),
  solana: Object.freeze(['solanaConnect', 'solanaTransaction', 'solanaMessage']),
  near: Object.freeze(['nearConnect', 'nearTransaction', 'nearMessage', 'nearDelegateAction']),
  multichain: Object.freeze([
    'multichainConnect',
    'taskAuthorization',
    'taskFunding',
    'taskKeyExport',
    'workbenchConnect'
  ])
})

/** One account exposed to a dApp through batch (multi-wallet) authorization. */
interface BatchAccount {
  id: string
  label: string
  walletId: string
  accountId: string
  addresses: ZcashProviderAddresses
}

type ZcashAccountSnapshot = ZcashProviderAddresses & { accounts: BatchAccount[] }

function supportsBonsaiIdentity(wallet: WalletItem) {
  return (wallet.keySource ?? 'software') === 'software' && !wallet.privateKeyScope
}

async function providerAddresses(
  wallet: WalletItem,
  account: AccountData
): Promise<ZcashProviderAddresses> {
  const { transparent, shielded } = account.addresses
  if (!supportsBonsaiIdentity(wallet)) return { transparent, shielded }
  const bonsai =
    account.networkAddresses?.[DEFAULT_NETWORK]?.bonsai ||
    (await credentialSession
      .getBonsaiSigner(wallet.id, DEFAULT_NETWORK, account.derivationIndex)
      .then(
        signer => signer.address,
        () => undefined
      ))
  return { transparent, shielded, ...(bonsai && { bonsai }) }
}

interface BatchAccountBalance {
  id: string
  walletId: string
  accountId: string
  balance: ReturnType<typeof toZcashProviderBalance>
  synced: boolean
}

interface BoundZcashAccount {
  readonly authorizedAccounts: readonly AccountRef[]
  readonly walletId: string
  readonly accountId: string
  readonly wallet: WalletItem
  readonly account: AccountData
  readonly revision: number
}

function paymentSourceAddress(bound: BoundZcashAccount, network: Network, source: FundingSource) {
  if (!supportsBonsaiIdentity(bound.wallet))
    throw new Error('NU8 payments require a supported software wallet.')
  const addresses = bound.account.networkAddresses?.[network] ?? bound.account.addresses
  const address =
    addresses[source] ||
    (source === 'bonsai' &&
      useAccountDataStore.getState().getBalance(network, bound.walletId, bound.accountId)
        ?.bonsaiAccount?.defaultAddress)
  if (!address) throw new Error('Payment source is unavailable for this account.')
  return address
}

interface ZcashApprovalContext {
  readonly bound: BoundZcashAccount
  readonly network: Network
  readonly signal: AbortSignal
  readonly assertAuthorized: () => Promise<void>
}

interface ExternalApprovalOptions {
  readonly sourceDocument?: DappDocument
  readonly sourceWindowId?: number
  readonly onNetworkFeeTierChange?: (tier: 'low' | 'standard' | 'fast') => Promise<unknown>
  readonly onEvmFeeSelectionChange?: (selection: EvmFeeSelection) => Promise<unknown>
  readonly onEvmApprovalAmountChange?: (amountRaw: string) => Promise<unknown>
  readonly onEvmFeeTierPreviews?: () => Promise<unknown>
  readonly onEvmTransferPrivacyChange?: (enabled: boolean) => Promise<unknown>
  /** Re-reads chain state and swaps in a fresh review; the page must confirm it again. */
  readonly onReviewRefresh?: () => Promise<unknown>
  readonly cancelOnNetworkFeeTierChangeError?: boolean
  readonly shieldDeposit?: ShieldDepositApproval
  // Runs what the user confirmed in the window itself. A success approves the request and
  // answers the window, which stays open; a failure answers the window and keeps it open.
  readonly onSubmit?: (payload: unknown) => Promise<unknown>
}

export class DAppHandler {
  private readonly boundBalanceRefreshTimes = new Map<string, number>()
  private permissions: Map<string, DAppPermission> = new Map()
  private approvalWindowLaunch: Promise<void> = Promise.resolve()
  private readonly activeConnectApprovals = new Map<
    string,
    { promise: Promise<DAppApprovalDecision>; windowId?: number }
  >()
  private isReady = false
  private initPromise: Promise<void> | null = null

  async initialize(): Promise<void> {
    // If already initialized, return immediately
    if (this.isReady) {
      return
    }

    // If initialization in progress, wait for it
    if (this.initPromise) {
      return this.initPromise
    }

    // Start initialization
    this.initPromise = (async () => {
      await dappManager.initialize()

      // DON'T restore permissions here - will be called explicitly after account ready

      this.isReady = true
    })()

    await this.initPromise
    this.initPromise = null
  }

  /**
   * Restore permissions from persistent storage
   * Called after wallet unlock to repopulate in-memory cache
   */
  async restorePermissionsFromStorage(): Promise<void> {
    const connectedDApps = await dappManager.getAllConnections()
    for (const dapp of connectedDApps) {
      const bound = await this.getBoundZcashAccount(dapp.origin)
      if (bound) this.setPermissionForAccount(dapp.origin, bound.account)
    }
  }

  /**
   * Clear the Zcash permission cache and approvals when its runtime is locked.
   */
  clearPermissions(): void {
    this.permissions.clear()
    // Native accounts can stay unlocked without a Zcash runtime. Global wallet
    // locking cancels every chain's approvals in performWalletLockState.
    pendingRequestsManager.cancelAll(action => APPROVAL_ACTION_PREFIXES.zcash.includes(action))
  }

  async removeAccountReferences(walletId: string, accountId?: string): Promise<void> {
    const zcashOrigins = new Set(
      (await dappManager.getAllConnections())
        .filter(dapp =>
          getConnectionAccountRefs(dapp).some(
            ref =>
              ref.walletId === walletId && (accountId === undefined || ref.accountId === accountId)
          )
        )
        .map(dapp => dapp.origin)
    )
    await new ChromeWorkbenchConnectionStore().deleteByAccount(walletId, accountId)
    const result = await dappManager.removeAccountReferences(walletId, accountId)
    await Promise.all(
      result.affectedOrigins
        .filter(origin => zcashOrigins.has(origin))
        .map(async origin => {
          this.permissions.delete(origin)
          await this.broadcastEvent(origin, 'accountsChanged', null).catch(() => {})
        })
    )
  }

  async clearConnections(): Promise<void> {
    const zcashOrigins = new Set(
      (await dappManager.getAllConnections())
        .filter(dapp => getConnectionAccountRefs(dapp).length > 0)
        .map(dapp => dapp.origin)
    )
    const origins = await dappManager.clearConnections()
    await new ChromeConfidentialFundingStore().clearShieldSiteGrants()
    await new ChromeWorkbenchConnectionStore().clear()
    this.permissions.clear()
    await Promise.all(
      origins
        .filter(origin => zcashOrigins.has(origin))
        .map(origin => this.broadcastEvent(origin, 'accountsChanged', null).catch(() => {}))
    )
  }

  private setPermissionForAccount(origin: string, account: AccountData): void {
    this.permissions.set(origin, {
      origin,
      accounts: [account.addresses.transparent, account.addresses.shielded],
      timestamp: Date.now()
    })
  }

  /**
   * Wait for DAppHandler initialization to complete
   */
  private async waitForReady(): Promise<void> {
    const timeout = 20000
    const start = Date.now()
    while (!this.isReady && Date.now() - start < timeout) {
      await sleep(100)
    }
    if (!this.isReady) {
      throw new Error('DAppHandler initialization timeout')
    }
  }

  async handleRequest(request: DAppRequest): Promise<any> {
    try {
      return await this.dispatchRequest(request)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      // Internal retryable protocol errors (WALLET_DIRTY/SYNC_BUSY/STALE_WALLET_RPC)
      // must not leak to dApps as raw error codes
      if (isRetryableWalletRpcError(msg)) {
        logger.warn(`dApp request ${request.method} hit transient wallet state: ${msg}`)
        throw new Error(WALLET_BUSY_MESSAGE)
      }
      throw err
    }
  }

  private async dispatchRequest(request: DAppRequest): Promise<any> {
    // Guard against requests before ready
    if (!this.isReady) {
      await this.waitForReady()
    }

    const { origin } = request
    if (
      request.method !== 'zcash_getAccounts' &&
      request.method !== 'zcash_requestAccounts' &&
      request.method !== 'zcash_switchNetwork'
    ) {
      await this.syncFirstPartyAccounts(origin, request.tabInfo?.access)
    }

    switch (request.method) {
      case 'zcash_getAccounts':
        return this.getSilentAccounts(origin, request.tabInfo)

      case 'zcash_requestAccounts':
        return this.requestAccounts(origin, request.tabInfo)

      case 'zcash_getBalance':
        return this.getBalance(origin, request.params?.[0]?.accountId)

      case 'zcash_getMaxTransfer':
        return this.getMaxTransfer(origin, request.params?.[0])

      case 'zcash_getPublicKey':
        return this.getPublicKey(origin, request.params?.[0])

      case 'zcash_sendTransaction':
        return this.sendTransaction(
          origin,
          this.validateSendTransactionParams(request.params?.[0]),
          request.tabInfo ?? {}
        )

      case 'zcash_signMessage': {
        const options = request.params?.[1]
        if (
          options != null &&
          (typeof options !== 'object' ||
            Array.isArray(options) ||
            (options.signingMode !== undefined &&
              !['current', 'legacy_index0', 'derived'].includes(options.signingMode)))
        ) {
          throw new Error('Invalid signing mode')
        }
        return this.signMessage(origin, request.params?.[0], options, request.tabInfo ?? {})
      }

      case 'zcash_signBonsaiMessage':
        if (!Array.isArray(request.params) || request.params.length !== 1) {
          throw new Error('Invalid params: expected a single message')
        }
        return this.signBonsaiMessage(origin, request.params[0], request.tabInfo ?? {})

      case 'zcash_getAddresses':
        return this.getAddresses(origin)

      case 'zcash_shieldBonsaiFunds':
        if (request.params?.length) throw new Error('Bonsai shielding does not accept parameters.')
        return this.sendTransaction(origin, 'shieldBonsai', request.tabInfo ?? {})

      case 'zcash_shieldFunds':
        if (request.params?.length) throw new Error('Shielding does not accept parameters.')
        return this.shieldFunds(origin, request.tabInfo ?? {})

      case 'zcash_switchNetwork':
        throw new Error('zcash_switchNetwork is deprecated. Install the testnet extension instead.')

      case 'zcash_checkLendingMcaAccount':
        return this.checkLendingMcaAccount(origin)

      default:
        throw new Error(`Unknown method: ${request.method}`)
    }
  }

  /** Restore first-party consent from public metadata without waking the Zcash core. */
  async getSilentAccounts(
    origin: string,
    tabInfo: DAppTabInfo = {}
  ): Promise<ZcashAccountSnapshot | null> {
    if (!(await credentialSession.hasUnlockSession())) return null
    await rehydrateWalletStore()
    await this.syncFirstPartyAccounts(origin, tabInfo.access)
    return this.getAuthorizedActiveAccountSnapshot(origin)
  }

  private async requestAccounts(
    origin: string,
    tabInfo: DAppTabInfo = {}
  ): Promise<ZcashAccountSnapshot> {
    await rehydrateWalletStore()
    if (!(await this.hasActiveZcashAccount())) {
      throw new Error('The active wallet has no Zcash account.')
    }
    const authorizationRevision = await dappManager.getAuthorizationRevision(origin)
    const proposal = await this.prepareSessionAccountSelection(origin)
    const { approved, selectedIds } = await this.requestUserApprovalWithId(
      origin,
      'connect',
      {
        accounts: proposal.accounts,
        preselectedIds: proposal.preselectedIds,
        ...dappApprovalMetadata(tabInfo)
      },
      promptSourceOptions(tabInfo)
    )
    if (!approved) {
      throw new Error('User rejected the request')
    }
    await accountContextTransition.runActiveOperation(async () => {
      const { authorization } = await this.resolveSessionAccountSelection(
        proposal,
        selectedIds ?? []
      )
      const { accounts, binding } = authorization
      const wallet = useWalletStore.getState().getWallet(binding.walletId)
      if (!isZcashHardwareKeySource(wallet?.keySource)) {
        await credentialSession.getCredentialBinding(binding.walletId)
      }
      await tabInfo.sourceDocument?.check()
      await dappManager.setAuthorizedAccounts(origin, tabInfo, accounts, binding, {
        expectedRevision: authorizationRevision
      })
    })

    const bound = await this.getBoundZcashAccount(origin)
    if (!bound) throw new Error('No authorized Zcash account available')

    await dappManager.updateLastActive(origin)

    const { currentNetwork } = useWalletStore.getState()

    const balance = useAccountDataStore
      .getState()
      .getBalance(currentNetwork, bound.walletId, bound.accountId)
    const state = useWalletStore.getState()
    if (
      state.currentWalletId === bound.walletId &&
      state.currentAccountId === bound.accountId &&
      (!balance || balance.total === '0')
    ) {
      syncScheduler.onRequestSync()
    }

    const snapshot = await this.resolveAccountSnapshot(bound)
    await this.assertApprovedAccountAuthorized(
      origin,
      bound.walletId,
      bound.accountId,
      bound.revision
    )
    this.setPermissionForAccount(origin, bound.account)
    return snapshot
  }

  private async getBalance(origin: string, accountId?: string): Promise<any> {
    const bound = await this.ensurePermission(origin)
    const network = useWalletStore.getState().currentNetwork

    const refreshKey = `${network}:${bound.walletId}:${bound.accountId}`
    const cachedBalance = useAccountDataStore
      .getState()
      .getBalance(network, bound.walletId, bound.accountId)
    if (
      cachedBalance &&
      (syncScheduler.isRunning() || backgroundZcashWalletRuntime.isWalletSyncing(bound.walletId))
    ) {
      await this.ensureApprovedAccountContext(
        origin,
        bound.walletId,
        bound.accountId,
        bound.revision
      )
    } else if (
      !cachedBalance ||
      Date.now() - (this.boundBalanceRefreshTimes.get(refreshKey) ?? 0) >=
        WALLET_CONFIG.SYNC.DAPP_BALANCE_SYNC_STALE_MS
    ) {
      await this.runBoundZcashOperation(bound.walletId, bound.accountId, async () => {
        if (
          cachedBalance &&
          Date.now() - (this.boundBalanceRefreshTimes.get(refreshKey) ?? 0) <
            WALLET_CONFIG.SYNC.DAPP_BALANCE_SYNC_STALE_MS
        )
          return
        await this.ensureApprovedAccountContext(
          origin,
          bound.walletId,
          bound.accountId,
          bound.revision
        )
        await backgroundZcashWalletRuntime.refreshBalances(bound.walletId, {
          canApply: () => {
            const state = useWalletStore.getState()
            return (
              state.currentNetwork === network &&
              state.wallets.some(
                wallet =>
                  wallet.id === bound.walletId &&
                  wallet.accounts.some(account => account.id === bound.accountId)
              )
            )
          }
        })
        await this.ensureApprovedAccountContext(
          origin,
          bound.walletId,
          bound.accountId,
          bound.revision
        )
        this.boundBalanceRefreshTimes.set(refreshKey, Date.now())
      })
    }
    if (!useAccountDataStore.getState().getBalance(network, bound.walletId, bound.accountId)) {
      throw new Error('Zcash balance is unavailable. Try again after the wallet refreshes.')
    }

    const accounts = await this.resolveAccountBalances(bound)
    const currentState = useWalletStore.getState()
    const enabledAccounts: BatchAccountBalance[] = []
    for (const account of accounts) {
      const wallet = currentState.wallets.find(item => item.id === account.walletId)
      const storedAccount = wallet?.accounts.find(item => item.id === account.accountId)
      if (wallet && storedAccount && (await this.isZcashEnabled(wallet, storedAccount))) {
        enabledAccounts.push(account)
      }
    }
    const latestBound = await this.getBoundZcashAccount(origin)
    if (
      useWalletStore.getState().currentNetwork !== network ||
      latestBound?.revision !== bound.revision ||
      latestBound.accountId !== bound.accountId ||
      latestBound.walletId !== bound.walletId
    ) {
      throw new Error('Wallet account or site connection changed. Reconnect and try again.')
    }
    const authorizedAccounts = enabledAccounts.filter(account =>
      latestBound.authorizedAccounts.some(
        ref => ref.walletId === account.walletId && ref.accountId === account.accountId
      )
    )

    // `accountId` is the `${walletId}:${accountId}` key from `accounts`. When the
    // dApp targets a specific authorized account, surface that as the primary;
    // otherwise use the account connected when this request started.
    const primary = authorizedAccounts.find(account =>
      accountId
        ? account.id === accountId
        : account.walletId === bound.walletId && account.accountId === bound.accountId
    )

    return { ...(primary?.balance ?? toZcashProviderBalance()), accounts: authorizedAccounts }
  }

  private async getMaxTransfer(
    origin: string,
    params: unknown
  ): Promise<{ maxAmount: string; fee: string }> {
    const bound = await this.ensurePermission(origin)
    if (!params || typeof params !== 'object') {
      throw new Error('Invalid params: expected an object')
    }

    const input = params as Record<string, unknown>
    if (typeof input.to !== 'string' || input.to.length === 0) {
      throw new Error('Invalid params: "to" must be a non-empty string')
    }
    if (input.memo !== undefined && typeof input.memo !== 'string') {
      throw new Error('Invalid params: "memo" must be a string')
    }
    if (input.memo && new TextEncoder().encode(input.memo as string).length > 512) {
      throw new Error('Invalid params: "memo" exceeds maximum size of 512 bytes')
    }
    if (input.feeTier !== undefined && input.feeTier !== 'standard' && input.feeTier !== 'fast') {
      throw new Error('Invalid params: "feeTier" must be "standard" or "fast"')
    }
    const network = useWalletStore.getState().currentNetwork
    const { fundingSource, nu8 } = resolveProviderPayment(
      input.to,
      network,
      input.fundingSource,
      input.memo
    )
    const destination = input.to
    const feeTier = input.feeTier === 'fast' ? 'fast' : 'standard'
    if (fundingSource === 'bonsai' && feeTier === 'fast')
      throw new Error('Bonsai payments do not support the Fast tier.')
    const estimateMax = (assertRetryScope?: () => void) =>
      this.runBoundZcashOperation(bound.walletId, bound.accountId, async () => {
        await this.ensureApprovedAccountContext(
          origin,
          bound.walletId,
          bound.accountId,
          bound.revision
        )
        const core = await backgroundZcashWalletRuntime.getWalletCore(
          bound.walletId,
          bound.accountId
        )
        const feeQuote = fundingSource === 'bonsai' ? undefined : await core.getFeeQuote()
        assertRetryScope?.()
        const estimate = await backgroundZcashWalletRuntime.estimatePayment(
          bound.walletId,
          bound.accountId,
          core,
          {
            type: 'ESTIMATE_ZCASH_MAX_TRANSFER',
            to: destination,
            ...(fundingSource === 'bonsai'
              ? {
                  fundingSource,
                  sourceAddress: paymentSourceAddress(bound, network, fundingSource)
                }
              : {
                  fundingSource,
                  sourceAddress: nu8
                    ? paymentSourceAddress(bound, network, fundingSource)
                    : undefined,
                  memo: input.memo as string | undefined,
                  marginalFeeZats: marginalFeeForTier(feeTier, feeQuote!.standardMarginalFeeZats),
                  feeQuoteId: feeQuote!.id
                })
          }
        )
        if (!('maxAmountZats' in estimate)) throw new Error('Invalid maximum payment estimate.')
        await this.ensureApprovedAccountContext(
          origin,
          bound.walletId,
          bound.accountId,
          bound.revision
        )
        return {
          maxAmount: formatBaseUnitDecimalAmount(estimate.maxAmountZats, ZEC_DECIMALS),
          fee: formatBaseUnitDecimalAmount(estimate.feeZats, ZEC_DECIMALS)
        }
      })
    return nu8
      ? backgroundZcashWalletRuntime.runPaymentQuoteWithCatchUp(estimateMax, (...scope) =>
          syncScheduler.runTransactionSettlement(...scope)
        )
      : estimateMax()
  }

  private mapToBatchAccount(
    wallet: WalletItem,
    account: AccountData,
    wallets: WalletItem[],
    displayNames: Record<string, string>,
    multiAccount: boolean,
    addresses: ZcashProviderAddresses = {
      transparent: account.addresses.transparent,
      shielded: account.addresses.shielded
    }
  ): BatchAccount {
    const displayName = getAccountDisplayName(wallet.id, account.id, account.name, displayNames)
    const walletDisplayName = formatWalletName(wallet, wallets)
    return {
      id: `${wallet.id}:${account.id}`,
      label: multiAccount ? `${walletDisplayName} · ${displayName}` : walletDisplayName,
      walletId: wallet.id,
      accountId: account.id,
      addresses
    }
  }

  private isZcashEnabled(wallet: WalletItem, account: AccountData): Promise<boolean> {
    if (
      wallet.keySource === 'private-key' &&
      !account.addresses.transparent &&
      !account.addresses.shielded
    ) {
      return Promise.resolve(false)
    }
    return isZcashHardwareKeySource(wallet.keySource) || wallet.keySource === 'private-key'
      ? Promise.resolve(isAccountProjected(wallet, account))
      : isStoredAccountNetworkEnabled(wallet.id, account.id, DEFAULT_NETWORK, 'zcash')
  }

  private async hasActiveZcashAccount(): Promise<boolean> {
    const { wallets, currentWalletId, currentAccountId } = useWalletStore.getState()
    const wallet = wallets.find(item => item.id === currentWalletId)
    const account = backgroundZcashWalletRuntime.getCurrentAccount()
    if (!wallet || !account || !(await this.isZcashEnabled(wallet, account))) return false

    const latest = useWalletStore.getState()
    return (
      latest.currentWalletId === currentWalletId && latest.currentAccountId === currentAccountId
    )
  }

  private getZcashAccountReference(accounts: readonly AccountRef[]) {
    const { currentWalletId, currentAccountId } = useWalletStore.getState()
    return accounts.find(
      ref => ref.walletId === currentWalletId && ref.accountId === currentAccountId
    )
  }

  private async getBoundZcashAccount(origin: string): Promise<BoundZcashAccount | null> {
    if (!(await credentialSession.hasUnlockSession())) return null
    await rehydrateWalletStore()
    const chainId = getZcashChainId(DEFAULT_NETWORK)
    const authorization = await dappManager.getAuthorization(origin, chainId)
    const reference = this.getZcashAccountReference(authorization.accounts)
    if (!reference) return null
    const wallet = useWalletStore.getState().wallets.find(item => item.id === reference.walletId)
    const account = wallet?.accounts.find(item => item.id === reference.accountId)
    if (!wallet || !account || !(await this.isZcashEnabled(wallet, account))) return null
    if (!(await credentialSession.hasUnlockSession())) return null
    const latest = await dappManager.getAuthorization(origin, chainId)
    if (latest.revision !== authorization.revision) return null
    const latestReference = this.getZcashAccountReference(latest.accounts)
    if (latestReference?.walletId !== wallet.id || latestReference.accountId !== account.id)
      return null
    return {
      authorizedAccounts: latest.accounts,
      walletId: wallet.id,
      accountId: account.id,
      wallet,
      account,
      revision: authorization.revision
    }
  }

  /** Every non-hidden account across all wallets — populates the batch approval picker. */
  private async buildAllSelectableAccounts(): Promise<BatchAccount[]> {
    const { wallets, accountDisplayNames } = useWalletStore.getState()
    const out: BatchAccount[] = []
    for (const wallet of wallets) {
      const visible = wallet.accounts.filter(a => !a.isHidden)
      for (const account of visible) {
        if (!(await this.isZcashEnabled(wallet, account))) continue
        out.push(
          this.mapToBatchAccount(
            wallet,
            account,
            wallets,
            accountDisplayNames,
            visible.length > 1,
            await providerAddresses(wallet, account)
          )
        )
      }
    }
    return out
  }

  /** Every account across all wallets for the first-party zkNoir application. */
  private async buildAllWalletAccounts(): Promise<BatchAccount[]> {
    const { wallets, accountDisplayNames } = useWalletStore.getState()
    const out: BatchAccount[] = []
    for (const wallet of wallets) {
      for (const account of wallet.accounts) {
        if (!(await this.isZcashEnabled(wallet, account))) continue
        out.push(
          this.mapToBatchAccount(
            wallet,
            account,
            wallets,
            accountDisplayNames,
            wallet.accounts.length > 1
          )
        )
      }
    }
    return out
  }

  /** Keep the trusted first-party connection synchronized without opening Connect approval. */
  private async syncFirstPartyAccounts(origin: string, access?: DappAccess): Promise<void> {
    if (!canAutoAuthorize(origin, access) || !(await dappManager.canAutoConnect(origin))) return
    if (!(await this.hasActiveZcashAccount())) return
    if (!(await credentialSession.hasUnlockSession())) {
      throw new Error('Wallet is locked')
    }

    if (!(await dappManager.canAutoConnect(origin))) {
      throw new Error('Not authorized. Call zcash_requestAccounts first.')
    }
    const authorizationRevision = await dappManager.getAuthorizationRevision(origin)
    await rehydrateWalletStore()
    const accounts = await this.buildAllWalletAccounts()
    if (accounts.length === 0) {
      throw new Error('No wallets available to authorize')
    }
    const { currentWalletId, currentAccountId, currentNetwork, wallets } = useWalletStore.getState()
    const activeWallet = wallets.find(wallet => wallet.id === currentWalletId)
    const current = activeWallet?.accounts.find(account => account.id === currentAccountId)
    if (
      !currentWalletId ||
      !current ||
      !activeWallet ||
      !(await this.isZcashEnabled(activeWallet, current))
    ) {
      throw new Error('The active Zcash account is unavailable.')
    }

    const existingConnection = await dappManager.getConnection(origin)
    const existingIds = new Set(
      (await dappManager.getAuthorizedAccounts(origin)).map(
        account => `${account.walletId}:${account.accountId}`
      )
    )
    const accountSetChanged =
      existingIds.size !== accounts.length || accounts.some(account => !existingIds.has(account.id))

    const previous = accounts.find(
      account =>
        account.walletId === existingConnection?.boundWalletId &&
        account.accountId === existingConnection.boundAccountId
    )
    if (existingConnection?.boundWalletId && existingConnection.boundAccountId && !previous) return

    const binding =
      previous ??
      accounts.find(
        account => account.walletId === currentWalletId && account.accountId === current.id
      ) ??
      accounts[0]
    if (!existingConnection || accountSetChanged) {
      await this.persistAuthorized(
        origin,
        accounts,
        binding,
        {},
        {
          automatic: true,
          expectedRevision: authorizationRevision
        }
      )
    }

    const bound = await this.getBoundZcashAccount(origin)
    const unlocked = await credentialSession.hasUnlockSession()
    const state = useWalletStore.getState()
    if (
      bound?.revision !== authorizationRevision ||
      !unlocked ||
      state.currentWalletId !== currentWalletId ||
      state.currentAccountId !== currentAccountId ||
      state.currentNetwork !== currentNetwork
    ) {
      throw new Error('Wallet account changed. Reconnect and try again.')
    }
    this.setPermissionForAccount(origin, bound.account)
  }

  /** Resolve persisted batch authorization into live descriptors, skipping pruned accounts. */
  private async resolveAccounts(
    bound: BoundZcashAccount,
    includeBonsai = false
  ): Promise<BatchAccount[]> {
    const { wallets, accountDisplayNames } = useWalletStore.getState()
    const out: BatchAccount[] = []
    for (const { walletId, accountId } of bound.authorizedAccounts) {
      const wallet = wallets.find(w => w.id === walletId)
      const account = wallet?.accounts.find(a => a.id === accountId)
      if (!wallet || !account) continue
      if (!(await this.isZcashEnabled(wallet, account))) continue
      const multiAccount = wallet.accounts.filter(a => !a.isHidden).length > 1
      out.push(
        this.mapToBatchAccount(
          wallet,
          account,
          wallets,
          accountDisplayNames,
          multiAccount,
          includeBonsai ? await providerAddresses(wallet, account) : undefined
        )
      )
    }
    const primaryIndex = out.findIndex(
      account => account.walletId === bound.walletId && account.accountId === bound.accountId
    )
    if (primaryIndex > 0) out.unshift(...out.splice(primaryIndex, 1))
    return out
  }

  private async resolveAccountSnapshot(bound: BoundZcashAccount): Promise<ZcashAccountSnapshot> {
    const accounts = await this.resolveAccounts(bound, true)
    const primary = accounts[0]
    if (primary?.walletId !== bound.walletId || primary.accountId !== bound.accountId) {
      throw new Error('No authorized Zcash account available')
    }
    return { ...primary.addresses, accounts }
  }

  /** Cached balances for every authorized account; locked/unsynced report `synced: false`. */
  private async resolveAccountBalances(bound: BoundZcashAccount): Promise<BatchAccountBalance[]> {
    const accounts = await this.resolveAccounts(bound)
    if (accounts.length === 0) return []

    const { currentNetwork: network } = useWalletStore.getState()
    const locked = !(await credentialSession.hasUnlockSession())

    return accounts.map(({ id, walletId, accountId }) => {
      const cached = locked
        ? null
        : useAccountDataStore.getState().getBalance(network, walletId, accountId)
      return {
        id,
        walletId,
        accountId,
        balance: toZcashProviderBalance(cached),
        synced: Boolean(cached)
      }
    })
  }

  async prepareSessionAccountSelection(origin: string): Promise<DAppSessionAccountProposal> {
    await rehydrateWalletStore()
    if (!(await credentialSession.hasUnlockSession())) {
      throw new Caip25ProviderError(4100, 'Unlock Noir Wallet before connecting this site.')
    }
    const currentWalletId = useWalletStore.getState().currentWalletId
    const current = backgroundZcashWalletRuntime.getCurrentAccount()
    if (!currentWalletId || !current) throw new Error('The active wallet has no Zcash account.')
    const available = await this.buildAllSelectableAccounts()
    const active = available.find(
      account => account.walletId === currentWalletId && account.accountId === current.id
    )
    if (!active) throw new Error('The active wallet has no Zcash account.')
    const { accounts: existing } = await dappManager.getAuthorization(
      origin,
      getZcashChainId(DEFAULT_NETWORK)
    )
    const accounts = available.map(account =>
      Object.freeze({
        id: account.id,
        label: account.label,
        address: account.addresses.shielded,
        addresses: account.addresses,
        reference: Object.freeze({ walletId: account.walletId, accountId: account.accountId }),
        required: account.id === active.id
      })
    )
    return Object.freeze({
      chainId: getZcashChainId(DEFAULT_NETWORK),
      chainName: DEFAULT_NETWORK === 'mainnet' ? 'Zcash' : 'Zcash Testnet',
      iconChain: 'zec',
      accounts: Object.freeze(accounts),
      preselectedIds: Object.freeze(
        accounts
          .filter(
            item =>
              item.required ||
              existing.some(
                account =>
                  account.walletId === item.reference.walletId &&
                  account.accountId === item.reference.accountId
              )
          )
          .map(item => item.id)
      ),
      activeReference: Object.freeze({ walletId: currentWalletId, accountId: current.id }),
      activeAddress: active.addresses.shielded
    })
  }

  async getSessionAccountAddresses({ walletId, accountId }: AccountRef) {
    const wallet = useWalletStore.getState().getWallet(walletId)
    const account = wallet?.accounts.find(item => item.id === accountId)
    if (!wallet || !account || account.isHidden || !(await this.isZcashEnabled(wallet, account))) {
      throw new Error('The selected Zcash accounts changed. Review the connection request again.')
    }
    return providerAddresses(wallet, account)
  }

  async resolveSessionAccountSelection(
    proposal: DAppSessionAccountProposal,
    selectedIds: readonly string[]
  ): Promise<DAppSessionAccountSelection> {
    if (!(await credentialSession.hasUnlockSession())) {
      throw new Caip25ProviderError(4100, 'Unlock Noir Wallet before connecting this site.')
    }
    const currentWalletId = useWalletStore.getState().currentWalletId
    const current = backgroundZcashWalletRuntime.getCurrentAccount()
    if (
      proposal.activeReference &&
      (!currentWalletId ||
        !current ||
        !activeDAppSessionAccountMatches(proposal, {
          reference: { walletId: currentWalletId, accountId: current.id },
          address: current.addresses.shielded
        }))
    ) {
      throw new Error('The active Zcash account changed. Review the connection request again.')
    }
    for (const id of selectedIds) {
      const option = proposal.accounts.find(item => item.id === id)
      const reviewed = option?.addresses
      const actual = option && (await this.getSessionAccountAddresses(option.reference))
      if (
        !reviewed ||
        !actual ||
        reviewed.shielded !== actual.shielded ||
        reviewed.transparent !== actual.transparent ||
        reviewed.bonsai !== actual.bonsai
      ) {
        throw new Error('The selected Zcash accounts changed. Review the connection request again.')
      }
    }
    return selectDAppSessionAccounts(proposal, selectedIds)
  }

  async getSessionAccounts(origin: string): Promise<readonly string[]> {
    const bound = await this.getBoundZcashAccount(origin)
    if (!bound) return Object.freeze([])
    const accounts = await this.resolveAccounts(bound)
    if (
      !(await this.isAuthorizedZcashAccountCurrent(
        origin,
        bound.walletId,
        bound.accountId,
        bound.revision
      ))
    ) {
      return Object.freeze([])
    }
    return Object.freeze(accounts.map(account => account.addresses.shielded))
  }

  /** Persist the user's authorized account selection for `origin`. */
  private async persistAuthorized(
    origin: string,
    chosen: BatchAccount[],
    binding: BatchAccount,
    tabInfo: DAppTabInfo,
    authorization?: { readonly automatic?: boolean; readonly expectedRevision?: number }
  ): Promise<void> {
    await dappManager.setAuthorizedAccounts(
      origin,
      tabInfo,
      chosen.map(a => ({ walletId: a.walletId, accountId: a.accountId })),
      { walletId: binding.walletId, accountId: binding.accountId },
      authorization
    )
  }

  private async getPublicKey(origin: string, options?: { signingMode?: IdentitySigningMode }) {
    const bound = await this.ensurePermission(origin)
    const mode = options?.signingMode ?? 'current'
    if (mode !== 'current' && mode !== 'legacy_index0' && mode !== 'derived') {
      throw new Error('Invalid signing mode')
    }
    const network = useWalletStore.getState().currentNetwork
    const { walletId, accountId, account, revision } = bound
    const hardware = isZcashHardwareKeySource(bound.wallet.keySource)
    if (hardware && mode === 'derived') {
      throw new Error('Derived identities are not supported by hardware wallets.')
    }
    const identity = await fetchCachedIdentity(
      network,
      walletId,
      account,
      mode,
      (index, addressIndex) => {
        if (!hardware) {
          return credentialSession.getZcashPublicKey(walletId, network, index, addressIndex)
        }
        return this.runBoundZcashIdentityOperation(origin, bound, core =>
          backgroundZcashWalletRuntime.getHardwarePublicKey(core, account, addressIndex)
        )
      }
    )
    if (
      network !== useWalletStore.getState().currentNetwork ||
      !(await this.isAuthorizedZcashAccountCurrent(origin, walletId, accountId, revision))
    ) {
      throw new Error('Wallet account or site connection changed. Reconnect and try again.')
    }
    return identity
  }

  private validateSendTransactionParams(params: unknown) {
    if (!params || typeof params !== 'object') {
      throw new Error('Invalid params: expected an object')
    }
    const p = params as Record<string, unknown>
    if (typeof p.to !== 'string' || p.to.length === 0) {
      throw new Error('Invalid params: "to" must be a non-empty string')
    }
    if (typeof p.amount !== 'string' || p.amount.length === 0) {
      throw new Error('Invalid params: "amount" must be a non-empty string')
    }
    if (p.type !== undefined) {
      throw new Error('Invalid params: "type" field is not supported; use "fundingSource".')
    }
    if (p.memo !== undefined && typeof p.memo !== 'string') {
      throw new Error('Invalid params: "memo" must be a string')
    }
    if (p.memo && new TextEncoder().encode(p.memo as string).length > 512) {
      throw new Error('Invalid params: "memo" exceeds maximum size of 512 bytes')
    }
    if (p.marginalFeeZats !== undefined) {
      throw new Error(
        'Invalid params: "marginalFeeZats" is not accepted; the fee tier is selected in the wallet.'
      )
    }
    const { fundingSource, nu8 } = resolveProviderPayment(
      p.to,
      useWalletStore.getState().currentNetwork,
      p.fundingSource,
      p.memo
    )
    if (nu8) parseDisplayUnitAmount(p.amount, ZEC_DECIMALS)

    const amount = Number(p.amount)
    if (!Number.isFinite(amount) || amount <= 0) {
      throw new Error('Invalid params: "amount" must be a positive number')
    }
    const decimals = p.amount.includes('.') ? p.amount.split('.')[1].length : 0
    if (decimals > 8) {
      throw new Error('Invalid params: "amount" exceeds maximum precision of 8 decimal places')
    }

    return { to: p.to, amount: p.amount, memo: p.memo, fundingSource, nu8 }
  }

  private validateSignMessageParam(message: unknown): asserts message is string {
    if (typeof message !== 'string' || message.length === 0) {
      throw new Error('Invalid params: message must be a non-empty string')
    }
    if (message.length > 10000) {
      throw new Error('Invalid params: message exceeds maximum length of 10000 characters')
    }
  }

  private async sendTransaction(
    origin: string,
    payment: ReturnType<DAppHandler['validateSendTransactionParams']> | 'shieldBonsai',
    tabInfo: DAppTabInfo
  ): Promise<string> {
    const input = payment === 'shieldBonsai' ? undefined : payment
    const txType = input ? 'send' : 'shield'
    const fundingSource = input?.fundingSource ?? 'bonsai'
    const { decision, params, review, network } = await this.withZcashApprovalContext(
      origin,
      tabInfo,
      () => this.ensurePermission(origin),
      async context => {
        const { bound, network, assertAuthorized } = context
        const { walletId, accountId, account } = bound
        const sourceAddress =
          !input || input.nu8 ? paymentSourceAddress(bound, network, fundingSource) : undefined
        const to = input?.to ?? (account.networkAddresses?.[network] ?? account.addresses).shielded
        if (!to) throw new Error('Shielded address unavailable.')
        let bonsaiReview: Nu8PaymentReview | undefined
        let amount = input?.amount
        if (fundingSource === 'bonsai' && sourceAddress) {
          const quote = await backgroundZcashWalletRuntime.runPaymentQuoteWithCatchUp(
            assertRetryScope =>
              this.runBoundZcashOperation(walletId, accountId, async () => {
                const core = await backgroundZcashWalletRuntime.getWalletCore(walletId, accountId)
                await assertAuthorized()
                assertRetryScope?.()
                return backgroundZcashWalletRuntime.estimatePayment(walletId, accountId, core, {
                  fundingSource,
                  sourceAddress,
                  to,
                  ...(input
                    ? { type: 'ESTIMATE_ZCASH_TRANSFER_FEE', amount: input.amount }
                    : { type: 'ESTIMATE_ZCASH_MAX_TRANSFER' })
                })
              }),
            (...scope) => syncScheduler.runTransactionSettlement(...scope)
          )
          if (
            !('amountZats' in quote) ||
            !quote.quoteId ||
            !/^[1-9]\d*$/.test(quote.feeZats) ||
            !Number.isSafeInteger(Number(quote.feeZats)) ||
            (input && quote.amountZats !== parseDisplayUnitAmount(input.amount, ZEC_DECIMALS))
          ) {
            throw new Error('Invalid Bonsai transfer quote.')
          }
          amount = formatBaseUnitDecimalAmount(quote.amountZats, ZEC_DECIMALS)
          bonsaiReview = {
            intent: 'payment',
            sourceAddress,
            max: !input,
            feeZats: quote.feeZats,
            quoteId: quote.quoteId
          }
        }
        if (!amount) throw new Error('Missing payment amount.')
        const params = { to, amount, fundingSource, memo: input?.memo }
        const decision = await this.requestUserApprovalWithId(
          origin,
          input ? 'sendTransaction' : 'shieldFunds',
          {
            ...params,
            sourceAddress,
            bonsaiFeeZats: bonsaiReview?.feeZats,
            ...dappApprovalMetadata(tabInfo)
          },
          { ...promptSourceOptions(tabInfo), zcashContext: context }
        )
        if (!decision.approved) throw new Error('User rejected the transaction')
        const review = bonsaiReview ?? decision.paymentReview
        if (
          sourceAddress &&
          (!review ||
            review.sourceAddress !== sourceAddress ||
            review.feeZats !== String(decision.feeZats))
        ) {
          throw new Error('Payment changed. Review the transaction again.')
        }
        return { decision, params, review, network }
      }
    )
    const { requestId, walletId, accountId, authorizationRevision } = decision
    const approvedFee =
      fundingSource === 'bonsai' ? undefined : requireApprovedZcashFeeQuote(decision)

    // Hardware wallets sign in a dedicated tab; the tab
    // records the transaction and reports the result back
    const wallet = useWalletStore.getState().getWallet(walletId)
    const unavailable = getFundingSourceUnavailableReason(wallet?.keySource, fundingSource)
    if (unavailable) throw new Error(unavailable)
    if (isZcashHardwareKeySource(wallet?.keySource)) {
      if (review || !approvedFee)
        throw new Error('NU8 payments require a supported software wallet.')
      await this.ensureApprovedAccountContext(origin, walletId, accountId, authorizationRevision)
      await tabInfo.sourceDocument?.check()
      return this.sendTransactionViaHardware(
        origin,
        params,
        requestId,
        walletId,
        accountId,
        authorizationRevision,
        approvedFee.marginalFeeZats,
        approvedFee.feeQuoteId,
        approvedFee.feeTier
      )
    }

    const assertPrepared = review
      ? await backgroundZcashWalletRuntime.prepareNu8Send(
          walletId,
          accountId,
          height => syncScheduler.runTransactionSettlement(network, walletId, accountId, height),
          () =>
            !tabInfo.sourceDocument?.signal.aborted &&
            useWalletStore.getState().currentNetwork === network
        )
      : undefined
    return this.runBoundZcashOperation(walletId, accountId, async () => {
      await this.ensureApprovedAccountContext(origin, walletId, accountId, authorizationRevision)
      const txParams: SendTransactionParams = {
        ...params,
        marginalFeeZats: approvedFee?.marginalFeeZats,
        feeQuoteId: approvedFee?.feeQuoteId
      }

      const accountKey = buildAccountKey(network, walletId, accountId)

      const sourceAccount = useWalletStore.getState().getAccount(walletId, accountId)
      if (!sourceAccount) throw new Error('Wallet account no longer available')
      const approvedAccountIndex = sourceAccount.derivationIndex
      const fromAddress = review?.sourceAddress ?? sourceAccount.addresses[fundingSource] ?? ''
      let transactionId: string | undefined
      let broadcastHash: string | undefined

      try {
        const walletCore = await backgroundZcashWalletRuntime.getWalletCore(walletId, accountId)
        assertPrepared?.()
        const approvedFeeZats = String(decision.feeZats)
        const feeZec = formatBaseUnitDecimalAmount(approvedFeeZats, ZEC_DECIMALS)

        const tx = await transactionRecorder.addTransaction({
          accountKey,
          transaction: {
            txHash: '',
            status: 'pending',
            type: txType,
            nu8: review,
            amount: params.amount,
            to: params.to,
            from: fromAddress,
            fromType: fundingSource,
            memo: params.memo || '',
            fee: feeZec,
            timestamp: Date.now(),
            network,
            notified: false
          }
        })
        transactionId = tx.id
        const claim =
          review &&
          (await transactionRecorder.claimBackgroundSend({
            accountKey,
            transactionId: tx.id,
            review,
            authorize: record =>
              backgroundZcashWalletRuntime.authorizeNu8Payment({
                walletId,
                accountId,
                record,
                txType,
                send: txParams,
                review,
                marginalFeeZats: txParams.marginalFeeZats,
                feeQuoteId: txParams.feeQuoteId
              })
          }))
        if (review && !claim?.execution) throw new Error('Payment is already being processed.')
        await this.ensureApprovedAccountContext(origin, walletId, accountId, authorizationRevision)
        await tabInfo.sourceDocument?.check()
        assertPrepared?.()
        const transferResult = await walletCore.sendTransaction(
          txParams,
          approvedFeeZats,
          undefined,
          approvedAccountIndex,
          { accountKey, transactionId: tx.id },
          fundingSource === 'transparent',
          claim?.execution
        )
        const { txHash: hash, txHashes } = requireSuccessfulTransfer(transferResult)
        broadcastHash = hash
        const expiryHeight = await computeExpiryHeight(() =>
          withTimeout(walletCore.getLatestBlock(), 3_000, 'Transaction expiry height')
        )

        try {
          await transactionRecorder.updateTransaction(accountKey, tx.id, {
            txHash: hash,
            expiryHeight,
            ...(txHashes.length > 1
              ? { chainHashes: txHashes.map(txHash => ({ hash: txHash, chain: 'Zcash' })) }
              : {})
          })
        } catch {
          logger.warn('dApp send post-broadcast record update deferred', walletId, accountId)
        }

        try {
          await zcashTxMonitor.addTransaction({
            txHash: hash,
            accountKey,
            walletId,
            accountId,
            transactionId: tx.id,
            amount: params.amount,
            type: txType,
            expiryHeight
          })
        } catch {
          logger.warn('dApp send post-broadcast monitoring deferred', walletId, accountId)
        }

        void catchUpAfterOnChainTx(walletId, accountId).catch(err => {
          logger.warn('Post-send catch-up failed, scheduling sync retry', walletId, accountId)
          console.error('[DAppHandler] catchUpAfterOnChainTx failed:', err)
          backgroundZcashWalletRuntime.requestSync()
        })
      } catch (error) {
        if (!broadcastHash) {
          const uncertain = isTransactionSubmissionUnknown(error)
          const pending = uncertain || error instanceof TimeoutError
          if (transactionId && uncertain) {
            await getTrustedChainAdapter({
              family: 'zcash',
              capability: 'recovery',
              scope: zcashTxMonitor
            }).recovery.recoverUncertainSend(
              { accountKey, walletId, accountId },
              transactionId,
              error
            )
          } else if (transactionId && !pending) {
            await transactionRecorder
              .updateTransaction(accountKey, transactionId, zcashSubmissionFailure(error), {
                onlyIfUnsubmitted: true
              })
              .catch(() => {})
          }
          const userMessage = pending
            ? TRANSACTION_PENDING_MESSAGE
            : getRetryableWalletRpcUserMessage(
                error instanceof Error ? error.message : 'Transaction failed'
              )
          chrome.runtime
            .sendMessage({
              type: 'DAPP_TX_RESULT',
              requestId,
              success: false,
              error: userMessage,
              ...(pending ? { completionPending: true } : {})
            })
            .catch(() => {})
          throw new Error(userMessage)
        }
      }
      chrome.runtime
        .sendMessage({ type: 'DAPP_TX_RESULT', requestId, success: true, txHash: broadcastHash })
        .catch(() => {})
      return broadcastHash
    })
  }

  /**
   * Approved dApp transaction on a hardware wallet: hand off to the signing
   * tab, which builds the PCZT, records the transaction and reports back via
   * HW_SIGN_RESULT. Resolves with the txid for the dApp.
   */
  private async sendTransactionViaHardware(
    origin: string,
    params: Omit<ReturnType<DAppHandler['validateSendTransactionParams']>, 'nu8'>,
    dappRequestId: string,
    walletId: string,
    accountId: string,
    authorizationRevision: number,
    marginalFeeZats: number,
    feeQuoteId: string,
    feeTier: FeeTier
  ): Promise<string> {
    const tab = await openHardwareSignTab({
      kind: 'send',
      walletId,
      accountId,
      to: params.to,
      amount: params.amount,
      memo: params.memo,
      dappRequestId,
      authorizationRevision,
      origin,
      fundingSource: params.fundingSource,
      marginalFeeZats,
      feeQuoteId,
      feeTier
    })
    const hardwareTabId = tab.id
    if (typeof hardwareTabId !== 'number' || !Number.isInteger(hardwareTabId)) {
      throw new Error('Hardware signing tab was created without an ID')
    }

    return new Promise<string>((resolve, reject) => {
      let settled = false

      const settle = (result: { txHash?: string; error?: string }) => {
        if (settled) return
        settled = true
        chrome.runtime.onMessage.removeListener(onMessage)
        chrome.tabs.onRemoved.removeListener(onTabRemoved)
        clearTimeout(timer)

        // Keep the approval window (if still open) in sync with the outcome
        chrome.runtime
          .sendMessage({
            type: 'DAPP_TX_RESULT',
            requestId: dappRequestId,
            success: !!result.txHash,
            txHash: result.txHash,
            error: result.error
          })
          .catch(() => {})

        if (result.txHash) {
          resolve(result.txHash)
        } else {
          reject(new Error(result.error || 'Transaction failed'))
        }
      }

      const onMessage = (msg: unknown, sender: chrome.runtime.MessageSender) => {
        if (
          !isOwnExtensionRouteSender(sender, chrome.runtime.id, '/hardware/sign', {
            tabId: hardwareTabId
          })
        ) {
          return
        }

        let result
        try {
          result = parseHardwareSignResultMessage(msg, dappRequestId)
        } catch {
          return
        }
        settle(
          result.success
            ? { txHash: result.txHash }
            : { error: result.error || 'Transaction failed' }
        )
      }

      const onTabRemoved = (tabId: number) => {
        if (tabId === tab.id) {
          settle({ error: 'User cancelled the transaction' })
        }
      }

      // Don't close the tab on timeout: the user may still be signing, and
      // the tab records/broadcasts independently. The dApp just stops waiting.
      const timer = setTimeout(() => {
        settle({ error: 'Hardware signing timed out' })
      }, HARDWARE_SIGN_REQUEST_TTL_MS)

      chrome.runtime.onMessage.addListener(onMessage)
      chrome.tabs.onRemoved.addListener(onTabRemoved)
    })
  }

  private async withZcashApprovalContext<Result>(
    origin: string,
    { signal, sourceDocument }: DAppTabInfo,
    resolveAccount: () => Promise<BoundZcashAccount | null>,
    operation: (context: ZcashApprovalContext) => Promise<Result>
  ): Promise<Result> {
    const epoch = await credentialSession.getUnlockEpoch()
    if (!epoch) throw new Error('Wallet is locked. Unlock and try again.')
    const bound = await resolveAccount()
    if (!bound) throw new Error('Not authorized. Connect this site to Zcash first.')
    const state = useWalletStore.getState()
    const { currentNetwork: network, currentWalletId, currentAccountId } = state
    const { derivationIndex } = bound.account
    const accountContext = new AbortController()
    const signals = [accountContext.signal]
    if (signal) signals.push(signal)
    if (sourceDocument) signals.push(sourceDocument.signal)
    const requestSignal = AbortSignal.any(signals)
    const matchesContext = (current: typeof state) =>
      current.currentNetwork === network &&
      current.currentWalletId === currentWalletId &&
      current.currentAccountId === currentAccountId
    const assertAuthorized = async () => {
      await sourceDocument?.check()
      const current = await this.getBoundZcashAccount(origin)
      const currentEpoch = await credentialSession.getUnlockEpoch()
      requestSignal.throwIfAborted()
      if (
        currentEpoch !== epoch ||
        !matchesContext(useWalletStore.getState()) ||
        current?.walletId !== bound.walletId ||
        current.accountId !== bound.accountId ||
        current.revision !== bound.revision ||
        current.account.derivationIndex !== derivationIndex ||
        current.wallet.keySource !== bound.wallet.keySource ||
        Boolean(current.wallet.privateKeyScope) !== Boolean(bound.wallet.privateKeyScope)
      ) {
        throw new Error('Wallet account or site connection changed. Review a new request.')
      }
    }

    const unsubscribe = useWalletStore.subscribe(current => {
      if (!matchesContext(current)) {
        accountContext.abort(new Error('Wallet account or network changed. Review a new request.'))
      }
    })
    try {
      await assertAuthorized()
      const result = await operation({ bound, network, signal: requestSignal, assertAuthorized })
      await assertAuthorized()
      return result
    } finally {
      unsubscribe()
    }
  }

  async exportViewingKey(
    origin: string,
    signal: AbortSignal,
    sourceDocument?: DappDocument
  ): Promise<string> {
    return this.withZcashApprovalContext(
      origin,
      { signal, sourceDocument },
      () => this.getBoundZcashAccount(origin),
      async context => {
        const { bound } = context
        if (!supportsZcashViewingKeyExport(bound.wallet, bound.account, context.network)) {
          throw new Error('Zcash viewing key is unavailable for this account')
        }
        const decision = await this.createUserApprovalWithId(
          origin,
          'exportViewingKey',
          {
            accountName: getAccountDisplayName(
              bound.walletId,
              bound.accountId,
              bound.account.name,
              useWalletStore.getState().accountDisplayNames
            )
          },
          { sourceDocument, zcashContext: context }
        )
        context.signal.throwIfAborted()
        if (!decision.approved) throw new Error('User rejected the viewing key request')
        await context.assertAuthorized()
        return backgroundZcashWalletRuntime.exportViewingKey(bound.walletId, bound.accountId)
      }
    )
  }

  private async signBonsaiMessage(origin: string, message: unknown, tabInfo: DAppTabInfo) {
    this.validateSignMessageParam(message)
    if (/[\uD800-\uDFFF]/u.test(message)) throw new Error('Invalid Unicode message')
    return this.withZcashApprovalContext(
      origin,
      tabInfo,
      () => this.ensurePermission(origin),
      async context => {
        const { walletId, accountId, wallet, account } = context.bound
        if (!supportsBonsaiIdentity(wallet)) {
          throw new Error('Quantum-Safe message signing requires a software seed wallet.')
        }
        const { network } = context
        const signer = await credentialSession.getBonsaiSigner(
          walletId,
          network,
          account.derivationIndex
        )
        const expectedAddress = account.networkAddresses?.[network]?.bonsai
        if (expectedAddress && signer.address !== expectedAddress) {
          throw new Error('Quantum-Safe address does not match the authorized account.')
        }
        const decision = await this.requestUserApprovalWithId(
          origin,
          'signMessage',
          {
            ...dappApprovalMetadata(tabInfo),
            message,
            signingMode: 'bonsai',
            network,
            address: signer.address,
            accountName: getAccountDisplayName(
              walletId,
              accountId,
              account.name,
              useWalletStore.getState().accountDisplayNames
            )
          },
          { ...promptSourceOptions(tabInfo), zcashContext: context }
        )
        context.signal.throwIfAborted()
        if (!decision.approved) throw new Error('User rejected the signature request')
        return accountContextTransition.runActiveOperation(async () => {
          await context.assertAuthorized()
          const { address, pubkey, signature } = await signer.sign(
            message,
            context.assertAuthorized
          )
          if (address !== signer.address) throw new Error('Quantum-Safe signing address changed.')
          return {
            signingMode: 'bonsai',
            algorithm: 'bonsai',
            signatureEncoding: 'base64',
            network,
            address,
            pubkey,
            signature
          }
        })
      }
    )
  }

  private async signMessage(
    origin: string,
    message: string,
    options: { signingMode?: IdentitySigningMode } | undefined,
    tabInfo: DAppTabInfo
  ) {
    this.validateSignMessageParam(message)
    const bound = await this.ensurePermission(origin)
    if (isZcashHardwareKeySource(bound.wallet.keySource)) {
      throw new Error('Message signing is not supported by hardware wallets.')
    }

    const { approved, walletId, accountId, authorizationRevision } =
      await this.requestUserApprovalWithId(
        origin,
        'signMessage',
        { message, ...dappApprovalMetadata(tabInfo) },
        promptSourceOptions(tabInfo)
      )

    if (!approved) {
      throw new Error('User rejected the signature request')
    }

    return this.runBoundZcashIdentityOperation(
      origin,
      { walletId, accountId, revision: authorizationRevision },
      walletCore => {
        const account = useWalletStore.getState().getAccount(walletId, accountId)
        if (!account) throw new Error('Wallet account no longer available')
        tabInfo.sourceDocument?.signal.throwIfAborted()
        return getTrustedChainAdapter({
          family: 'zcash',
          capability: 'signing',
          scope: {
            core: walletCore,
            approvedAccountIndex: account.derivationIndex,
            derivedAccountIndex: SIGNING_ACCOUNT_INDEX
          }
        }).signing.signMessage({ message, mode: options?.signingMode })
      }
    )
  }

  private async getAddresses(origin: string): Promise<ZcashProviderAddresses> {
    const bound = await this.ensurePermission(origin)
    const addresses = await providerAddresses(bound.wallet, bound.account)
    await this.assertApprovedAccountAuthorized(
      origin,
      bound.walletId,
      bound.accountId,
      bound.revision
    )
    return addresses
  }

  private async shieldFunds(origin: string, tabInfo: DAppTabInfo): Promise<string> {
    const bound = await this.ensurePermission(origin)

    const wallet = bound.wallet
    if (isZcashHardwareKeySource(wallet?.keySource)) {
      throw new Error('Shield is not supported via dApp for hardware wallets.')
    }

    const { currentNetwork } = useWalletStore.getState()
    const balance = useAccountDataStore
      .getState()
      .getBalance(currentNetwork, bound.walletId, bound.accountId)

    const {
      requestId,
      approved,
      walletId,
      accountId,
      authorizationRevision,
      marginalFeeZats,
      feeQuoteId,
      feeTier,
      feeZats
    } = await this.requestUserApprovalWithId(
      origin,
      'shieldFunds',
      {
        amount: getShieldableTransparentBalance(balance),
        ...dappApprovalMetadata(tabInfo)
      },
      promptSourceOptions(tabInfo)
    )

    if (!approved) {
      throw new Error('User rejected the shield request')
    }
    const approvedFee = requireApprovedZcashFeeQuote({
      marginalFeeZats,
      feeQuoteId,
      feeTier,
      feeZats
    })

    return this.runBoundZcashOperation(walletId, accountId, async () => {
      await this.ensureApprovedAccountContext(origin, walletId, accountId, authorizationRevision)
      let txPaused = false
      const accountKey = buildAccountKey(currentNetwork, walletId, accountId)
      const approvedAccount = useWalletStore.getState().getAccount(walletId, accountId)
      if (!approvedAccount) throw new Error('Wallet account no longer available')
      const approvedAccountIndex = approvedAccount.derivationIndex
      let transactionId: string | undefined
      let broadcastHash: string | undefined
      try {
        syncScheduler.pauseForTx()
        txPaused = true

        const syncIdle = await syncScheduler.waitForWalletSyncIdle(
          walletId,
          WALLET_CONFIG.SYNC.MAX_BLOCKING_WAIT_MS
        )
        if (!syncIdle) {
          throw new Error('Wallet is syncing. Please try again after sync completes.')
        }

        const walletCore = await backgroundZcashWalletRuntime.getWalletCore(walletId, accountId)
        const latestTransparentBalance = getShieldableTransparentBalance(
          await prepareTransparentSpend(walletCore, undefined, approvedAccountIndex)
        )
        if (!hasEnoughTransparentBalanceToShield(latestTransparentBalance)) {
          throw new Error(MIN_SHIELDING_BALANCE_MESSAGE)
        }
        const feeEstimate = await walletCore.estimateShieldFee(
          approvedFee.marginalFeeZats,
          approvedFee.feeQuoteId
        )
        if (
          feeEstimate.feeQuote.id !== approvedFee.feeQuoteId ||
          feeEstimate.feeZats !== String(approvedFee.feeZats)
        ) {
          throw new Error('Network fee changed. Review the shield request again.')
        }
        const feeZec = formatBaseUnitDecimalAmount(feeEstimate.feeZats, ZEC_DECIMALS)
        const tx = await transactionRecorder.addTransaction({
          accountKey,
          transaction: {
            txHash: '',
            status: 'pending',
            type: 'shield',
            amount: latestTransparentBalance,
            to: approvedAccount?.addresses.shielded ?? '',
            from: approvedAccount?.addresses.transparent ?? '',
            fromType: 'transparent',
            memo: 'Shielding transparent funds',
            fee: feeZec,
            timestamp: Date.now(),
            network: currentNetwork,
            notified: false
          }
        })
        transactionId = tx.id
        await this.ensureApprovedAccountContext(origin, walletId, accountId, authorizationRevision)
        await tabInfo.sourceDocument?.check()
        const shieldResult = await walletCore.shieldFunds(
          approvedFee.marginalFeeZats,
          approvedAccountIndex,
          undefined,
          approvedFee.feeQuoteId
        )
        const { txid } = shieldResult
        broadcastHash = txid
        const amount = shieldResult.amount ?? latestTransparentBalance
        const expiryHeight = await computeExpiryHeight(() =>
          withTimeout(walletCore.getLatestBlock(), 3_000, 'Transaction expiry height')
        )

        try {
          await transactionRecorder.updateTransaction(accountKey, tx.id, {
            txHash: txid,
            amount,
            expiryHeight
          })
        } catch {
          logger.warn('dApp shield post-broadcast record update deferred', walletId, accountId)
        }

        try {
          await zcashTxMonitor.addTransaction({
            txHash: txid,
            accountKey,
            walletId,
            accountId,
            transactionId: tx.id,
            amount,
            type: 'shield',
            expiryHeight
          })
        } catch {
          logger.warn('dApp shield post-broadcast monitoring deferred', walletId, accountId)
        }

        void catchUpAfterOnChainTx(walletId, accountId).catch(err => {
          logger.warn('Post-shield catch-up failed', walletId, accountId)
          console.error('[DAppHandler] catchUpAfterOnChainTx failed:', err)
          backgroundZcashWalletRuntime.requestSync()
        })

        chrome.runtime
          .sendMessage({ type: 'DAPP_TX_RESULT', requestId, success: true, txHash: txid })
          .catch(() => {})

        return txid
      } catch (err: any) {
        if (broadcastHash) {
          chrome.runtime
            .sendMessage({
              type: 'DAPP_TX_RESULT',
              requestId,
              success: true,
              txHash: broadcastHash
            })
            .catch(() => {})
          return broadcastHash
        }
        if (err instanceof TimeoutError) {
          chrome.runtime
            .sendMessage({
              type: 'DAPP_TX_RESULT',
              requestId,
              success: false,
              error: TRANSACTION_PENDING_MESSAGE,
              completionPending: true
            })
            .catch(() => {})
          throw new Error(TRANSACTION_PENDING_MESSAGE)
        }
        if (transactionId) {
          await transactionRecorder
            .updateTransaction(accountKey, transactionId, zcashSubmissionFailure(err))
            .catch(() => {})
        }
        const rawMessage = err?.message || 'Shield failed'
        const userMessage = getRetryableWalletRpcUserMessage(rawMessage)

        chrome.runtime
          .sendMessage({ type: 'DAPP_TX_RESULT', requestId, success: false, error: userMessage })
          .catch(() => {})

        throw new Error(userMessage)
      } finally {
        if (txPaused) {
          syncScheduler.resumeAfterTx()
        }
      }
    })
  }

  private async checkLendingMcaAccount(origin: string) {
    const bound = await this.ensurePermission(origin)
    if (isZcashHardwareKeySource(bound.wallet.keySource)) {
      throw new Error('Lending identities are not supported by hardware wallets.')
    }
    if (DEFAULT_NETWORK !== 'mainnet') return null
    const { walletId, accountId, revision } = bound
    return accountContextTransition.runActiveOperation(async () => {
      await this.ensureApprovedAccountContext(origin, walletId, accountId, revision)
      const network = resolveNearRuntimeNetworkConfig(
        DEFAULT_NETWORK,
        getActiveChainEndpointSettings()
      )
      const result = await checkZcashMcaAccount(
        walletId,
        accountId,
        async mode => {
          await this.ensureApprovedAccountContext(origin, walletId, accountId, revision)
          const identity = await fetchCachedIdentity(
            DEFAULT_NETWORK,
            walletId,
            bound.account,
            mode === 'legacy' ? 'legacy_index0' : mode,
            (index, addressIndex) =>
              credentialSession.getZcashPublicKey(walletId, DEFAULT_NETWORK, index, addressIndex)
          )
          return identity.pubkey
        },
        createConfiguredNearRpcClient(network)
      )
      await this.ensureApprovedAccountContext(origin, walletId, accountId, revision)
      return result
    })
  }

  /**
   * True when the wallet's active account must not be exposed to `origin`.
   * The explicit authorized set is the source of truth. Connections that
   * predate it may use their single-account binding; missing associations
   * fail closed and require a fresh approval.
   */
  async getAuthorizedActiveAccountSnapshot(origin: string): Promise<ZcashAccountSnapshot | null> {
    const bound = await this.getBoundZcashAccount(origin)
    if (!bound) return null
    const snapshot = await this.resolveAccountSnapshot(bound)
    const latestBound = await this.getBoundZcashAccount(origin)
    if (
      latestBound?.revision !== bound.revision ||
      latestBound.walletId !== bound.walletId ||
      latestBound.accountId !== bound.accountId
    )
      return null

    return snapshot
  }

  async isAuthorizedZcashAccountCurrent(
    origin: string,
    walletId: string,
    accountId: string,
    authorizationRevision: number
  ): Promise<boolean> {
    const bound = await this.getBoundZcashAccount(origin)
    return (
      bound?.walletId === walletId &&
      bound.accountId === accountId &&
      bound.revision === authorizationRevision
    )
  }

  private async ensurePermission(origin: string): Promise<BoundZcashAccount> {
    if (await dappManager.isRevoked(origin)) {
      this.permissions.delete(origin)
      throw new Error('Not authorized. Call zcash_requestAccounts first.')
    }
    const bound = await this.getBoundZcashAccount(origin)
    if (!bound) {
      this.permissions.delete(origin)
      throw new Error('Not authorized. Call zcash_requestAccounts first.')
    }
    this.setPermissionForAccount(origin, bound.account)
    return bound
  }

  private async runBoundZcashOperation<T>(
    walletId: string,
    accountId: string,
    operation: () => Promise<T>
  ): Promise<T> {
    return accountContextTransition.runActiveOperationWhenReady(
      whenReady => withTxSyncPause(walletId, whenReady),
      async () => {
        await backgroundZcashWalletRuntime.prepareDAppAccount(walletId, accountId)
        return await operation()
      }
    )
  }

  private async runBoundZcashIdentityOperation<T extends object>(
    origin: string,
    {
      walletId,
      accountId,
      revision
    }: Pick<BoundZcashAccount, 'walletId' | 'accountId' | 'revision'>,
    operation: (core: ZcashWalletCore) => Promise<T>
  ): Promise<T> {
    const run = async (core?: ZcashWalletCore) => {
      await this.ensureApprovedAccountContext(origin, walletId, accountId, revision)
      const result = await operation(
        core ?? (await backgroundZcashWalletRuntime.getWalletCore(walletId, accountId))
      )
      await this.ensureApprovedAccountContext(origin, walletId, accountId, revision)
      return result
    }

    const ready = await accountContextTransition.runActiveOperation(async () => {
      const core = backgroundZcashWalletRuntime.getReadyAccountCore(walletId, accountId)
      return core ? run(core) : null
    })
    return ready ?? this.runBoundZcashOperation(walletId, accountId, run)
  }

  private async ensureApprovedAccountContext(
    origin: string,
    walletId: string,
    accountId: string,
    authorizationRevision?: number
  ): Promise<void> {
    const bound = await this.ensurePermission(origin)
    await this.assertApprovedAccountAuthorized(origin, walletId, accountId, authorizationRevision)
    if (bound.walletId !== walletId || bound.accountId !== accountId) {
      throw new Error('The site account changed. Review the request again.')
    }
    if (!(await this.isZcashEnabled(bound.wallet, bound.account))) {
      throw new Error('The active Zcash account is unavailable.')
    }
    if (
      !isZcashHardwareKeySource(bound.wallet.keySource) &&
      (backgroundZcashWalletRuntime.isLocked() || !(await credentialSession.hasUnlockSession()))
    ) {
      throw new Error('Wallet is locked. Unlock and review the request again.')
    }
  }

  private async assertApprovedAccountAuthorized(
    origin: string,
    walletId: string,
    accountId: string,
    authorizationRevision?: number
  ): Promise<void> {
    const authorization = await dappManager.getAuthorization(
      origin,
      getZcashChainId(DEFAULT_NETWORK)
    )
    const reference = this.getZcashAccountReference(authorization.accounts)
    if (
      (authorizationRevision !== undefined && authorization.revision !== authorizationRevision) ||
      reference?.walletId !== walletId ||
      reference.accountId !== accountId
    ) {
      this.permissions.delete(origin)
      throw new Error('Wallet account or site connection changed. Reconnect and try again.')
    }
  }

  async requestExternalApproval(
    origin: string,
    action: string,
    data?: unknown,
    options?: ExternalApprovalOptions
  ): Promise<{
    readonly approved: boolean
    readonly requestId: string
    readonly selectedIds?: readonly string[]
    readonly selectedScopes?: Readonly<Record<string, readonly string[]>>
    readonly transferPrivacyRevision?: number
    readonly signingHost?: { readonly hostTabId?: number; readonly hostDocumentId?: string }
    readonly reportSigningFailure?: (error: unknown) => Promise<void>
    readonly finishInlinePrompt?: () => void
  }> {
    const result = await this.requestUserApprovalWithId(origin, action, data, options)
    const { signingHostTabId: hostTabId, signingHostDocumentId: hostDocumentId } = result
    return Object.freeze({
      approved: result.approved,
      requestId: result.requestId,
      ...(result.selectedIds === undefined
        ? {}
        : { selectedIds: Object.freeze([...result.selectedIds]) }),
      ...(result.selectedScopes === undefined
        ? {}
        : { selectedScopes: Object.freeze({ ...result.selectedScopes }) }),
      ...(result.transferPrivacyRevision === undefined
        ? {}
        : { transferPrivacyRevision: result.transferPrivacyRevision }),
      ...(hostTabId === undefined && hostDocumentId === undefined
        ? {}
        : {
            signingHost: Object.freeze(
              hostTabId === undefined ? { hostDocumentId } : { hostTabId }
            ),
            reportSigningFailure: (error: unknown) =>
              reportInlineSigningFailure(hostTabId, error, hostDocumentId)
          }),
      ...(result.finishInlinePrompt === undefined
        ? {}
        : { finishInlinePrompt: result.finishInlinePrompt })
    })
  }

  async broadcastProviderEvent(
    origin: string,
    chainId: NoirRuntimeEventMessage['chainId'],
    eventName: NoirRuntimeEventMessage['eventName'],
    data: unknown
  ): Promise<void> {
    await this.broadcastEvent(origin, eventName, data, chainId)
  }

  cancelPendingApprovals(
    origin: string,
    chainId: 'zcash' | 'evm' | 'bitcoin' | 'solana' | 'near' | 'multichain'
  ): number {
    const actions = APPROVAL_ACTION_PREFIXES[chainId]
    return pendingRequestsManager.cancelOrigin(origin, action => actions.includes(action))
  }

  countPendingApprovalsForContext(
    walletId: string,
    accountId: string,
    chainId: 'zcash' | 'evm' | 'bitcoin' | 'near'
  ): number {
    const actions = APPROVAL_ACTION_PREFIXES[chainId]
    return pendingRequestsManager.countContext(walletId, accountId, action =>
      actions.includes(action)
    )
  }

  cancelPendingApprovalsForContext(
    walletId: string,
    accountId: string,
    chainId: 'zcash' | 'evm' | 'bitcoin' | 'near'
  ): number {
    const actions = APPROVAL_ACTION_PREFIXES[chainId]
    return pendingRequestsManager.cancelContextMatching(walletId, accountId, action =>
      actions.includes(action)
    )
  }

  private async requestUserApprovalWithId(
    origin: string,
    action: string,
    data?: any,
    options?: ExternalApprovalOptions & { readonly zcashContext?: ZcashApprovalContext }
  ): Promise<DAppApprovalDecision> {
    if (data?.[approvalDocument]) {
      const { [approvalDocument]: sourceDocument, ...payload } = data
      options = { ...options, sourceDocument }
      data = payload
    }
    if (!CONNECT_APPROVAL_ACTIONS.has(action)) {
      return this.createUserApprovalWithId(origin, action, data, options)
    }

    const state = useWalletStore.getState()
    const key = JSON.stringify([
      origin,
      options?.sourceDocument?.id,
      action,
      state.currentNetwork,
      state.currentWalletId,
      backgroundZcashWalletRuntime.getCurrentAccount()?.id,
      data
    ])
    const active = this.activeConnectApprovals.get(key)
    if (active) {
      if (active.windowId !== undefined) {
        await chrome.windows.update(active.windowId, { focused: true }).catch(() => {})
      }
      return active.promise
    }

    const entry = {} as { promise: Promise<DAppApprovalDecision>; windowId?: number }
    entry.promise = this.createUserApprovalWithId(origin, action, data, options, windowId => {
      entry.windowId = windowId
    })
    this.activeConnectApprovals.set(key, entry)
    try {
      return await entry.promise
    } finally {
      if (this.activeConnectApprovals.get(key) === entry) {
        this.activeConnectApprovals.delete(key)
      }
    }
  }

  private async createUserApprovalWithId(
    origin: string,
    action: string,
    data?: any,
    options?: ExternalApprovalOptions & {
      readonly zcashContext?: ZcashApprovalContext
    },
    onWindowCreated?: (windowId: number) => void
  ): Promise<DAppApprovalDecision> {
    const zcashContext = options?.zcashContext
    const sourceDocument = options?.sourceDocument
    const sourceSignal = zcashContext?.signal ?? sourceDocument?.signal
    const bound =
      zcashContext?.bound ??
      (action !== 'connect' && APPROVAL_ACTION_PREFIXES.zcash.includes(action)
        ? await this.getBoundZcashAccount(origin)
        : null)
    if (action !== 'connect' && APPROVAL_ACTION_PREFIXES.zcash.includes(action) && !bound) {
      throw new Error('Wallet account or site connection changed. Reconnect and try again.')
    }
    const capturedWalletId = bound?.walletId ?? useWalletStore.getState().currentWalletId ?? ''
    const capturedAccountId =
      bound?.accountId ?? backgroundZcashWalletRuntime.getCurrentAccount()?.id ?? ''
    const capturedNetwork = zcashContext?.network ?? useWalletStore.getState().currentNetwork
    let releaseLaunch = () => {}
    const nextLaunch = new Promise<void>(resolve => {
      releaseLaunch = resolve
    })
    const previousLaunch = this.approvalWindowLaunch
    this.approvalWindowLaunch = nextLaunch
    await previousLaunch
    let authorizationRevision = 0
    let requestId = ''
    const windowWidth = UI_CONFIG.DAPP_WINDOW.WIDTH
    const windowHeight = UI_CONFIG.DAPP_WINDOW.HEIGHT
    try {
      await zcashContext?.assertAuthorized()
      authorizationRevision =
        zcashContext?.bound.revision ?? (await dappManager.getAuthorizationRevision(origin))
      const executionModeRequestToken =
        capturedWalletId &&
        capturedAccountId &&
        APPROVAL_ACTION_PREFIXES.evm.some(candidate => candidate === action)
          ? dappExecutionModeRequestGate.capture({
              network: DEFAULT_NETWORK,
              keyDomainId: capturedWalletId,
              accountId: capturedAccountId
            })
          : null

      if (executionModeRequestToken) {
        await dappExecutionModeRequestGate.waitForStable(executionModeRequestToken)
      }
      await sourceDocument?.check()
      pendingRequestsManager.cancelAll()
      await closeAllPopupWindows()
      if (executionModeRequestToken) {
        await dappExecutionModeRequestGate.waitForStable(executionModeRequestToken)
      }

      requestId = pendingRequestsManager.create(
        origin,
        action,
        data,
        capturedWalletId,
        capturedAccountId,
        capturedNetwork,
        authorizationRevision
      )

      sourceSignal?.throwIfAborted()
    } catch (error) {
      if (requestId) pendingRequestsManager.cancel(requestId)
      releaseLaunch()
      throw error
    }

    let decision: Promise<DAppApprovalDecision> | undefined
    try {
      await openExtensionPrompt({
        sourceWindowId: options?.sourceWindowId,
        route: `/approval?requestId=${requestId}`,
        popupUrl: `index.html#approval?requestId=${requestId}`,
        width: windowWidth,
        height: windowHeight,
        failureMessage: 'Wallet approval window could not be opened.',
        onReady(session) {
          if (session.surface === 'popup') onWindowCreated?.(session.windowId)
          decision = new Promise<DAppApprovalDecision>((resolve, reject) => {
            let finished = false
            let feeUpdateInFlight = false
            let submitInFlight = false
            let timeoutId: ReturnType<typeof setTimeout>
            let removeCancellationListener = () => {}
            let keptInlineHost: InlineSigningHost | undefined

            const onSourceLeft = () => finish(false)
            const shieldDeposit = options?.shieldDeposit
            const assertActive = () => {
              sourceSignal?.throwIfAborted()
              if (finished || !pendingRequestsManager.get(requestId)) {
                throw new Error('Approval request is no longer active')
              }
            }

            /** Keep both timers on one fixed deadline so repeated requests never accumulate. */
            const extendApprovalWindow = (updatedData?: unknown): number | null => {
              if (
                updatedData !== undefined &&
                (updatedData === null ||
                  typeof updatedData !== 'object' ||
                  (updatedData as { stationPaysGas?: unknown }).stationPaysGas !== true)
              ) {
                return null
              }
              const deadline = pendingRequestsManager.extend(requestId)
              if (deadline === null) return null
              clearTimeout(timeoutId)
              timeoutId = setTimeout(() => finish(false), Math.max(0, deadline - Date.now()))
              return deadline
            }

            const finish = (
              approved: boolean,
              extras?: {
                marginalFeeZats?: number
                feeQuoteId?: string
                feeTier?: FeeTier
                feeZats?: number
                selectedIds?: string[]
                selectedScopes?: Readonly<Record<string, readonly string[]>>
                transferPrivacyRevision?: number
                signingHostTabId?: number
                signingHostDocumentId?: string
              },
              failure?: Error
            ) => {
              if (finished) return
              finished = true
              clearTimeout(timeoutId)
              sourceSignal?.removeEventListener('abort', onSourceLeft)
              removeCancellationListener()
              chrome.runtime.onMessage.removeListener(messageListener)
              const paymentReview = pendingRequestsManager.get(requestId)?.paymentReview
              pendingRequestsManager.complete(requestId)
              if (!approved) session.finish()
              if (failure) {
                reject(failure)
                return
              }
              const keptInline =
                approved &&
                (extras?.signingHostTabId !== undefined ||
                  extras?.signingHostDocumentId !== undefined)
              let finishInlinePrompt: (() => void) | undefined
              if (keptInline) {
                keptInlineHost = {
                  ...(extras?.signingHostTabId === undefined
                    ? {}
                    : { hostTabId: extras.signingHostTabId }),
                  ...(extras?.signingHostDocumentId === undefined
                    ? {}
                    : { hostDocumentId: extras.signingHostDocumentId })
                }
                let inlinePromptFinished = false
                finishInlinePrompt = () => {
                  if (inlinePromptFinished) return
                  inlinePromptFinished = true
                  session.finish()
                }
              }
              resolve({
                approved,
                requestId,
                walletId: capturedWalletId,
                accountId: capturedAccountId,
                authorizationRevision,
                paymentReview,
                marginalFeeZats: extras?.marginalFeeZats,
                feeQuoteId: extras?.feeQuoteId,
                feeTier: extras?.feeTier,
                feeZats: extras?.feeZats,
                selectedIds: extras?.selectedIds,
                selectedScopes: extras?.selectedScopes,
                transferPrivacyRevision: extras?.transferPrivacyRevision,
                signingHostTabId: extras?.signingHostTabId,
                signingHostDocumentId: extras?.signingHostDocumentId,
                finishInlinePrompt
              })
            }

            const messageListener = (
              msg: unknown,
              sender: chrome.runtime.MessageSender,
              sendResponse: (response?: unknown) => void
            ): boolean | undefined => {
              const acceptsSender =
                session.surface === 'side-panel'
                  ? isAssignedSidePanelPromptSender(sender, session)
                  : isOwnExtensionRouteSender(sender, chrome.runtime.id, '/approval', {
                      windowId: session.windowId
                    })
              if (!acceptsSender) return

              if (
                shieldDeposit &&
                msg &&
                typeof msg === 'object' &&
                Reflect.get(msg, 'type') === 'REFRESH_SHIELD_DEPOSIT_FEE' &&
                Reflect.get(msg, 'requestId') === requestId
              ) {
                void shieldDeposit
                  .refresh()
                  .then(review => {
                    assertActive()
                    sendResponse(review)
                  })
                  .catch(error =>
                    sendResponse({
                      error: error instanceof Error ? error.message : 'Fee unavailable'
                    })
                  )
                return true
              }

              if (
                typeof msg === 'object' &&
                msg !== null &&
                !Array.isArray(msg) &&
                Reflect.get(msg, 'type') === 'DAPP_APPROVAL_EXTEND' &&
                Reflect.get(msg, 'requestId') === requestId &&
                (action === 'evmTransaction' || action === 'nearTransaction')
              ) {
                sendResponse({ success: extendApprovalWindow() !== null })
                return
              }

              if (
                typeof msg === 'object' &&
                msg !== null &&
                !Array.isArray(msg) &&
                Reflect.get(msg, 'type') === 'DAPP_APPROVAL_REFRESH' &&
                Reflect.get(msg, 'requestId') === requestId &&
                action === 'nearTransaction' &&
                options?.onReviewRefresh
              ) {
                if (feeUpdateInFlight) {
                  sendResponse({ error: 'Wait for the network fee update to complete' })
                  return false
                }
                feeUpdateInFlight = true
                void Promise.resolve()
                  .then(() => options.onReviewRefresh?.())
                  .then(updatedData => {
                    feeUpdateInFlight = false
                    if (finished || !pendingRequestsManager.updateData(requestId, updatedData)) {
                      sendResponse({ error: 'Approval request is no longer active' })
                      return
                    }
                    // A refreshed Station review keeps its longer window.
                    extendApprovalWindow(updatedData)
                    sendResponse({ data: updatedData })
                  })
                  .catch(error => {
                    feeUpdateInFlight = false
                    sendResponse({
                      error: error instanceof Error ? error.message : 'Review refresh failed'
                    })
                  })
                return true
              }

              if (
                typeof msg === 'object' &&
                msg !== null &&
                !Array.isArray(msg) &&
                Reflect.get(msg, 'type') === 'DAPP_NETWORK_FEE_TIER_CHANGE' &&
                Reflect.get(msg, 'requestId') === requestId &&
                (Reflect.get(msg, 'feeTier') === 'low' ||
                  Reflect.get(msg, 'feeTier') === 'standard' ||
                  Reflect.get(msg, 'feeTier') === 'fast') &&
                options?.onNetworkFeeTierChange
              ) {
                if (feeUpdateInFlight) {
                  sendResponse({ error: 'Wait for the network fee update to complete' })
                  return false
                }
                const feeTier = Reflect.get(msg, 'feeTier') as 'low' | 'standard' | 'fast'
                feeUpdateInFlight = true
                void Promise.resolve()
                  .then(() => options.onNetworkFeeTierChange?.(feeTier))
                  .then(updatedData => {
                    feeUpdateInFlight = false
                    if (finished || !pendingRequestsManager.updateData(requestId, updatedData)) {
                      sendResponse({ error: 'Approval request is no longer active' })
                      return
                    }
                    // A review that became Station-paid needs the longer window.
                    extendApprovalWindow(updatedData)
                    sendResponse({ data: updatedData })
                  })
                  .catch(error => {
                    feeUpdateInFlight = false
                    if (options.cancelOnNetworkFeeTierChangeError) {
                      pendingRequestsManager.cancel(requestId)
                    }
                    sendResponse({
                      error: error instanceof Error ? error.message : 'Network fee update failed'
                    })
                  })
                return true
              }

              if (
                typeof msg === 'object' &&
                msg !== null &&
                !Array.isArray(msg) &&
                Reflect.get(msg, 'type') === 'DAPP_EVM_TRANSFER_PRIVACY_CHANGE' &&
                Reflect.get(msg, 'requestId') === requestId &&
                options?.onEvmTransferPrivacyChange
              ) {
                const enabled = Reflect.get(msg, 'enabled')
                if (typeof enabled !== 'boolean') {
                  sendResponse({ error: 'Invalid transfer privacy selection' })
                  return false
                }
                if (feeUpdateInFlight) {
                  sendResponse({ error: 'Wait for the network fee update to complete' })
                  return false
                }
                feeUpdateInFlight = true
                void Promise.resolve()
                  .then(() => options.onEvmTransferPrivacyChange?.(enabled))
                  .then(updatedData => {
                    feeUpdateInFlight = false
                    if (finished || !pendingRequestsManager.updateData(requestId, updatedData)) {
                      sendResponse({ error: 'Approval request is no longer active' })
                      return
                    }
                    // A review that became Station-paid needs the longer window.
                    extendApprovalWindow(updatedData)
                    sendResponse({ data: updatedData })
                  })
                  .catch(error => {
                    feeUpdateInFlight = false
                    if (finished || !pendingRequestsManager.get(requestId)) {
                      sendResponse({ error: 'Approval request is no longer active' })
                      return
                    }
                    sendResponse({
                      error:
                        error instanceof Error ? error.message : 'Transfer privacy update failed'
                    })
                  })
                return true
              }

              if (
                typeof msg === 'object' &&
                msg !== null &&
                !Array.isArray(msg) &&
                Reflect.get(msg, 'type') === 'DAPP_EVM_FEE_TIER_PREVIEWS' &&
                Reflect.get(msg, 'requestId') === requestId &&
                options?.onEvmFeeTierPreviews
              ) {
                void Promise.resolve()
                  .then(() => options.onEvmFeeTierPreviews?.())
                  .then(previews => {
                    sendResponse(
                      finished ? { error: 'Approval request is no longer active' } : { previews }
                    )
                  })
                  .catch(error => {
                    sendResponse({
                      error: error instanceof Error ? error.message : 'Fee preview failed'
                    })
                  })
                return true
              }

              if (
                typeof msg === 'object' &&
                msg !== null &&
                !Array.isArray(msg) &&
                Reflect.get(msg, 'type') === 'DAPP_EVM_FEE_SELECTION_CHANGE' &&
                Reflect.get(msg, 'requestId') === requestId &&
                options?.onEvmFeeSelectionChange
              ) {
                let feeSelection: EvmFeeSelection
                try {
                  feeSelection = parseEvmFeeSelection(Reflect.get(msg, 'feeSelection'))
                } catch (error) {
                  sendResponse({
                    error: error instanceof Error ? error.message : 'Invalid EVM fee selection'
                  })
                  return false
                }
                if (feeUpdateInFlight) {
                  sendResponse({ error: 'Wait for the network fee update to complete' })
                  return false
                }
                feeUpdateInFlight = true
                void Promise.resolve()
                  .then(() => options.onEvmFeeSelectionChange?.(feeSelection))
                  .then(updatedData => {
                    feeUpdateInFlight = false
                    if (finished || !pendingRequestsManager.updateData(requestId, updatedData)) {
                      sendResponse({ error: 'Approval request is no longer active' })
                      return
                    }
                    // A review that became Station-paid needs the longer window.
                    extendApprovalWindow(updatedData)
                    sendResponse({ data: updatedData })
                  })
                  .catch(error => {
                    feeUpdateInFlight = false
                    sendResponse({
                      error: error instanceof Error ? error.message : 'Network fee update failed'
                    })
                  })
                return true
              }

              if (
                typeof msg === 'object' &&
                msg !== null &&
                !Array.isArray(msg) &&
                Reflect.get(msg, 'type') === 'DAPP_APPROVAL_SUBMIT' &&
                Reflect.get(msg, 'requestId') === requestId &&
                options?.onSubmit
              ) {
                if (submitInFlight) {
                  sendResponse({ error: 'Wait for the request in progress to finish' })
                  return false
                }
                submitInFlight = true
                void Promise.resolve()
                  .then(() => options.onSubmit?.(Reflect.get(msg, 'payload')))
                  .then(data => {
                    submitInFlight = false
                    if (finished) {
                      sendResponse({ error: 'Approval request is no longer active' })
                      return
                    }
                    finish(true)
                    sendResponse({ data })
                  })
                  .catch(error => {
                    submitInFlight = false
                    sendResponse({
                      error:
                        error instanceof Error ? error.message : 'The request did not go through'
                    })
                  })
                return true
              }

              if (
                typeof msg === 'object' &&
                msg !== null &&
                !Array.isArray(msg) &&
                Reflect.get(msg, 'type') === 'DAPP_EVM_APPROVAL_AMOUNT_CHANGE' &&
                Reflect.get(msg, 'requestId') === requestId &&
                options?.onEvmApprovalAmountChange
              ) {
                const amountRaw = Reflect.get(msg, 'amountRaw')
                if (typeof amountRaw !== 'string' || !/^(?:0|[1-9][0-9]{0,77})$/.test(amountRaw)) {
                  sendResponse({ error: 'Invalid spending cap' })
                  return false
                }
                if (feeUpdateInFlight) {
                  sendResponse({ error: 'Wait for the network fee update to complete' })
                  return false
                }
                feeUpdateInFlight = true
                void Promise.resolve()
                  .then(() => options.onEvmApprovalAmountChange?.(amountRaw))
                  .then(updatedData => {
                    feeUpdateInFlight = false
                    if (finished || !pendingRequestsManager.updateData(requestId, updatedData)) {
                      sendResponse({ error: 'Approval request is no longer active' })
                      return
                    }
                    // A review that became Station-paid needs the longer window.
                    extendApprovalWindow(updatedData)
                    sendResponse({ data: updatedData })
                  })
                  .catch(error => {
                    feeUpdateInFlight = false
                    sendResponse({
                      error: error instanceof Error ? error.message : 'Spending cap update failed'
                    })
                  })
                return true
              }

              let result
              try {
                result = parseDAppApprovalResultMessage(msg, requestId)
              } catch {
                return
              }
              if (feeUpdateInFlight && result.success) {
                sendResponse({ error: 'Wait for the network fee update to complete' })
                return false
              }
              if (!result.success) {
                finish(false)
                sendResponse({ success: true })
                return false
              }
              const signingHostTabId =
                result.inlineSigning && session.surface === 'popup' ? sender.tab?.id : undefined
              const signingHostDocumentId =
                result.inlineSigning && session.surface === 'side-panel'
                  ? session.documentId
                  : undefined
              if (
                result.inlineSigning &&
                signingHostTabId === undefined &&
                signingHostDocumentId === undefined
              ) {
                sendResponse({ error: 'Signing approval tab is unavailable' })
                return false
              }
              if (shieldDeposit && result.feeZats === undefined) {
                sendResponse({ error: 'Missing reviewed network fee' })
                return false
              }
              if (shieldDeposit) feeUpdateInFlight = true
              void getApprovalContext(requestId)
                .then(() =>
                  zcashContext ? zcashContext.assertAuthorized() : sourceDocument?.check()
                )
                .then(async () => {
                  assertActive()
                  if (shieldDeposit && result.feeZats !== undefined) {
                    const review = await shieldDeposit.confirm(
                      formatBaseUnitDecimalAmount(String(result.feeZats), ZEC_DECIMALS),
                      assertActive
                    )
                    if (review) {
                      assertActive()
                      feeUpdateInFlight = false
                      sendResponse({ review })
                      return
                    }
                  }
                  finish(true, {
                    marginalFeeZats: result.marginalFeeZats,
                    feeQuoteId: result.feeQuoteId,
                    feeTier: result.feeTier,
                    feeZats: result.feeZats,
                    selectedIds: result.selectedIds ? [...result.selectedIds] : undefined,
                    selectedScopes: result.selectedScopes,
                    transferPrivacyRevision: result.transferPrivacyRevision,
                    ...(signingHostTabId === undefined ? {} : { signingHostTabId }),
                    ...(signingHostDocumentId === undefined ? {} : { signingHostDocumentId })
                  })
                  sendResponse({ success: true })
                })
                .catch(error => {
                  finish(
                    false,
                    undefined,
                    shieldDeposit && error instanceof Error ? error : undefined
                  )
                  sendResponse({
                    error: error instanceof Error ? error.message : 'Approval expired'
                  })
                })
              return true
            }

            removeCancellationListener = pendingRequestsManager.onCancel(requestId, () =>
              finish(false)
            )
            if (finished) {
              releaseLaunch()
              return
            }

            chrome.runtime.onMessage.addListener(messageListener)
            void session.dismissed.then(() => {
              if (!finished) {
                finish(false)
                return
              }
              if (!keptInlineHost) return
              cancelDismissedInlineSigning?.(keptInlineHost)
            })

            timeoutId = setTimeout(
              () => {
                finish(false)
              },
              longApprovalTimeoutMs(action, data) ?? APPROVAL_WINDOW_TIMEOUT_MS
            )
            sourceSignal?.addEventListener('abort', onSourceLeft, { once: true })
            if (sourceSignal?.aborted) finish(false)
            releaseLaunch()
          })
        }
      })
    } catch (error) {
      pendingRequestsManager.cancel(requestId)
      releaseLaunch()
      throw error
    }
    if (!decision) {
      pendingRequestsManager.cancel(requestId)
      releaseLaunch()
      throw new Error('Wallet approval window could not be opened.')
    }
    return decision
      .catch(error => {
        pendingRequestsManager.cancel(requestId)
        throw error
      })
      .finally(releaseLaunch)
  }

  async revokePermission(origin: string): Promise<void> {
    const connection = await dappManager.getConnection(origin)
    await dappManager.removeLegacyAuthorization(origin)
    await dappManager.removeChainAuthorization(origin, getZcashChainId(DEFAULT_NETWORK))
    this.permissions.delete(origin)
    this.cancelPendingApprovals(origin, 'zcash')
    if (connection && getConnectionAccountRefs(connection).length > 0) {
      await this.broadcastEvent(origin, 'accountsChanged', null).catch(() => {})
    }
  }

  async revokeAllPermissions(
    origin: string,
    initiatedBy: 'wallet' | 'site' = 'wallet'
  ): Promise<void> {
    const connection = await dappManager.getConnection(origin)
    await dappManager.removeConnection(origin, initiatedBy)
    await new ChromeConfidentialFundingStore().deleteShieldSiteGrantsByOrigin(origin)
    await new ChromeWorkbenchConnectionStore().deleteByOrigin(origin)
    this.permissions.delete(origin)
    pendingRequestsManager.cancelOrigin(origin)
    if (connection) {
      const events: Promise<void>[] = []
      if (getConnectionAccountRefs(connection).length > 0) {
        events.push(this.broadcastEvent(origin, 'accountsChanged', null))
      }
      if (connectionHasEvmAuthorization(connection)) {
        events.push(this.broadcastEvent(origin, 'accountsChanged', [], 'evm'))
      }
      if (getConnectionChainAuthorization(connection, getBitcoinChainId(DEFAULT_NETWORK))) {
        events.push(this.broadcastEvent(origin, 'accountsChanged', [], 'bitcoin'))
      }
      if (
        getConnectionChainAuthorization(
          connection,
          resolveNearRuntimeNetworkConfig(DEFAULT_NETWORK).chainId
        )
      ) {
        events.push(this.broadcastEvent(origin, 'accountsChanged', [], 'near'))
      }
      if (
        getConnectionChainAuthorization(
          connection,
          resolveSolanaRuntimeNetworkConfig(DEFAULT_NETWORK).chainId
        )
      ) {
        events.push(this.broadcastEvent(origin, 'accountsChanged', [], 'solana'))
      }
      await Promise.allSettled(events)
    }
  }

  getPermissions(): DAppPermission[] {
    return Array.from(this.permissions.values())
  }

  async getAllConnectedDApps(): Promise<WalletConnectedDApp[]> {
    const [connections, workbenchConnections] = await Promise.all([
      dappManager.getAllConnections(),
      new ChromeWorkbenchConnectionStore().list(DEFAULT_NETWORK)
    ])
    return mergeWorkbenchSiteGrants(connections, workbenchConnections)
  }

  /**
   * Wallet-side "Connect" prompt action (MetaMask-style bottom bar): add the
   * active account to the connection's authorized set, rebind, restore the
   * session permission and push the account to the dApp so it reconnects
   * without a page refresh.
   */
  async connectCurrentAccountToDApp(origin: string): Promise<void> {
    const conn = await dappManager.getConnection(origin)
    if (!conn) {
      throw new Error('No connection found for this site')
    }

    const { currentWalletId } = useWalletStore.getState()
    const account = backgroundZcashWalletRuntime.getCurrentAccount()
    if (!currentWalletId || !account || !(await this.hasActiveZcashAccount())) {
      throw new Error('The active wallet has no Zcash account.')
    }

    await dappManager.addAuthorizedAccount(origin, {
      walletId: currentWalletId,
      accountId: account.id
    })
    await dappManager.updateConnectionBinding(origin, {
      walletId: currentWalletId,
      accountId: account.id
    })
    this.setPermissionForAccount(origin, account)

    const bound = await this.getBoundZcashAccount(origin)
    if (bound) await this.broadcastAccountAddresses(origin, bound)
  }

  private async broadcastAccountAddresses(origin: string, bound: BoundZcashAccount) {
    const addresses = await providerAddresses(bound.wallet, bound.account)
    if (
      await this.isAuthorizedZcashAccountCurrent(
        origin,
        bound.walletId,
        bound.accountId,
        bound.revision
      )
    ) {
      await this.broadcastEvent(origin, 'accountsChanged', addresses)
    }
  }

  /**
   * Notify all connected dApps about account changes
   * @param accounts - Account info or lock/disconnect state
   *   - { transparent, shielded, bonsai? } = connected and unlocked
   *   - [] = connected but locked (EIP-1193 standard)
   *   - null = no authorized primary account
   */
  async notifyAccountsChanged(accounts: ZcashProviderAddresses | [] | null): Promise<void> {
    const connectedDApps = (await dappManager.getAllConnections()).filter(
      dapp => getConnectionAccountRefs(dapp).length > 0
    )
    const isLock =
      Array.isArray(accounts) &&
      accounts.length === 0 &&
      !(await credentialSession.hasUnlockSession())

    if (isLock) {
      for (const dapp of connectedDApps) {
        try {
          await this.broadcastEvent(dapp.origin, 'accountsChanged', [])
        } catch (error) {
          console.error(`[DAppHandler] Failed to notify ${dapp.origin}:`, error)
        }
      }
      return
    }

    for (const dapp of connectedDApps) {
      const bound = await this.getBoundZcashAccount(dapp.origin)
      if (!bound) {
        this.permissions.delete(dapp.origin)
        await this.broadcastEvent(dapp.origin, 'accountsChanged', null)
        continue
      }
      this.setPermissionForAccount(dapp.origin, bound.account)

      try {
        await this.broadcastAccountAddresses(dapp.origin, bound)
      } catch (error) {
        console.error(`[DAppHandler] Failed to notify ${dapp.origin}:`, error)
      }
    }
  }

  async notifyAccountAddressesChanged(params: {
    walletId: string
    accountId: string
    accounts: { transparent: string; shielded: string }
  }): Promise<void> {
    const connectedDApps = await dappManager.getAllConnections()

    for (const dapp of connectedDApps) {
      const reference = await this.getBoundZcashAccount(dapp.origin)
      if (reference?.walletId !== params.walletId || reference.accountId !== params.accountId) {
        continue
      }

      this.permissions.set(dapp.origin, {
        origin: dapp.origin,
        accounts: [params.accounts.transparent, params.accounts.shielded],
        timestamp: Date.now()
      })

      try {
        await this.broadcastAccountAddresses(dapp.origin, reference)
      } catch (error) {
        console.error(`[DAppHandler] Failed to notify ${dapp.origin}:`, error)
      }
    }
  }

  async notifyChainChanged(chainInfo: { chainId: string; network: string }): Promise<void> {
    const connectedDApps = await dappManager.getAllConnections()

    for (const dapp of connectedDApps) {
      if (this.permissions.has(dapp.origin)) {
        try {
          await this.broadcastEvent(dapp.origin, 'chainChanged', chainInfo)
        } catch (error) {
          console.error(`[DAppHandler] Failed to notify ${dapp.origin}:`, error)
        }
      }
    }
  }

  private async broadcastEvent(
    origin: string,
    eventName: NoirRuntimeEventMessage['eventName'],
    data: unknown,
    chainId: NoirRuntimeEventMessage['chainId'] = 'zcash'
  ): Promise<void> {
    await broadcastDappEvent(origin, { type: 'NOIR_EVENT', chainId, eventName, data })
  }
}

export const dappHandler = new DAppHandler()
