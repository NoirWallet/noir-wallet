import { DEFAULT_REQUEST_TIMEOUT_MS } from '@/config/extension'
import { createBitcoinWalletRuntimeError } from '@/core/chains/bitcoin'
import { createEvmWalletRuntimeError } from '@/core/chains/evm'
import { parseAssetId } from '@/core/chains/registry'
import {
  applyTokenDisplayPolicy,
  PORTFOLIO_AUTOMATIC_REFRESH_MAX_AGE_MS,
  type PortfolioReadModel,
  type TokenDisplayPolicy
} from '@/core/portfolio'
import {
  BitcoinDiscoveryReadError,
  BitcoinPortfolioCoordinatorError
} from '@/infrastructure/chains/bitcoin'
import {
  deleteIndexedDbPortfolioCache,
  IndexedDbPortfolioCacheRepository
} from '@/infrastructure/persistence/repositories'
import { subscribeTransactionPortfolioInvalidations } from '@/infrastructure/persistence/repositories/transaction-portfolio-invalidation'
import { PortfolioCoordinatorError } from '@/infrastructure/portfolio'
import type { BackgroundPortfolioService } from '@/infrastructure/portfolio/background-portfolio-service'
import { DedupPromise, withTimeout } from '@/lib/async-utils'
import { logger } from '@/lib/logger'
import { getOwnExtensionSenderContext } from '@/lib/runtime-message-security'
import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import { useWalletStore } from '@/store/wallet-store'
import { BitcoinAddressBalancesCoordinator } from '@/background/bitcoin-address-balances'
import { refreshConfidentialBalanceSource } from '@/store/balance/confidential-source'
import type { ConfidentialFundingCoordinator } from '@/background/confidential-funding-coordinator'
import { mapEvmWalletRuntimeError } from '@/background/evm-wallet-runtime-error'
import { createBackgroundPortfolioCoordinator } from '@/background/portfolio'

const BALANCE_PORT = 'noir:balances'
const BALANCE_ALARM = 'noir:balances:refresh'

type BalanceScope = PortfolioReadModel['scope']
type PortfolioConfiguration = Parameters<typeof createBackgroundPortfolioCoordinator>

interface BalanceStoreOptions {
  readonly bitcoinAddressBalancesEnabled: boolean
  readonly ready: () => Promise<unknown>
  readonly hasUnlockSession: () => Promise<boolean>
  readonly readConfidentialSource: () => ConfidentialFundingCoordinator | null
  readonly readTokenDisplayPolicy: () => Promise<TokenDisplayPolicy>
  readonly readAssetInventory: (model: PortfolioReadModel | null) => {
    readonly userAssets: readonly unknown[]
    readonly detectedAssets: readonly unknown[]
    readonly protocolAssets: readonly unknown[]
  }
  readonly refreshProtocolAssets: () => Promise<void>
  readonly discoverTokens: (scope: BalanceScope, force: boolean) => Promise<void>
  readonly observe: (model: PortfolioReadModel) => void
}

export class BalanceStore {
  private coordinator: BackgroundPortfolioService | null = null
  private readonly bitcoin = new BitcoinAddressBalancesCoordinator()
  private readonly bitcoinReads = new Map<string, ReturnType<typeof this.bitcoin.readActive>>()
  private readonly ports = new Map<chrome.runtime.Port, boolean>()
  private readonly visibleRefresh = new DedupPromise<void>()
  private alarmQueue: Promise<unknown> = Promise.resolve()

  static clearCache(): Promise<void> {
    return deleteIndexedDbPortfolioCache()
  }

  static async clearAccountCache(scope: BalanceScope): Promise<void> {
    await new IndexedDbPortfolioCacheRepository().deleteByAccountScope(scope)
  }

  constructor(private readonly options: BalanceStoreOptions) {
    subscribeTransactionPortfolioInvalidations(async ({ scope, chainIds }) => {
      const coordinator = this.coordinator
      if (!coordinator) return
      try {
        await coordinator.invalidate(scope, chainIds, { refresh: false })
        if (scope.network !== DEFAULT_NETWORK || !(await coordinator.isActiveAccount(scope))) return
        void coordinator.refreshActive(chainIds, { automatic: true }).catch(error => {
          logger.warn('Portfolio transaction refresh failed', undefined, undefined, error)
        })
      } catch (error) {
        logger.warn('Portfolio transaction invalidation failed', undefined, undefined, error)
      }
    })
  }

