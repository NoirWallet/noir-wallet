import { isZcashHardwareKeySource } from '@/core/wallet/hardware-wallet-data'
import { backgroundZcashWalletRuntime } from './zcash-wallet-runtime'
import {
  connectionAuthorizesAccount,
  connectionHasEvmAuthorization,
  dappManager,
  getConnectionAccountRefs,
  getConnectionChainAuthorization,
  type AccountRef,
  type ConnectedDApp
} from '../core/dapp/dapp-manager'
import { shouldAutoConnectDApp } from '@/core/dapp/first-party-policy'
import { syncScheduler, withTxSyncPause } from './sync-scheduler'
import type { ZcashWalletCore } from '@/core/zcash/wallet-core'
import type { AccountData, Network, SendTransactionParams, WalletItem } from '@/types'
import { toZcashProviderBalance } from '@/core/wallet/balance-summary'
import { UI_CONFIG } from '@/config/extension'
import { SIGNING_ACCOUNT_INDEX, WALLET_CONFIG, ZEC_DECIMALS } from '@/config/wallet'
import { isValidMarginalFeeZats, type FeeTier } from '@/config/fee'
import { marginalFeeForTier } from '@/core/zcash/fee-policy'
import { formatBaseUnitDecimalAmount } from '@/lib/number-format'
import type { ShieldDepositApproval } from './shield-dapp-handler'
import { prepareTransparentSpend } from '@/core/wallet/transparent-spend-preflight'
import {
  isAccountProjected,
  supportsZcashViewingKeyExport
} from '@/core/wallet/account-network-selection'
import { closeAllPopupWindows } from './window-manager'
import { useWalletStore, rehydrateWalletStore } from '@/store/wallet-store'
import { useAccountDataStore, buildAccountKey } from '@/store/account-data-store'
import { EVM_GAS_FUNDING_APPROVAL_TIMEOUT_MS, pendingRequestsManager } from './pending-requests'
import { getApprovalContext, ZCASH_APPROVAL_ACTIONS } from './approval-context'
import { signApprovedDAppMessage } from './dapp-message-signing'
import { sleep } from '@/lib/utils'
import { logger } from '@/lib/logger'
import { ANALYTICS_EVENTS, PAGE_IDS, trackEvent } from '@/background/analytics/reporter'
import { transactionRecorder } from './transaction-recorder'
import { zcashTxMonitor, computeExpiryHeight } from './zcash-tx-monitor'
import { catchUpAfterOnChainTx } from './tx-sync'
import { checkZcashMcaAccount } from '@/core/services/zcash-mca-account'
import { TimeoutError, withTimeout } from '@/lib/async-utils'
import { TRANSACTION_PENDING_MESSAGE } from '@/lib/transaction-status-copy'
import { HARDWARE_SIGN_REQUEST_TTL_MS, openHardwareSignTab } from '@/lib/hardware-tab'
import { fetchCachedIdentity, type IdentitySigningMode } from '@/core/wallet/identity-cache'
import { formatWalletName, getAccountDisplayName } from '@/lib/format'
import {
  getRetryableWalletRpcUserMessage,
  isRetryableWalletRpcError,
  WALLET_BUSY_MESSAGE
} from '@/core/zcash/wallet-rpc-errors'
import {
  getShieldableTransparentBalance,
  hasEnoughTransparentBalanceToShield,
  MIN_SHIELDING_BALANCE_MESSAGE
} from '@/core/zcash/shielding'
import { requireSuccessfulTransfer } from '@/core/zcash/transfer-result'
import { parseZcashRecipient, resolveZcashTransferFundingSource } from '@/core/zcash/address'
import {
  isOwnExtensionRouteSender,
  parseDAppApprovalResultMessage,
  parseHardwareSignResultMessage,
  type NoirRuntimeEventMessage
} from '@/lib/runtime-message-security'
import { credentialSession } from './credential-session'
import { accountContextTransition } from './account-context-transition'
import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import { isStoredAccountNetworkEnabled } from '@/lib/wallet-metadata-storage'
import { getBitcoinChainId, getZcashChainId } from '@/core/chains/registry'
import { getActiveChainEndpointSettings } from '@/core/chains/chain-endpoint-settings'
import { resolveNearRuntimeNetworkConfig } from '@/core/chains/solana-near-runtime-config'
import { Caip25ProviderError } from '@/core/dapp/caip25'
import {
  activeDAppSessionAccountMatches,
  selectDAppSessionAccounts,
  type DAppSessionAccountProposal,
  type DAppSessionAccountSelection
} from './dapp-session-accounts'
import { dappExecutionModeRequestGate } from './dapp-execution-mode'
import { parseEvmFeeSelection, type EvmFeeSelection } from '@/infrastructure/chains/evm'
import { createConfiguredNearRpcClient } from '@/infrastructure/chains/near/near-configured-rpc-client'
import { ChromeConfidentialFundingStore } from './confidential-funding-store'

type DAppTabInfo = {
  readonly signal?: AbortSignal
  readonly title?: string
  readonly favIconUrl?: string
  readonly pageUrl?: string
}

function dappApprovalMetadata(tabInfo: DAppTabInfo): Readonly<Record<string, string>> {
  return Object.freeze({
    ...(tabInfo.favIconUrl === undefined ? {} : { favicon: tabInfo.favIconUrl }),
    ...(tabInfo.pageUrl === undefined ? {} : { faviconPageUrl: tabInfo.pageUrl })
  })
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
}

