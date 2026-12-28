import { DEFAULT_REQUEST_TIMEOUT_MS } from '@/config/extension'
import { parseAssetId } from '@/core/chains/registry'
import {
  applyTokenDisplayPolicy,
  type PortfolioReadModel,
  type TokenDisplayPolicy
} from '@/core/portfolio'
import type {
  ConfidentialBalanceSource,
  RefreshConfidentialBalance
} from '@/core/portfolio/confidential-balances'
import { withTimeout } from '@/lib/async-utils'
import { DEFAULT_NETWORK } from '@/infrastructure/chains/runtime-network'
import type {
  BackgroundPortfolioService,
  BackgroundPortfolioServiceOptions
} from './background-portfolio-service'

export interface PortfolioRequestDependencies {
  readonly hasUnlockSession: () => Promise<boolean>
  readonly readConfidentialSource: () =>
    | (ConfidentialBalanceSource & { enrichPortfolio: BackgroundPortfolioServiceOptions['enrich'] })
    | null
  readonly refreshConfidentialBalance: RefreshConfidentialBalance
  readonly readTokenDisplayPolicy: () => Promise<TokenDisplayPolicy>
  readonly readAssetInventory: (model: PortfolioReadModel | null) => {
    readonly userAssets: readonly unknown[]
    readonly detectedAssets: readonly unknown[]
    readonly protocolAssets: readonly unknown[]
  }
  readonly discoverTokens: (scope: PortfolioReadModel['scope'], force: boolean) => Promise<void>
  readonly observe: (model: PortfolioReadModel) => void
}

export async function readPortfolioRequest(
  coordinator: BackgroundPortfolioService,
  message: Readonly<Record<string, unknown>>,
  dependencies: PortfolioRequestDependencies,
  readCurrentCoordinator: () => BackgroundPortfolioService | null
) {
  let current = coordinator
  const scope =
    typeof message.expectedWalletId === 'string' && typeof message.expectedAccountId === 'string'
      ? { keyDomainId: message.expectedWalletId, accountId: message.expectedAccountId }
      : null
  const matches = async () =>
    current === readCurrentCoordinator() &&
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
    const source = dependencies.readConfidentialSource()
    if (
      !refresh ||
      !scope ||
      !source ||
      !(await dependencies.hasUnlockSession()) ||
      !(await matches())
    ) {
      throw Object.assign(new Error('Shield balance unavailable'), {
        balanceErrorCode: 'account_unavailable'
      })
    }
    await dependencies.refreshConfidentialBalance(
      {
        coordinator: source,
        isCurrentBalanceScope: async () =>
          source === dependencies.readConfidentialSource() &&
          (await dependencies.hasUnlockSession()) &&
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

  if (waitForDiscovery && model && coordinator.supportsTokenDiscovery(model)) {
    await withTimeout(
      dependencies.discoverTokens(model.scope, message.forceDiscovery === true),
      DEFAULT_REQUEST_TIMEOUT_MS,
      'Initial token discovery'
    ).catch(() => {})
    const next = readCurrentCoordinator()
    if (!next || !(await next.isActiveAccount(model.scope)))
      throw new Error('Portfolio Account changed')
    const discovered = await next.readCachedActive().catch(() => null)
    if (next !== current && !discovered) throw new Error('Portfolio runtime changed')
    current = next
    model = discovered ?? model
  }

  const policy = await dependencies.readTokenDisplayPolicy()
  const detailAssetId =
    scope && typeof message.detailAssetId === 'string'
      ? parseAssetId(message.detailAssetId).id
      : undefined
  if (
    !(await matches()) ||
    (scope &&
      model &&
      (model.scope.keyDomainId !== scope.keyDomainId || model.scope.accountId !== scope.accountId))
  ) {
    throw new Error('Portfolio Account changed')
  }
  if (refresh && model && channel === undefined) dependencies.observe(model)
  if (refreshAll && model && !waitForDiscovery && current.supportsTokenDiscovery(model))
    void dependencies.discoverTokens(model.scope, message.forceDiscovery === true).catch(() => {})
  return {
    result: {
      model: model ? applyTokenDisplayPolicy(model, policy, detailAssetId) : null,
      ...dependencies.readAssetInventory(model)
    }
  }
}