  configure(
    networks: PortfolioConfiguration[0],
    customNetworks: PortfolioConfiguration[1],
    userAssets: PortfolioConfiguration[2],
    protocolAssets: PortfolioConfiguration[3],
    settings: PortfolioConfiguration[4]
  ): void {
    this.coordinator?.dispose()
    this.coordinator = createBackgroundPortfolioCoordinator(
      networks,
      customNetworks,
      userAssets,
      protocolAssets,
      settings,
      async (model, refresh) => {
        try {
          return (
            (await this.options.readConfidentialSource()?.enrichPortfolio(model, refresh)) ?? model
          )
        } catch (error) {
          logger.warn('Confidential balance projection failed', undefined, undefined, error)
          return model
        }
      }
    )
  }

  readCachedActive(): Promise<PortfolioReadModel | null> {
    return this.coordinator?.readCachedActive() ?? Promise.resolve(null)
  }

  refreshActive(...args: Parameters<BackgroundPortfolioService['refreshActive']>) {
    return this.coordinator?.refreshActive(...args) ?? Promise.resolve(null)
  }

  invalidate(...args: Parameters<BackgroundPortfolioService['invalidate']>) {
    return this.coordinator?.invalidate(...args) ?? Promise.resolve()
  }

  isActiveAccount(
    scope: Parameters<BackgroundPortfolioService['isActiveAccount']>[0]
  ): Promise<boolean> {
    return this.coordinator?.isActiveAccount(scope) ?? Promise.resolve(false)
  }

  async setBitcoinAddressType(input: Parameters<typeof this.bitcoin.setActive>[0]) {
    const result = await this.bitcoin.setActive(input)
    this.bitcoinReads.delete(JSON.stringify([input.walletId, input.accountId]))
    return result
  }

  readBitcoinAddressBalances() {
    const { currentWalletId, currentAccountId } = useWalletStore.getState()
    const key = JSON.stringify([currentWalletId, currentAccountId])
    const pending = this.bitcoinReads.get(key)
    if (pending) return pending
    const read = this.bitcoin.readActive().finally(() => {
      if (this.bitcoinReads.get(key) === read) this.bitcoinReads.delete(key)
    })
    this.bitcoinReads.set(key, read)
    return read
  }

  attach(port: chrome.runtime.Port): boolean {
    if (port.name !== BALANCE_PORT) return false
    if (
      !port.sender ||
      getOwnExtensionSenderContext(port.sender, chrome.runtime.id) !== 'extension-page'
    ) {
      port.disconnect()
      return true
    }
    this.ports.set(port, false)
    port.onDisconnect.addListener(() => {
      const wasVisible = this.ports.get(port)
      this.ports.delete(port)
      if (wasVisible) this.updateAlarm()
    })
    port.onMessage.addListener((visible: unknown) => {
      if (typeof visible !== 'boolean' || !this.ports.has(port) || this.ports.get(port) === visible)
        return
      const wasVisible = this.hasVisibleConsumer()
      this.ports.set(port, visible)
      if (visible && !wasVisible) this.refreshVisible()
      this.updateAlarm()
    })
    return true
  }

  onAlarm(name: string): boolean {
    if (name !== BALANCE_ALARM) return false
    if (this.hasVisibleConsumer()) this.refreshVisible()
    this.updateAlarm()
    return true
  }

  route(
    message: Readonly<Record<string, unknown>>,
    sendResponse: (response: unknown) => void
  ): boolean {
    if (message.type === 'GET_BITCOIN_ADDRESS_BALANCES') {
      if (!this.options.bitcoinAddressBalancesEnabled) {
        sendResponse({ error: createBitcoinWalletRuntimeError('unavailable') })
        return true
      }
      void this.readBitcoinAddressBalances()
        .then(result => sendResponse({ result }))
        .catch(error => {
          logger.warn(
            `Bitcoin address balances unavailable: ${error instanceof Error ? error.name : 'UnknownError'}`
          )
          sendResponse({ error: 'Bitcoin address balances unavailable' })
        })
      return true
    }
    if (message.type !== 'GET_PORTFOLIO') return false
    const coordinator = this.coordinator
    if (!coordinator) {
      sendResponse({ error: createEvmWalletRuntimeError('unavailable') })
      return true
    }
    void this.readRequest(coordinator, message)
      .then(sendResponse)
      .catch(error => sendResponse(this.mapRequestError(error)))
    return true
  }

  private hasVisibleConsumer(): boolean {
    return [...this.ports.values()].includes(true)
  }

  private updateAlarm(): void {
    this.alarmQueue = this.alarmQueue
      .then(async () => {
        if (!this.hasVisibleConsumer()) await chrome.alarms.clear(BALANCE_ALARM)
        else if (!(await chrome.alarms.get(BALANCE_ALARM)))
          await chrome.alarms.create(BALANCE_ALARM, {
            when: Date.now() + PORTFOLIO_AUTOMATIC_REFRESH_MAX_AGE_MS
          })
      })
      .catch(() => {})
  }