const CONNECT_APPROVAL_ACTIONS = new Set([
  'connect',
  'evmConnect',
  'bitcoinConnect',
  'solanaConnect',
  'nearConnect',
  'multichainConnect'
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
  near: Object.freeze(['nearConnect', 'nearTransaction', 'nearMessage']),
  multichain: Object.freeze(['multichainConnect'])
})

/** One account exposed to a dApp through batch (multi-wallet) authorization. */
interface BatchAccount {
  id: string
  label: string
  walletId: string
  accountId: string
  addresses: { transparent: string; shielded: string }
}

interface BatchAccountBalance {
  id: string
  walletId: string
  accountId: string
  balance: ReturnType<typeof toZcashProviderBalance>
  synced: boolean
}

interface BoundZcashAccount {
  readonly walletId: string
  readonly accountId: string
  readonly wallet: WalletItem
  readonly account: AccountData
  readonly revision: number
}

interface ZcashApprovalContext {
  readonly bound: BoundZcashAccount
  readonly network: Network
  readonly signal: AbortSignal
  readonly assertAuthorized: () => Promise<void>
}

interface ExternalApprovalOptions {
  readonly onNetworkFeeTierChange?: (tier: 'low' | 'standard' | 'fast') => Promise<unknown>
  readonly onEvmFeeSelectionChange?: (selection: EvmFeeSelection) => Promise<unknown>
  readonly onEvmApprovalAmountChange?: (amountRaw: string) => Promise<unknown>
  readonly onEvmFeeTierPreviews?: () => Promise<unknown>
  readonly onEvmTransferPrivacyChange?: (enabled: boolean) => Promise<unknown>
  readonly cancelOnNetworkFeeTierChangeError?: boolean
  readonly shieldDeposit?: ShieldDepositApproval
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
  private async waitForReady(timeout = 20000): Promise<void> {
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

    switch (request.method) {
      case 'zcash_getAccounts':
        return this.getAccounts(origin)

      case 'zcash_requestAccounts':
        return this.requestAccounts(origin, request.tabInfo)

      case 'zcash_getBalance':
        return this.getBalance(origin, request.params?.[0]?.accountId)

      case 'zcash_getMaxTransfer':
        return this.getMaxTransfer(origin, request.params?.[0])

      case 'zcash_getPublicKey':
        return this.getPublicKey(origin, request.params?.[0])

      case 'zcash_sendTransaction':
        return this.sendTransaction(origin, request.params?.[0], request.tabInfo ?? {})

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

      case 'zcash_shieldFunds':
        return this.shieldFunds(origin, request.tabInfo ?? {})

      case 'zcash_switchNetwork':
        throw new Error('zcash_switchNetwork is deprecated. Install the testnet extension instead.')

      case 'zcash_checkLendingMcaAccount':
        return this.checkLendingMcaAccount(origin)

      default:
        throw new Error(`Unknown method: ${request.method}`)
    }
  }

  private async getAccounts(
    origin: string
  ): Promise<{ transparent: string; shielded: string; accounts: BatchAccount[] } | null> {
    return this.getSilentAccounts(origin)
  }

  /** Restore first-party consent from public metadata without waking the Zcash core. */
  async getSilentAccounts(
    origin: string
  ): Promise<{ transparent: string; shielded: string; accounts: BatchAccount[] } | null> {
    if (!(await credentialSession.hasUnlockSession())) return null
    await rehydrateWalletStore()
    if (
      shouldAutoConnectDApp(origin) &&
      (await dappManager.canAutoConnect(origin)) &&
      (await this.hasActiveZcashAccount())
    ) {
      await this.authorizeAllWalletAccounts(origin)
    }
    return this.getAuthorizedActiveAccountSnapshot(origin)
  }

  private async requestAccounts(
    origin: string,
    tabInfo: {
      readonly title?: string
      readonly favIconUrl?: string
      readonly pageUrl?: string
    } = {}
  ): Promise<{ transparent: string; shielded: string; accounts: BatchAccount[] }> {
    await rehydrateWalletStore()
    if (!(await this.hasActiveZcashAccount())) {
      throw new Error('The active wallet has no Zcash account.')
    }
    const isConnected = await dappManager.isConnected(origin)
    const authorizationRevision = await dappManager.getAuthorizationRevision(origin)
    const chosen = await this.runConnectApproval(origin, tabInfo)
    await accountContextTransition.runActiveOperation(() =>
      this.applyConnectApproval(origin, chosen, tabInfo, authorizationRevision)
    )

    if (!isConnected) {
      trackEvent(ANALYTICS_EVENTS.DAPP_CONNECTED, {
        pageId: PAGE_IDS.DAPP,
        extra: { account_count: chosen.length }
      })
    }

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
      (!balance || (balance.transparent === '0' && balance.shielded === '0'))
    ) {
      syncScheduler.onRequestSync()
    }