  private refreshVisible(): void {
    void this.visibleRefresh
      .run(async () => {
        await this.options.ready()
        if (!this.hasVisibleConsumer() || !(await this.options.hasUnlockSession())) return
        await this.refreshActive(undefined, { automatic: true })
      })
      .catch(() => {})
  }

  private async readRequest(
    coordinator: BackgroundPortfolioService,
    message: Readonly<Record<string, unknown>>
  ) {
    let current = coordinator
    const scope =
      typeof message.expectedWalletId === 'string' && typeof message.expectedAccountId === 'string'
        ? { keyDomainId: message.expectedWalletId, accountId: message.expectedAccountId }
        : null
    const matches = async () =>
      current === this.coordinator &&
      (scope
        ? current.isActiveAccount(scope)
        : message.expectedWalletId === undefined && message.expectedAccountId === undefined)
    if (!(await matches())) throw new Error('Portfolio Account changed')

    const channel = message.channel
    const refresh = message.action === 'refresh'
    const chainIds = Array.isArray(message.chainIds)
      ? (message.chainIds as readonly string[])
      : undefined
    const refreshAll = refresh && channel === undefined && !chainIds
    const waitForDiscovery = refreshAll && message.waitForTokenDiscovery === true && scope !== null
    let model: PortfolioReadModel | null
    if (channel === 'confidential') {
      const source = this.options.readConfidentialSource()
      if (
        !refresh ||
        !scope ||
        !source ||
        !(await this.options.hasUnlockSession()) ||
        !(await matches())
      ) {
        throw Object.assign(new Error('Shield balance unavailable'), {
          balanceErrorCode: 'account_unavailable'
        })
      }
      await refreshConfidentialBalanceSource(
        {
          coordinator: source,
          isCurrentBalanceScope: async () =>
            source === this.options.readConfidentialSource() &&
            (await this.options.hasUnlockSession()) &&
            (await matches())
        },
        {
          scope: { network: DEFAULT_NETWORK, ...scope },
          authorize: message.authorize === true,
          automatic: message.automatic === true
        }
      )
      model = await coordinator.readCachedActive()
    } else {
      model = refresh
        ? await coordinator.refreshActive(chainIds, {
            automatic: message.automatic === true,
            refreshConfidential: message.refreshConfidential !== false
          })
        : await coordinator.readCachedActive()
    }
    if (!(await matches())) throw new Error('Portfolio Account changed')

    if (waitForDiscovery && model?.chains.some(chain => chain.chain.family === 'evm')) {
      await withTimeout(
        this.options.discoverTokens(model.scope, message.forceDiscovery === true),
        DEFAULT_REQUEST_TIMEOUT_MS,
        'Initial token discovery'
      ).catch(() => {})
      const next = this.coordinator
      if (!next || !(await next.isActiveAccount(model.scope)))
        throw new Error('Portfolio Account changed')
      const discovered = await next.readCachedActive().catch(() => null)
      if (next !== current && !discovered) throw new Error('Portfolio runtime changed')
      current = next
      model = discovered ?? model
    }

    const policy = await this.options.readTokenDisplayPolicy()
    const detailAssetId =
      scope && typeof message.detailAssetId === 'string'
        ? parseAssetId(message.detailAssetId).id
        : undefined
    if (
      !(await matches()) ||
      (scope &&
        model &&
        (model.scope.keyDomainId !== scope.keyDomainId ||
          model.scope.accountId !== scope.accountId))
    ) {
      throw new Error('Portfolio Account changed')
    }
    if (refresh && model && channel === undefined) this.options.observe(model)
    if (refreshAll && model) {
      void this.options.refreshProtocolAssets().catch(() => {})
      if (!waitForDiscovery)
        void this.options
          .discoverTokens(model.scope, message.forceDiscovery === true)
          .catch(() => {})
    }
    return {
      result: {
        model: model ? applyTokenDisplayPolicy(model, policy, detailAssetId) : null,
        ...this.options.readAssetInventory(model)
      }
    }
  }

  private mapRequestError(error: unknown) {
    if (error instanceof Error && 'balanceErrorCode' in error) {
      return { error: error.message, balanceErrorCode: error.balanceErrorCode }
    }
    const bitcoin =
      error instanceof PortfolioCoordinatorError &&
      error.cause instanceof BitcoinPortfolioCoordinatorError
        ? error.cause
        : null
    console.warn(
      '[Portfolio] Request failed at stage:',
      error instanceof PortfolioCoordinatorError ? error.stage : 'unknown',
      'Bitcoin stage:',
      bitcoin?.stage ?? 'unknown',
      'Discovery stage:',
      bitcoin?.cause instanceof BitcoinDiscoveryReadError ? bitcoin.cause.stage : 'unknown'
    )
    return { error: mapEvmWalletRuntimeError(error) }
  }
}