    const accounts = await this.resolveAccounts(origin, bound)
    await this.assertApprovedAccountAuthorized(
      origin,
      bound.walletId,
      bound.accountId,
      bound.revision
    )
    this.setPermissionForAccount(origin, bound.account)
    return {
      transparent: bound.account.addresses.transparent,
      shielded: bound.account.addresses.shielded,
      accounts
    }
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
        await backgroundZcashWalletRuntime.refreshBalances(bound.walletId, true, {
          localOnly: true,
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

    const accounts = await this.resolveAccountBalances(origin, bound)
    const latestAuthorization = await dappManager.getAuthorization(origin)
    const currentState = useWalletStore.getState()
    const latestBound = await this.getBoundZcashAccount(origin)
    if (
      currentState.currentNetwork !== network ||
      latestAuthorization.revision !== bound.revision ||
      latestBound?.accountId !== bound.accountId ||
      latestBound.walletId !== bound.walletId
    ) {
      throw new Error('Wallet account or site connection changed. Reconnect and try again.')
    }
    const authorizedAccounts: BatchAccountBalance[] = []
    for (const account of accounts) {
      const wallet = currentState.wallets.find(item => item.id === account.walletId)
      const storedAccount = wallet?.accounts.find(item => item.id === account.accountId)
      if (
        wallet &&
        storedAccount &&
        (await this.isZcashEnabled(wallet, storedAccount)) &&
        latestAuthorization.accounts.some(
          ref => ref.walletId === account.walletId && ref.accountId === account.accountId
        )
      ) {
        authorizedAccounts.push(account)
      }
    }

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
    const fundingSource = this.validateTransferRecipient(input.to, input)
    const destination = input.to
    const feeTier = input.feeTier === 'fast' ? 'fast' : 'standard'
    return this.runBoundZcashOperation(bound.walletId, bound.accountId, async () => {
      await this.ensureApprovedAccountContext(
        origin,
        bound.walletId,
        bound.accountId,
        bound.revision
      )
      const core = await backgroundZcashWalletRuntime.getWalletCore(bound.walletId, bound.accountId)
      const feeQuote = await core.getFeeQuote()
      const estimate = await backgroundZcashWalletRuntime.estimateMaxTransferFor(
        bound.walletId,
        bound.accountId,
        destination,
        input.memo as string | undefined,
        marginalFeeForTier(feeTier, feeQuote.standardMarginalFeeZats),
        fundingSource,
        undefined,
        feeQuote.id
      )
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
  }

  private mapToBatchAccount(
    wallet: WalletItem,
    account: AccountData,
    wallets: WalletItem[],
    displayNames: Record<string, string>,
    multiAccount: boolean
  ): BatchAccount {
    const displayName = getAccountDisplayName(wallet.id, account.id, account.name, displayNames)
    const walletDisplayName = formatWalletName(wallet, wallets)
    return {
      id: `${wallet.id}:${account.id}`,
      label: multiAccount ? `${walletDisplayName} · ${displayName}` : walletDisplayName,
      walletId: wallet.id,
      accountId: account.id,
      addresses: {
        transparent: account.addresses.transparent,
        shielded: account.addresses.shielded
      }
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

  private getZcashAccountReference(connection: ConnectedDApp | null) {
    if (!connection) return null
    const chainId = getZcashChainId(DEFAULT_NETWORK)
    const scope = connection.caip25Session?.scopes.find(scope => scope.chainId === chainId)
    const chainAuthorization = scope && getConnectionChainAuthorization(connection, chainId)
    const isAuthorized = (reference: AccountRef) => {
      const matches = (account: AccountRef) =>
        account.walletId === reference.walletId && account.accountId === reference.accountId
      return (
        connectionAuthorizesAccount(connection, reference) &&
        (!scope ||
          (chainAuthorization?.accounts.some(matches) === true &&
            (scope.accounts?.some(matches) ?? true)))
      )
    }

    const { currentWalletId, currentAccountId } = useWalletStore.getState()
    if (currentWalletId && currentAccountId) {
      const active = { walletId: currentWalletId, accountId: currentAccountId }
      if (isAuthorized(active)) return active
    }
    if (shouldAutoConnectDApp(connection.origin)) return null

    const { boundWalletId: walletId, boundAccountId: accountId } = connection
    const binding = walletId && accountId ? { walletId, accountId } : null
    return binding && isAuthorized(binding) ? binding : null
  }

  private async getBoundZcashAccount(origin: string): Promise<BoundZcashAccount | null> {
    if (!(await credentialSession.hasUnlockSession())) return null
    await rehydrateWalletStore()
    const connection = await dappManager.getConnection(origin)
    const authorization = await dappManager.getAuthorization(origin)
    const reference = this.getZcashAccountReference(connection)
    if (
      !reference ||
      !authorization.accounts.some(
        ref => ref.walletId === reference.walletId && ref.accountId === reference.accountId
      )
    )
      return null
    const wallet = useWalletStore.getState().wallets.find(item => item.id === reference.walletId)
    const account = wallet?.accounts.find(item => item.id === reference.accountId)
    if (!wallet || !account || !(await this.isZcashEnabled(wallet, account))) return null
    const { currentWalletId, currentAccountId } = useWalletStore.getState()
    if (!(await this.hasActiveZcashAccount())) return null
    if (
      !(await credentialSession.hasUnlockSession()) ||
      (await dappManager.getAuthorizationRevision(origin)) !== authorization.revision
    )
      return null
    const latestConnection = await dappManager.getConnection(origin)
    const latest = useWalletStore.getState()
    if (latest.currentWalletId !== currentWalletId || latest.currentAccountId !== currentAccountId)
      return null
    const latestReference = this.getZcashAccountReference(latestConnection)
    if (latestReference?.walletId !== wallet.id || latestReference.accountId !== account.id)
      return null
    return {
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
          this.mapToBatchAccount(wallet, account, wallets, accountDisplayNames, visible.length > 1)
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
  private async authorizeAllWalletAccounts(origin: string): Promise<BatchAccount[]> {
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

    if (
      existingConnection?.boundWalletId &&
      existingConnection.boundAccountId &&
      !accounts.some(
        account =>
          account.walletId === existingConnection.boundWalletId &&
          account.accountId === existingConnection.boundAccountId
      )
    ) {
      return accounts
    }

    const binding =
      accounts.find(
        account =>
          account.walletId === existingConnection?.boundWalletId &&
          account.accountId === existingConnection.boundAccountId
      ) ??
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
    return accounts
  }

  /** Resolve persisted batch authorization into live descriptors, skipping pruned accounts. */
  private async buildBatchAccounts(origin: string): Promise<BatchAccount[]> {
    const authorized = await dappManager.getAuthorizedAccounts(origin)
    if (authorized.length === 0) return []

    const { wallets, accountDisplayNames } = useWalletStore.getState()
    const out: BatchAccount[] = []
    for (const { walletId, accountId } of authorized) {
      const wallet = wallets.find(w => w.id === walletId)
      const account = wallet?.accounts.find(a => a.id === accountId)
      if (!wallet || !account) continue
      if (!(await this.isZcashEnabled(wallet, account))) continue
      const multiAccount = wallet.accounts.filter(a => !a.isHidden).length > 1
      out.push(this.mapToBatchAccount(wallet, account, wallets, accountDisplayNames, multiAccount))
    }
    return out
  }

  private async resolveAccounts(origin: string, bound: BoundZcashAccount): Promise<BatchAccount[]> {
    const batch = await this.buildBatchAccounts(origin)
    const primaryIndex = batch.findIndex(
      account => account.walletId === bound.walletId && account.accountId === bound.accountId
    )
    if (primaryIndex > 0) batch.unshift(...batch.splice(primaryIndex, 1))
    return batch
  }

  /** Cached balances for every authorized account; locked/unsynced report `synced: false`. */
  private async resolveAccountBalances(
    origin: string,
    bound: BoundZcashAccount
  ): Promise<BatchAccountBalance[]> {
    const accounts = await this.resolveAccounts(origin, bound)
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

  /**
   * Drive the multi-select connect approval. Every account already associated
   * with this connection (batch selection plus the single-account binding) is
   * preselected, so re-auth defaults to the full explicit authorization set;
   * valid pre-batch connections fall back to their single binding. Fresh
   * connects preselect the current account (MetaMask-style "single by
   * default, add more"). Returns the chosen accounts, or throws if the user
   * rejects or selects none.
   */
  private async runConnectApproval(
    origin: string,
    tabInfo: { readonly title?: string; readonly favIconUrl?: string; readonly pageUrl?: string }
  ): Promise<BatchAccount[]> {
    await rehydrateWalletStore()
    const available = await this.buildAllSelectableAccounts()
    if (available.length === 0) {
      throw new Error('No wallets available to authorize')
    }

    const existing = await dappManager.getAuthorizedAccounts(origin)
    let preselectedIds = existing
      .map(a => `${a.walletId}:${a.accountId}`)
      .filter(id => available.some(a => a.id === id))
    if (preselectedIds.length === 0) {
      const currentWalletId = useWalletStore.getState().currentWalletId
      const current = backgroundZcashWalletRuntime.getCurrentAccount()
      const currentId = currentWalletId && current ? `${currentWalletId}:${current.id}` : null
      if (currentId && available.some(a => a.id === currentId)) {
        preselectedIds = [currentId]
      } else {
        preselectedIds = [available[0].id]
      }
    }

    const { approved, selectedIds } = await this.requestUserApprovalWithId(origin, 'connect', {
      accounts: available,
      preselectedIds,
      ...(tabInfo.favIconUrl === undefined ? {} : { favicon: tabInfo.favIconUrl }),
      ...(tabInfo.pageUrl === undefined ? {} : { faviconPageUrl: tabInfo.pageUrl })
    })
    if (!approved) {
      trackEvent(ANALYTICS_EVENTS.DAPP_REQUEST_REJECTED, {
        pageId: PAGE_IDS.DAPP,
        extra: { method: 'connect' }
      })
      throw new Error('User rejected the request')
    }

    const chosen = available.filter(a => selectedIds?.includes(a.id))
    if (chosen.length === 0) {
      throw new Error('No accounts selected')
    }
    const stillAvailable = new Set(
      (await this.buildAllSelectableAccounts()).map(account => account.id)
    )
    if (chosen.some(account => !stillAvailable.has(account.id))) {
      throw new Error('The selected Zcash accounts changed. Review the connection request again.')
    }
    return chosen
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
    if (!active) throw new Error('The active Zcash account is unavailable.')
    const existing = await dappManager.getAuthorizedAccounts(origin)
    const accounts = available.map(account =>
      Object.freeze({
        id: account.id,
        label: account.label,
        address: account.addresses.shielded,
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
      !currentWalletId ||
      !current ||
      !activeDAppSessionAccountMatches(proposal, {
        reference: { walletId: currentWalletId, accountId: current.id },
        address: current.addresses.shielded
      })
    ) {
      throw new Error('The active Zcash account changed. Review the connection request again.')
    }
    const available = new Set((await this.buildAllSelectableAccounts()).map(account => account.id))
    if (selectedIds.some(id => !available.has(id))) {
      throw new Error('The selected Zcash accounts changed. Review the connection request again.')
    }
    return selectDAppSessionAccounts(proposal, selectedIds)
  }

  async getSessionAccounts(origin: string): Promise<readonly string[]> {
    const bound = await this.getBoundZcashAccount(origin)
    if (!bound) return Object.freeze([])
    const accounts = await this.resolveAccounts(origin, bound)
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
    tabInfo: { readonly title?: string; readonly favIconUrl?: string; readonly pageUrl?: string },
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

  /** Persist the site selection without changing the wallet's active account. */
  private async applyConnectApproval(
    origin: string,
    chosen: BatchAccount[],
    tabInfo: { readonly title?: string; readonly favIconUrl?: string; readonly pageUrl?: string },
    expectedRevision: number
  ): Promise<void> {
    const available = new Set((await this.buildAllSelectableAccounts()).map(account => account.id))
    if (chosen.some(account => !available.has(account.id))) {
      throw new Error('The selected Zcash accounts changed. Review the connection request again.')
    }
    const existing = await dappManager.getConnection(origin)
    const { currentWalletId } = useWalletStore.getState()
    const current = backgroundZcashWalletRuntime.getCurrentAccount()
    const target =
      chosen.find(
        a => a.walletId === existing?.boundWalletId && a.accountId === existing.boundAccountId
      ) ??
      chosen.find(a => a.walletId === currentWalletId && a.accountId === current?.id) ??
      chosen[0]

    const wallet = useWalletStore.getState().getWallet(target.walletId)
    if (!isZcashHardwareKeySource(wallet?.keySource)) {
      await credentialSession.getCredentialBinding(target.walletId)
    }
    if (!(await this.hasActiveZcashAccount())) {
      throw new Error('The active wallet has no Zcash account.')
    }
    await this.persistAuthorized(origin, chosen, target, tabInfo, { expectedRevision })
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
    const fundingSource = this.validateTransferRecipient(p.to, p)

    const amount = Number(p.amount)
    if (!Number.isFinite(amount) || amount <= 0) {
      throw new Error('Invalid params: "amount" must be a positive number')
    }
    const decimals = p.amount.includes('.') ? p.amount.split('.')[1].length : 0
    if (decimals > 8) {
      throw new Error('Invalid params: "amount" exceeds maximum precision of 8 decimal places')
    }

    return {
      to: p.to,
      amount: p.amount,
      memo: p.memo,
      fundingSource
    } satisfies SendTransactionParams
  }

  private validateTransferRecipient(address: string, params: Record<string, unknown>) {
    const recipient = parseZcashRecipient(address, useWalletStore.getState().currentNetwork)
    if (params.memo && !recipient.supportsMemo) {
      throw new Error('Invalid params: memo is only supported for shielded recipients (zs/u1)')
    }
    return resolveZcashTransferFundingSource(recipient, params.fundingSource)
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
    input: unknown,
    tabInfo: DAppTabInfo
  ): Promise<string> {
    const params = this.validateSendTransactionParams(input)
    const { fundingSource } = params
    await this.ensurePermission(origin)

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
    } = await this.requestUserApprovalWithId(origin, 'sendTransaction', {
      ...params,
      ...dappApprovalMetadata(tabInfo)
    })

    if (!approved) {
      trackEvent(ANALYTICS_EVENTS.DAPP_REQUEST_REJECTED, {
        pageId: PAGE_IDS.DAPP,
        extra: { method: 'sendTransaction' }
      })
      throw new Error('User rejected the transaction')
    }
    const approvedFee = requireApprovedZcashFeeQuote({
      marginalFeeZats,
      feeQuoteId,
      feeTier,
      feeZats
    })

    // Hardware wallets sign in a dedicated tab; the tab
    // records the transaction and reports the result back
    const wallet = useWalletStore.getState().getWallet(walletId)
    if (wallet?.keySource === 'keystone' && fundingSource === 'transparent') {
      throw new Error('Transparent funding is not supported by Keystone hardware wallets.')
    }
    if (isZcashHardwareKeySource(wallet?.keySource)) {
      await this.ensureApprovedAccountContext(origin, walletId, accountId, authorizationRevision)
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

    return this.runBoundZcashOperation(walletId, accountId, async () => {
      await this.ensureApprovedAccountContext(origin, walletId, accountId, authorizationRevision)
      const txParams: SendTransactionParams = {
        ...params,
        fundingSource,
        marginalFeeZats: approvedFee.marginalFeeZats,
        feeQuoteId: approvedFee.feeQuoteId
      }

      const network = useWalletStore.getState().currentNetwork
      const accountKey = buildAccountKey(network, walletId, accountId)

      const sourceAccount = useWalletStore.getState().getAccount(walletId, accountId)
      if (!sourceAccount) throw new Error('Wallet account no longer available')
      const approvedAccountIndex = sourceAccount.derivationIndex
      const fromAddress = sourceAccount?.addresses[fundingSource] || ''
      let txPaused = false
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
        const approvedFeeZats = String(approvedFee.feeZats)
        const feeZec = formatBaseUnitDecimalAmount(approvedFeeZats, ZEC_DECIMALS)

        const tx = await transactionRecorder.addTransaction({
          accountKey,
          transaction: {
            txHash: '',
            status: 'pending',
            type: 'send',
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
        await this.ensureApprovedAccountContext(origin, walletId, accountId, authorizationRevision)
        const transferResult = await walletCore.sendTransaction(
          txParams,
          approvedFeeZats,
          undefined,
          approvedAccountIndex,
          undefined,
          fundingSource === 'transparent'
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
            type: 'send',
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

        chrome.runtime
          .sendMessage({
            type: 'DAPP_TX_RESULT',
            requestId,
            success: true,
            txHash: hash
          })
          .catch(() => {})

        trackEvent(ANALYTICS_EVENTS.DAPP_TRANSACTION_SENT, {
          pageId: PAGE_IDS.DAPP,
          hasTransaction: 1,
          inputSymbol: 'ZEC',
          extra: { funding_source: fundingSource }
        })
        return hash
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
            .updateTransaction(accountKey, transactionId, { status: 'failed', notified: true })
            .catch(() => {})
        }
        const rawMessage = err?.message || 'Transaction failed'
        const userMessage = getRetryableWalletRpcUserMessage(rawMessage)
        trackEvent(ANALYTICS_EVENTS.DAPP_TRANSACTION_FAILED, {
          pageId: PAGE_IDS.DAPP,
          inputSymbol: 'ZEC',
          extra: { funding_source: fundingSource }
        })
        chrome.runtime
          .sendMessage({
            type: 'DAPP_TX_RESULT',
            requestId,
            success: false,
            error: userMessage
          })
          .catch(() => {})

        throw new Error(userMessage)
      } finally {
        if (txPaused) {
          syncScheduler.resumeAfterTx()
        }
      }
    })
  }

  /**
   * Approved dApp transaction on a hardware wallet: hand off to the signing
   * tab, which builds the PCZT, records the transaction and reports back via
   * HW_SIGN_RESULT. Resolves with the txid for the dApp.
   */
  private async sendTransactionViaHardware(
    origin: string,
    params: ReturnType<DAppHandler['validateSendTransactionParams']>,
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
          trackEvent(ANALYTICS_EVENTS.DAPP_TRANSACTION_SENT, {
            pageId: PAGE_IDS.DAPP,
            hasTransaction: 1,
            inputSymbol: 'ZEC',
            extra: { hardware: true }
          })
          resolve(result.txHash)
        } else {
          trackEvent(ANALYTICS_EVENTS.DAPP_TRANSACTION_FAILED, {
            pageId: PAGE_IDS.DAPP,
            inputSymbol: 'ZEC',
            extra: { hardware: true }
          })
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
    signal: AbortSignal | undefined,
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
    const requestSignal = signal
      ? AbortSignal.any([signal, accountContext.signal])
      : accountContext.signal
    const matchesContext = (current: typeof state) =>
      current.currentNetwork === network &&
      current.currentWalletId === currentWalletId &&
      current.currentAccountId === currentAccountId
    const assertAuthorized = async () => {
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

  async exportViewingKey(origin: string, signal: AbortSignal): Promise<string> {
    return this.withZcashApprovalContext(
      origin,
      signal,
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
          { zcashContext: context }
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
      tabInfo.signal,
      () => this.ensurePermission(origin),
      async context => {
        const { walletId, accountId, wallet, account } = context.bound
        if ((wallet.keySource ?? 'software') !== 'software' || wallet.privateKeyScope) {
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
        const decision = await this.createUserApprovalWithId(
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
          { zcashContext: context }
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

    const { approved, walletId, accountId, authorizationRevision } = await this.requestUserApproval(
      origin,
      'signMessage',
      { message, ...dappApprovalMetadata(tabInfo) }
    )

    if (!approved) {
      trackEvent(ANALYTICS_EVENTS.DAPP_REQUEST_REJECTED, {
        pageId: PAGE_IDS.DAPP,
        extra: { method: 'signMessage' }
      })
      throw new Error('User rejected the signature request')
    }

    const result = await this.runBoundZcashIdentityOperation(
      origin,
      { walletId, accountId, revision: authorizationRevision },
      walletCore => {
        const account = useWalletStore.getState().getAccount(walletId, accountId)
        if (!account) throw new Error('Wallet account no longer available')
        return signApprovedDAppMessage(
          walletCore,
          message,
          account.derivationIndex,
          options?.signingMode,
          SIGNING_ACCOUNT_INDEX
        )
      }
    )
    trackEvent(ANALYTICS_EVENTS.DAPP_MESSAGE_SIGNED, {
      pageId: PAGE_IDS.DAPP,
      extra: { signing_mode: result.signingMode }
    })
    return result
  }

  private async getAddresses(origin: string): Promise<{ transparent: string; shielded: string }> {
    const bound = await this.ensurePermission(origin)
    await this.assertApprovedAccountAuthorized(
      origin,
      bound.walletId,
      bound.accountId,
      bound.revision
    )
    return {
      transparent: bound.account.addresses.transparent,
      shielded: bound.account.addresses.shielded
    }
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
    } = await this.requestUserApprovalWithId(origin, 'shieldFunds', {
      amount: getShieldableTransparentBalance(balance),
      ...dappApprovalMetadata(tabInfo)
    })

    if (!approved) {
      trackEvent(ANALYTICS_EVENTS.DAPP_REQUEST_REJECTED, {
        pageId: PAGE_IDS.DAPP,
        extra: { method: 'shieldFunds' }
      })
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
            .updateTransaction(accountKey, transactionId, { status: 'failed', notified: true })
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
  async getAuthorizedActiveAccountSnapshot(
    origin: string
  ): Promise<{ transparent: string; shielded: string; accounts: BatchAccount[] } | null> {
    const bound = await this.getBoundZcashAccount(origin)
    if (!bound) return null
    const accounts = await this.resolveAccounts(origin, bound)
    const latestBound = await this.getBoundZcashAccount(origin)
    if (
      latestBound?.revision !== bound.revision ||
      latestBound.walletId !== bound.walletId ||
      latestBound.accountId !== bound.accountId
    )
      return null

    return {
      transparent: bound.account.addresses.transparent,
      shielded: bound.account.addresses.shielded,
      accounts
    }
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
    if (
      shouldAutoConnectDApp(origin) &&
      (await dappManager.canAutoConnect(origin)) &&
      (await this.hasActiveZcashAccount())
    ) {
      await this.authorizeAllWalletAccounts(origin)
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
    const authorization = await dappManager.getAuthorization(origin)
    const connection = await dappManager.getConnection(origin)
    const reference = this.getZcashAccountReference(connection)
    if (
      (authorizationRevision !== undefined && authorization.revision !== authorizationRevision) ||
      reference?.walletId !== walletId ||
      reference.accountId !== accountId ||
      !authorization.accounts.some(
        account => account.walletId === walletId && account.accountId === accountId
      )
    ) {
      this.permissions.delete(origin)
      throw new Error('Wallet account or site connection changed. Reconnect and try again.')
    }
  }

  private async requestUserApproval(
    origin: string,
    action: string,
    data?: any
  ): Promise<{
    approved: boolean
    walletId: string
    accountId: string
    authorizationRevision: number
  }> {
    const result = await this.requestUserApprovalWithId(origin, action, data)
    return {
      approved: result.approved,
      walletId: result.walletId,
      accountId: result.accountId,
      authorizationRevision: result.authorizationRevision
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
  }> {
    const result = await this.requestUserApprovalWithId(origin, action, data, options)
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
        : { transferPrivacyRevision: result.transferPrivacyRevision })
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
    chainId: 'zcash' | 'evm' | 'bitcoin'
  ): number {
    const actions = APPROVAL_ACTION_PREFIXES[chainId]
    return pendingRequestsManager.countContext(walletId, accountId, action =>
      actions.includes(action)
    )
  }

  cancelPendingApprovalsForContext(
    walletId: string,
    accountId: string,
    chainId: 'zcash' | 'evm' | 'bitcoin'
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
    options?: ExternalApprovalOptions
  ): Promise<DAppApprovalDecision> {
    if (!CONNECT_APPROVAL_ACTIONS.has(action)) {
      return this.createUserApprovalWithId(origin, action, data, options)
    }

    const state = useWalletStore.getState()
    const key = JSON.stringify([
      origin,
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
    let left: number | undefined
    let top: number | undefined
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

      const lastWindow = await chrome.windows.getLastFocused()
      zcashContext?.signal.throwIfAborted()

      left =
        lastWindow?.left !== undefined && lastWindow?.width !== undefined
          ? lastWindow.left + lastWindow.width - windowWidth - 20
          : undefined
      top = lastWindow?.top !== undefined ? lastWindow.top + 100 : undefined
    } catch (error) {
      if (requestId && zcashContext) pendingRequestsManager.cancel(requestId)
      releaseLaunch()
      throw error
    }

    return await new Promise<DAppApprovalDecision>((resolve, reject) => {
      let retriedWithoutPosition = false
      const failWindowCreation = () => {
        reject(new Error('Wallet approval window could not be opened.'))
      }
      chrome.windows.create(
        {
          url: `index.html#approval?requestId=${requestId}`,
          type: 'popup',
          width: windowWidth,
          height: windowHeight,
          left,
          top,
          focused: true
        },
        function handleApprovalWindow(window) {
          const windowError = chrome.runtime.lastError?.message
          if (
            !window?.id &&
            !retriedWithoutPosition &&
            (left !== undefined || top !== undefined) &&
            /bounds|screen space/i.test(windowError ?? '')
          ) {
            retriedWithoutPosition = true
            try {
              chrome.windows.create(
                {
                  url: `index.html#approval?requestId=${requestId}`,
                  type: 'popup',
                  width: windowWidth,
                  height: windowHeight,
                  focused: true
                },
                handleApprovalWindow
              )
            } catch {
              failWindowCreation()
            }
            return
          }
          if (!window || !window.id) {
            failWindowCreation()
            return
          }

          const windowId = window.id
          onWindowCreated?.(windowId)

          let finished = false
          let feeUpdateInFlight = false
          let checkInterval: ReturnType<typeof setInterval>
          let timeoutId: ReturnType<typeof setTimeout>
          let removeCancellationListener = () => {}

          const onSourceLeft = () => finish(false)
          const shieldDeposit = options?.shieldDeposit
          const assertActive = () => {
            if (finished || !pendingRequestsManager.get(requestId)) {
              throw new Error('Approval request is no longer active')
            }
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
            },
            failure?: Error
          ) => {
            if (finished) return
            finished = true
            clearInterval(checkInterval)
            clearTimeout(timeoutId)
            zcashContext?.signal.removeEventListener('abort', onSourceLeft)
            removeCancellationListener()
            chrome.runtime.onMessage.removeListener(messageListener)
            pendingRequestsManager.complete(requestId)
            if (!approved) {
              chrome.windows.remove(windowId).catch(() => {})
            }
            if (failure) {
              reject(failure)
              return
            }
            resolve({
              approved,
              requestId,
              walletId: capturedWalletId,
              accountId: capturedAccountId,
              authorizationRevision,
              marginalFeeZats: extras?.marginalFeeZats,
              feeQuoteId: extras?.feeQuoteId,
              feeTier: extras?.feeTier,
              feeZats: extras?.feeZats,
              selectedIds: extras?.selectedIds,
              selectedScopes: extras?.selectedScopes,
              transferPrivacyRevision: extras?.transferPrivacyRevision
            })
          }

          const messageListener = (
            msg: unknown,
            sender: chrome.runtime.MessageSender,
            sendResponse: (response?: unknown) => void
          ): boolean | undefined => {
            if (!isOwnExtensionRouteSender(sender, chrome.runtime.id, '/approval', { windowId })) {
              return
            }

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
                  sendResponse({ data: updatedData })
                })
                .catch(error => {
                  feeUpdateInFlight = false
                  if (finished || !pendingRequestsManager.get(requestId)) {
                    sendResponse({ error: 'Approval request is no longer active' })
                    return
                  }
                  sendResponse({
                    error: error instanceof Error ? error.message : 'Transfer privacy update failed'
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
            if (shieldDeposit && result.feeZats === undefined) {
              sendResponse({ error: 'Missing reviewed network fee' })
              return false
            }
            if (shieldDeposit) feeUpdateInFlight = true
            void getApprovalContext(requestId)
              .then(() => zcashContext?.assertAuthorized())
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
                  transferPrivacyRevision: result.transferPrivacyRevision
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

          checkInterval = setInterval(() => {
            chrome.windows.get(windowId, w => {
              if (chrome.runtime.lastError || !w) {
                finish(false)
              }
            })
          }, 500)

          timeoutId = setTimeout(
            () => {
              finish(false)
            },
            action === 'evmGasFunding' ? EVM_GAS_FUNDING_APPROVAL_TIMEOUT_MS : 120000
          )
          zcashContext?.signal.addEventListener('abort', onSourceLeft, { once: true })
          if (zcashContext?.signal.aborted) finish(false)
          releaseLaunch()
        }
      )
    })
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
    this.trackDisconnected()
  }

  async revokeAllPermissions(
    origin: string,
    initiatedBy: 'wallet' | 'site' = 'wallet'
  ): Promise<void> {
    const connection = await dappManager.getConnection(origin)
    await dappManager.removeConnection(origin, initiatedBy)
    await new ChromeConfidentialFundingStore().deleteShieldSiteGrantsByOrigin(origin)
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
      await Promise.allSettled(events)
    }
    this.trackDisconnected()
  }

  private trackDisconnected(): void {
    trackEvent(ANALYTICS_EVENTS.DAPP_DISCONNECTED, {
      pageId: PAGE_IDS.DAPP
    })
  }

  getPermissions(): DAppPermission[] {
    return Array.from(this.permissions.values())
  }

  async getAllConnectedDApps(): Promise<ConnectedDApp[]> {
    return dappManager.getAllConnections()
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

    await this.broadcastEvent(origin, 'accountsChanged', {
      transparent: account.addresses.transparent,
      shielded: account.addresses.shielded
    })

    trackEvent(ANALYTICS_EVENTS.DAPP_CONNECTED, {
      pageId: PAGE_IDS.DAPP,
      extra: { source: 'wallet_prompt' }
    })
  }

  /**
   * Notify all connected dApps about account changes
   * @param accounts - Account info or lock/disconnect state
   *   - { transparent, shielded } = connected and unlocked
   *   - [] = connected but locked (EIP-1193 standard)
   *   - null = no authorized primary account
   */
  async notifyAccountsChanged(
    accounts: { transparent: string; shielded: string } | [] | null
  ): Promise<void> {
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
      if (dapp.boundWalletId == null) {
        continue
      }
      const bound = await this.getBoundZcashAccount(dapp.origin)
      if (!bound) {
        this.permissions.delete(dapp.origin)
        await this.broadcastEvent(dapp.origin, 'accountsChanged', null)
        continue
      }
      this.setPermissionForAccount(dapp.origin, bound.account)

      try {
        await this.broadcastEvent(dapp.origin, 'accountsChanged', {
          transparent: bound.account.addresses.transparent,
          shielded: bound.account.addresses.shielded
        })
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
      const reference = this.getZcashAccountReference(dapp)
      if (
        reference?.walletId !== params.walletId ||
        reference.accountId !== params.accountId ||
        !connectionAuthorizesAccount(dapp, reference)
      ) {
        continue
      }

      this.permissions.set(dapp.origin, {
        origin: dapp.origin,
        accounts: [params.accounts.transparent, params.accounts.shielded],
        timestamp: Date.now()
      })

      try {
        await this.broadcastEvent(dapp.origin, 'accountsChanged', params.accounts)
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
    const tabs = await chrome.tabs.query({})

    for (const tab of tabs) {
      if (!tab.id || !tab.url) continue

      // Strict origin matching
      let tabOrigin: string
      try {
        tabOrigin = new URL(tab.url).origin
      } catch (e) {
        continue // Invalid URL, skip
      }

      if (tabOrigin === origin) {
        try {
          await chrome.tabs.sendMessage(tab.id, {
            type: 'NOIR_EVENT',
            chainId,
            eventName,
            data
          })
        } catch (error) {
          // Tab might be closed or unresponsive, ignore
        }
      }
    }
  }
}

export const dappHandler = new DAppHandler()
