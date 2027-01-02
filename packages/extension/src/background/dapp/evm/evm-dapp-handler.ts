import { createEvmWalletRuntimeError } from '@/core/chains/evm'
import { getEvmExecutionCapabilities } from '@/core/chains/evm/execution-capability'
import { classifyError, isUnmappedError } from '../../../lib/errors'
import { isEvmMessageSigningRejected } from '@/lib/hardware-signing-error'
import { ConfidentialFundingApiError } from '@/services/clients/near-intents/confidential/funding-api'
import type { EvmNetworkConfig } from '@/config/networks'
import type { SigningSummary } from '@/core/keyring/domain'
import { bundledTrustedErc20Metadata } from '@/core/chains/evm/trusted-erc20-metadata'
import type { DisplayedErc20Metadata } from '@/core/chains/evm/displayed-erc20-metadata'
import { evmDisplayTokenContracts } from '@/infrastructure/chains/evm/evm-display-token-contracts'
import { readErc20DisplayMetadataBatch } from '@/infrastructure/chains/evm/evm-erc20-metadata-reader'
import { isOpStackEvmChain } from '@/infrastructure/chains/evm/evm-op-stack-fee'
import {
  EvmRpcError,
  EvmTransactionError,
  type ActiveEvmPortfolioContext,
  type EvmBalanceRpc,
  type EvmDAppReadRpc
} from '@/infrastructure/chains/evm'
import { parseEvmAccountBinding } from '@/core/chains/evm/account-binding'
import type { EvmMessageExecution } from '@/infrastructure/keyring/evm-message-signing'
import { getTrustedChainAdapter, type TrustedSigningScope } from '../../chains/index'
import {
  Eip1193ProviderError,
  EVM_DAPP_READ_METHODS,
  parseEip1193AddressBlockRequest,
  parseEip1193Call,
  parseEip1193ChainRequest,
  parseEip1193EstimateGas,
  parseEip1193Transfer,
  parseEthAccountsPermissionRequest,
  parseEvmAddress,
  parsePersonalSignRequest,
  parseTypedDataV4Request,
  toEip1193ChainId,
  type EvmDAppRuntimeMethod
} from '@/core/dapp/eip1193'
import { parseChainId } from '@/core/chains/registry'
import {
  connectionHasEvmAuthorization,
  type AccountRef,
  type DAppManager
} from '@/core/dapp/dapp-manager'
import type { DAppExecutionMode } from '@/core/dapp/dapp-execution-mode'
import type { BackgroundEvmTransferController } from '../../chains/evm/evm-transfer-controller'
import type { EvmDAppOperationRecord } from './evm-dapp-operation-store'
import type { DAppChainAccountDescriptor } from '../dapp-chain-account-catalog'
import { dappApprovalMetadata, type DAppTabInfo } from '../dapp-document'
import type {
  EvmDAppPrivateTransferPort,
  EvmDAppPrivateTransferPreparation
} from './evm-dapp-private-transfer'
import type { EvmFeeSelection } from '@/core/chains/evm/fee-selection'
import { decodeErc20CalldataRequest } from '@/core/chains/evm/contract-call-classification'
import { replaceErc20ApproveAmount } from '@/infrastructure/chains/evm/erc20-approve-amount'
import { evmTypedDataJsonForDigest } from '@/infrastructure/chains/evm/evm-typed-data-copy'
import {
  activeDAppSessionAccountMatches,
  selectDAppSessionAccounts,
  type DAppSessionAccountProposal,
  type DAppSessionAccountSelection
} from '../dapp-session-accounts'
import type { DAppHandler } from '../dapp-handler'

export interface EvmDAppApprovalPort {
  readonly requestExternalApproval: (
    origin: string,
    action: string,
    data?: unknown,
    options?: {
      readonly onNetworkFeeTierChange?: (tier: 'low' | 'standard' | 'fast') => Promise<unknown>
      readonly onEvmFeeSelectionChange?: (selection: EvmFeeSelection) => Promise<unknown>
      readonly onEvmApprovalAmountChange?: (amountRaw: string) => Promise<unknown>
      readonly onEvmFeeTierPreviews?: () => Promise<unknown>
      readonly onEvmTransferPrivacyChange?: (enabled: boolean) => Promise<unknown>
    }
  ) => ReturnType<DAppHandler['requestExternalApproval']>
  readonly broadcastProviderEvent: (
    origin: string,
    chainId: 'evm',
    eventName: 'accountsChanged' | 'chainChanged' | 'connect' | 'disconnect',
    data: unknown
  ) => Promise<void>
  readonly cancelPendingApprovals: (origin: string, chainId: 'evm') => number
}

export interface BackgroundEvmDAppHandlerOptions {
  readonly network: EvmNetworkConfig
  /** Gas Station entry rules; injected so this handler stays importable from Node tests. */
  readonly gasStation?: {
    /** Mainnet + Station-enabled chain + signing-capable account; read failures are unavailable. */
    readonly available: (walletSource: unknown) => Promise<boolean>
    /** Incognito entry rule: the Station balance must cover this network fee. */
    readonly coversNetworkFee: (input: {
      readonly feeRaw: string
      readonly standardFeeRaw: string | null
    }) => Promise<boolean>
  }
  readonly manager: Pick<
    DAppManager,
    | 'getAllConnections'
    | 'getAuthorizationRevision'
    | 'getChainAuthorization'
    | 'addEvmAuthorizedAccount'
    | 'removeEvmAuthorization'
    | 'setEvmAuthorizedAccounts'
  >
  readonly approval: EvmDAppApprovalPort
  readonly loadActiveContext: () => Promise<ActiveEvmPortfolioContext | null>
  readonly readDisabledNetworkAccount?: () => Promise<ActiveEvmPortfolioContext | null>
  readonly enableAccountNetwork?: (account: AccountRef) => Promise<void>
  readonly listAccounts?: () => Promise<readonly DAppChainAccountDescriptor[]>
  readonly getUnlockEpoch: () => Promise<string | null>
  readonly runActiveOperation: <T>(operation: () => Promise<T>) => Promise<T>
  readonly transferController: BackgroundEvmTransferController | null
  readonly privateTransfer?: EvmDAppPrivateTransferPort
  readonly onTransactionSubmitted?: () => Promise<void>
  readonly onSendQueueBlocked?: () => Promise<void>
  readonly operationStore: Readonly<{
    put: (record: EvmDAppOperationRecord) => Promise<void>
    delete: (transactionId: string) => Promise<void>
  }>
  readonly messageExecution: Pick<EvmMessageExecution, 'prepare' | 'confirm' | 'cancel'>
  readonly rpc: Pick<EvmBalanceRpc, 'getNativeBalance'> & EvmDAppReadRpc
  readonly resolveExecutionIdentity?: (
    account: Readonly<{
      context: ActiveEvmPortfolioContext
      reference: AccountRef
      mainAddress: string
    }>
  ) => Promise<EvmDAppExecutionIdentity>
  readonly switchNetwork?: (
    requested: ReturnType<typeof parseEip1193ChainRequest>,
    origin: string,
    action: 'switch' | 'add',
    tabInfo: EvmDAppTabInfo
  ) => Promise<void>
}

export interface EvmDAppExecutionIdentity {
  readonly mode: DAppExecutionMode
  readonly address: string
  readonly revision?: number
}

function isSendQueueUnavailable(error: unknown): boolean {
  return error instanceof EvmTransactionError && error.code === 'nonce-queue-unavailable'
}

interface EvmNativeShortage {
  readonly availableNativeBalanceRaw: string
  readonly transactionValueRaw: string
  readonly maximumGasCostRaw: string
}

/** Gas Station pays the fee, never the transaction principal. */
function isEvmPrincipalShortage(funding: EvmNativeShortage): boolean {
  try {
    return BigInt(funding.availableNativeBalanceRaw) < BigInt(funding.transactionValueRaw)
  } catch {
    return true
  }
}

export function mapEvmTransactionPreparationError(error: unknown): unknown {
  if (isSendQueueUnavailable(error)) {
    return new Eip1193ProviderError(
      -32000,
      createEvmWalletRuntimeError('nonce-queue-unavailable').message
    )
  }
  return error instanceof EvmTransactionError && error.code === 'insufficient-funds'
    ? new Eip1193ProviderError(-32000, 'Insufficient funds for the transaction and network fee.')
    : error
}

export function mapEvmMessageSigningError(error: unknown): Eip1193ProviderError {
  if (error instanceof Eip1193ProviderError) return error
  if (isEvmMessageSigningRejected(error)) {
    return new Eip1193ProviderError(4001, 'User rejected the signature request.')
  }
  return new Eip1193ProviderError(-32000, 'Unable to sign the reviewed message.')
}

function describePrivateTransferPreparationError(error: unknown): string {
  if (error instanceof Eip1193ProviderError && error.code === 4200) return error.message
  if (
    error instanceof ConfidentialFundingApiError &&
    (error.ambiguous || error.status === 429 || (error.status !== null && error.status >= 500))
  ) {
    return 'Confidential quote service is unavailable. Try again later or choose a direct transfer.'
  }
  const classified = classifyError(error)
  if (
    (error instanceof EvmTransactionError && error.code === 'insufficient-funds') ||
    classified.userMessage.startsWith('Insufficient ')
  ) {
    return 'Balance cannot cover the exact receive amount and fees. Enter a smaller amount in the dApp or choose a direct transfer.'
  }
  if (!isUnmappedError(error)) {
    return classified.userMessage
  }
  return 'Unable to quote the exact receive amount. If you used Max, reduce the amount in the dApp to leave room for route costs; otherwise retry or choose a direct transfer.'
}

export interface EvmDAppRequest {
  readonly method: EvmDAppRuntimeMethod
  readonly params?: readonly unknown[] | Readonly<Record<string, unknown>>
}

export type EvmDAppTabInfo = DAppTabInfo

function evmDappContractRpc(rpc: EvmDAppReadRpc) {
  return {
    getCode: rpc.getCode.bind(rpc),
    callContract: (address: string, data: string, signal?: AbortSignal) =>
      rpc.call({ to: address, data, valueRaw: '0' }, 'latest', signal)
  }
}

async function readEvmDappDisplayTokenMetadata(
  rpc: EvmDAppReadRpc,
  network: EvmNetworkConfig,
  summary: SigningSummary
): Promise<readonly DisplayedErc20Metadata[]> {
  try {
    const trusted = bundledTrustedErc20Metadata(network.networkMode, summary.chainId)
    const addresses = evmDisplayTokenContracts(
      summary,
      trusted.map(token => token.contractAddress)
    )
    if (addresses.length === 0) return []
    return await readErc20DisplayMetadataBatch(evmDappContractRpc(rpc), addresses)
  } catch {
    // A metadata lookup must not block the approval. The page keeps the raw amount.
    return []
  }
}

interface ActiveEvmDAppAccount {
  readonly context: ActiveEvmPortfolioContext
  readonly reference: AccountRef
  readonly address: string
  readonly executionMode: DAppExecutionMode
  readonly modeRevision: number
  readonly unlockEpoch: string
  readonly networkEnabled: boolean
}

interface AuthorizedEvmDAppAccount extends ActiveEvmDAppAccount {
  readonly authorizationRevision: number
}

function accountRefsEqual(left: AccountRef, right: AccountRef): boolean {
  return left.walletId === right.walletId && left.accountId === right.accountId
}

function activeAccountsEqual(left: ActiveEvmDAppAccount, right: ActiveEvmDAppAccount): boolean {
  return (
    accountRefsEqual(left.reference, right.reference) &&
    left.context.generationId === right.context.generationId &&
    left.context.chainAccount.id === right.context.chainAccount.id &&
    left.unlockEpoch === right.unlockEpoch &&
    left.modeRevision === right.modeRevision &&
    left.address === right.address &&
    left.executionMode === right.executionMode
  )
}

function toRpcQuantity(value: string): string {
  if (!/^(?:0|[1-9][0-9]*)$/.test(value)) {
    throw new Error('Invalid EVM quantity')
  }
  return `0x${BigInt(value).toString(16)}`
}

function permissionsFor(
  addresses: readonly string[]
): readonly Readonly<Record<string, unknown>>[] {
  return Object.freeze([
    Object.freeze({
      parentCapability: 'eth_accounts',
      caveats: Object.freeze([
        Object.freeze({
          type: 'restrictReturnedAccounts',
          value: Object.freeze([...addresses])
        })
      ])
    })
  ])
}

export class BackgroundEvmDAppHandler {
  private readonly chainId: ReturnType<typeof parseChainId>['id']
  private readonly eip1193ChainId: `0x${string}`
  private readonly lifetime = new AbortController()

  constructor(private readonly options: BackgroundEvmDAppHandlerOptions) {
    this.chainId = parseChainId(options.network.chainId).id
    this.eip1193ChainId = toEip1193ChainId(options.network.numericChainId)
  }

  deactivate(): void {
    this.lifetime.abort()
  }

  private assertActiveRuntime(): void {
    if (this.lifetime.signal.aborted) {
      throw new Eip1193ProviderError(
        4901,
        'The active EVM network changed. Review the request again.'
      )
    }
  }

  async request(
    request: EvmDAppRequest,
    origin: string,
    tabInfo: EvmDAppTabInfo
  ): Promise<unknown> {
    this.assertActiveRuntime()
    const params = Array.isArray(request.params) ? request.params : undefined
    if (request.method === 'eth_getCode') return this.getCode(params)
    if (request.method === 'eth_call' && params !== undefined) return this.call(params, origin)
    if (
      request.method === 'eth_getBalance' ||
      request.method === 'eth_getTransactionCount' ||
      request.method === 'eth_estimateGas'
    ) {
      const authorized = await this.loadOptionalAuthorizedAccount(origin)
      if (authorized) {
        if (request.method === 'eth_getBalance') return this.getBalance(params, origin)
        if (request.method === 'eth_getTransactionCount') {
          return this.getTransactionCount(params, origin)
        }
        return this.estimateGas(params, origin)
      }
    }
    if ((EVM_DAPP_READ_METHODS as readonly string[]).includes(request.method)) {
      try {
        return await this.options.rpc.requestDAppRead(
          request.method as (typeof EVM_DAPP_READ_METHODS)[number],
          request.params ?? []
        )
      } catch (error) {
        if (error instanceof EvmRpcError && error.rpcCode !== undefined && error.rpcMessage) {
          throw new Eip1193ProviderError(error.rpcCode, error.rpcMessage)
        }
        throw error
      }
    }
    switch (request.method) {
      case 'eth_chainId':
        return this.eip1193ChainId
      case 'net_version':
        return String(this.options.network.numericChainId)
      case 'eth_accounts':
        return this.getAccounts(origin)
      case 'eth_coinbase':
        return (await this.getAccounts(origin))[0] ?? null
      case 'eth_requestAccounts':
        return this.requestAccounts(origin, tabInfo)
      case 'wallet_getPermissions':
        return this.getPermissions(origin)
      case 'wallet_requestPermissions':
        parseEthAccountsPermissionRequest(params)
        await this.requestAccounts(origin, tabInfo, true)
        return this.getPermissions(origin)
      case 'wallet_revokePermissions':
        parseEthAccountsPermissionRequest(params)
        await this.options.runActiveOperation(async () => {
          await this.options.manager.removeEvmAuthorization(origin)
          this.options.approval.cancelPendingApprovals(origin, 'evm')
          await this.options.approval
            .broadcastProviderEvent(origin, 'evm', 'accountsChanged', [])
            .catch(() => {})
        })
        return null
      case 'wallet_addEthereumChain': {
        const requested = parseEip1193ChainRequest(params, {
          allowAddChainMetadata: true
        })
        if (requested.chainId === this.eip1193ChainId) return null
        if (!this.options.switchNetwork) {
          throw new Eip1193ProviderError(4902, 'The requested EVM chain is not configured.')
        }
        await this.options.switchNetwork(requested, origin, 'add', tabInfo)
        return null
      }
      case 'wallet_switchEthereumChain': {
        const requested = parseEip1193ChainRequest(params)
        if (requested.chainId === this.eip1193ChainId) return null
        if (!this.options.switchNetwork) {
          throw new Eip1193ProviderError(4902, 'The requested EVM chain is not configured.')
        }
        await this.options.switchNetwork(requested, origin, 'switch', tabInfo)
        return null
      }
      case 'eth_sendTransaction':
        return this.sendTransaction(params, origin, tabInfo)
      case 'personal_sign':
      case 'eth_signTypedData_v4': {
        const payload =
          request.method === 'personal_sign'
            ? parsePersonalSignRequest(params)
            : parseTypedDataV4Request(params, this.options.network.numericChainId)
        try {
          return await this.signMessage(origin, payload, tabInfo)
        } catch (error) {
          this.assertActiveRuntime()
          throw mapEvmMessageSigningError(error)
        }
      }
    }
  }

  async notifyAccountsChanged(origin?: string): Promise<void> {
    const connections = await this.options.manager.getAllConnections()
    const evmConnections = connections.filter(
      connection =>
        (origin === undefined || connection.origin === origin) &&
        connectionHasEvmAuthorization(connection)
    )
    if (evmConnections.length === 0) return
    await Promise.all(
      evmConnections.map(async connection => {
        const accounts = await this.getAccounts(connection.origin).catch(() => [])
        await this.options.approval
          .broadcastProviderEvent(connection.origin, 'evm', 'accountsChanged', accounts)
          .catch(() => {})
      })
    )
  }

  /** The wallet connection coordinator holds the account-transition lock. */
  async connectCurrentAccountToDApp(origin: string): Promise<void> {
    this.assertActiveRuntime()
    const active = await this.requireUnlockedActiveAccount()
    await this.options.manager.addEvmAuthorizedAccount(
      origin,
      this.chainId,
      active.reference,
      active.executionMode
    )
    const accounts = await this.getAccounts(origin)
    await this.options.approval.broadcastProviderEvent(origin, 'evm', 'accountsChanged', accounts)
  }

  async notifyChainChanged(numericChainId: number, origin?: string): Promise<void> {
    const chainId = toEip1193ChainId(numericChainId)
    const connections = await this.options.manager.getAllConnections()
    const evmConnections = connections.filter(
      connection =>
        (origin === undefined || connection.origin === origin) &&
        connectionHasEvmAuthorization(connection)
    )
    await Promise.all(
      evmConnections.map(connection =>
        this.options.approval
          .broadcastProviderEvent(connection.origin, 'evm', 'chainChanged', chainId)
          .catch(() => {})
      )
    )
  }

  async prepareSessionAccountSelection(
    origin: string,
    scope: { readonly chainId: string; readonly chainName: string; readonly iconChain: string }
  ): Promise<DAppSessionAccountProposal> {
    const chainId = parseChainId(scope.chainId).id
    if (parseChainId(chainId).namespace !== 'eip155') {
      throw new Eip1193ProviderError(5100, 'The requested CAIP-25 scope is not an EVM chain.')
    }
    const active = await this.requireUnlockedActiveAccount()
    const existing = await this.options.manager.getChainAuthorization(
      origin,
      chainId,
      active.executionMode
    )
    const available = await this.listAvailableAccounts(active)
    const accounts = available.map(item =>
      Object.freeze({
        ...item,
        required: accountRefsEqual(item.reference, active.reference)
      })
    )
    return Object.freeze({
      chainId,
      chainName: scope.chainName,
      iconChain: scope.iconChain,
      executionMode: active.executionMode,
      accounts: Object.freeze(accounts),
      preselectedIds: Object.freeze(
        accounts
          .filter(
            item =>
              item.required ||
              existing?.accounts.some(account => accountRefsEqual(account, item.reference))
          )
          .map(item => item.id)
      ),
      activeReference: active.reference,
      activeAddress: active.address
    })
  }

  async resolveSessionAccountSelection(
    proposal: DAppSessionAccountProposal,
    selectedIds: readonly string[]
  ): Promise<DAppSessionAccountSelection> {
    this.assertActiveRuntime()
    const current = await this.requireUnlockedActiveAccount()
    if (
      proposal.executionMode !== current.executionMode ||
      !activeDAppSessionAccountMatches(proposal, current)
    ) {
      throw new Eip1193ProviderError(
        4100,
        'The active EVM account changed. Review the connection request again.'
      )
    }
    return selectDAppSessionAccounts(proposal, selectedIds)
  }

  getSessionAccounts(
    origin: string,
    chainIdValue: string = this.chainId
  ): Promise<readonly string[]> {
    return this.getAccounts(origin, chainIdValue)
  }

  private async getAccounts(origin: string, sessionChainId?: string): Promise<readonly string[]> {
    try {
      const chain = parseChainId(sessionChainId ?? this.chainId)
      if (chain.namespace !== 'eip155') return Object.freeze([])
      const revision = await this.options.manager.getAuthorizationRevision(origin)
      const active = await this.requireUnlockedActiveAccount()
      const authorization = await this.options.manager.getChainAuthorization(
        origin,
        chain.id,
        active.executionMode
      )
      if (
        !authorization ||
        (sessionChainId === undefined &&
          !authorization.accounts.some(account => accountRefsEqual(account, active.reference)))
      ) {
        return Object.freeze([])
      }
      const available = await this.listAvailableAccounts(active)
      if (
        !activeAccountsEqual(active, await this.requireUnlockedActiveAccount()) ||
        revision !== (await this.options.manager.getAuthorizationRevision(origin))
      ) {
        return Object.freeze([])
      }
      return Object.freeze([
        ...new Set(
          available
            .filter(item =>
              authorization.accounts.some(account => accountRefsEqual(account, item.reference))
            )
            .map(item => item.address)
        )
      ])
    } catch {
      return Object.freeze([])
    }
  }

  getCaip2ChainId(): string {
    return this.chainId
  }

  private async requireUnlockedActiveAccount(allowDisabled = false): Promise<ActiveEvmDAppAccount> {
    this.assertActiveRuntime()
    const unlockEpoch = await this.options.getUnlockEpoch()
    if (!unlockEpoch) {
      throw new Eip1193ProviderError(4100, 'Unlock Noir Wallet before connecting this site.')
    }
    const enabledContext = await this.options.loadActiveContext()
    const context =
      enabledContext ?? (allowDisabled ? await this.options.readDisabledNetworkAccount?.() : null)
    if (!context) throw new Eip1193ProviderError(4100, 'The active wallet has no EVM account.')
    const binding = parseEvmAccountBinding(context.chainAccount, this.chainId)
    const reference = Object.freeze({
      walletId: context.chainAccount.scope.keyDomainId,
      accountId: context.chainAccount.scope.accountId
    })
    const mainAddress = binding.address.toLowerCase()
    const executionIdentity: EvmDAppExecutionIdentity = this.options.resolveExecutionIdentity
      ? await this.options.resolveExecutionIdentity(
          Object.freeze({
            context,
            reference,
            mainAddress
          })
        )
      : Object.freeze({ mode: 'main' as const, address: mainAddress })
    const address = parseEvmAddress(executionIdentity.address, 'Execution account').toLowerCase()
    if (executionIdentity.mode === 'main' && address !== mainAddress) {
      throw new Error('Main execution identity does not match the active EVM account')
    }
    if (executionIdentity.mode === 'private' && address === mainAddress) {
      throw new Error('Confidential address must differ from the Main EVM account')
    }
    this.assertActiveRuntime()
    return Object.freeze({
      context,
      reference,
      address,
      executionMode: executionIdentity.mode,
      modeRevision: executionIdentity.revision ?? 0,
      unlockEpoch,
      networkEnabled: enabledContext !== null
    })
  }

  private requireCapability(
    active: ActiveEvmDAppAccount,
    operation: 'transaction' | 'approval' | 'personalSign' | 'typedData'
  ): void {
    const capabilities = getEvmExecutionCapabilities(active.context.keyDomainSource, {
      network: this.options.network.networkMode,
      mode: active.executionMode,
      bound: active.executionMode === 'private'
    })
    if (!capabilities.dapp || !capabilities[operation]) {
      throw new Eip1193ProviderError(
        4200,
        'This signing operation is unavailable for the active account.'
      )
    }
  }

  private async listAvailableAccounts(
    active: ActiveEvmDAppAccount
  ): Promise<readonly DAppChainAccountDescriptor[]> {
    const listed = (await this.options.listAccounts?.()) ?? []
    const activeDescriptor = listed.find(item => accountRefsEqual(item.reference, active.reference))
    const current = Object.freeze(
      activeDescriptor
        ? { ...activeDescriptor, address: active.address }
        : {
            id: JSON.stringify([active.reference.walletId, active.reference.accountId]),
            label: 'Current account',
            reference: active.reference,
            address: active.address
          }
    )
    if (active.executionMode === 'private') return Object.freeze([current])
    return Object.freeze([
      current,
      ...listed.filter(item => !accountRefsEqual(item.reference, active.reference))
    ])
  }

  private async requireAuthorizedAccount(
    origin: string,
    requestedAddress?: string
  ): Promise<AuthorizedEvmDAppAccount> {
    const authorizationRevision = await this.options.manager.getAuthorizationRevision(origin)
    const active = await this.requireUnlockedActiveAccount()
    const authorization = await this.options.manager.getChainAuthorization(
      origin,
      this.chainId,
      active.executionMode
    )
    if (
      !authorization ||
      !authorization.accounts.some(account => accountRefsEqual(account, active.reference)) ||
      authorizationRevision !== (await this.options.manager.getAuthorizationRevision(origin))
    ) {
      throw new Eip1193ProviderError(
        4100,
        'This site is not authorized for the active EVM account.'
      )
    }
    if (requestedAddress && requestedAddress.toLowerCase() !== active.address) {
      throw new Eip1193ProviderError(4100, 'The requested EVM account is not authorized.')
    }
    return Object.freeze({ ...active, authorizationRevision })
  }

  private async requireUnchangedExecutionIdentity(
    origin: string,
    expected: AuthorizedEvmDAppAccount
  ): Promise<ActiveEvmDAppAccount> {
    this.assertActiveRuntime()
    const current = await this.requireAuthorizedAccount(origin, expected.address)
    this.assertActiveRuntime()
    if (
      !activeAccountsEqual(current, expected) ||
      current.authorizationRevision !== expected.authorizationRevision
    ) {
      throw new Eip1193ProviderError(
        4100,
        'The active EVM account changed. Review the request again.'
      )
    }
    return current
  }

  private async requestAccounts(
    origin: string,
    tabInfo: EvmDAppTabInfo,
    forceReview = false
  ): Promise<readonly string[]> {
    const authorizationRevision = await this.options.manager.getAuthorizationRevision(origin)
    const enableAccountNetwork = this.options.enableAccountNetwork
    const active = await this.requireUnlockedActiveAccount(enableAccountNetwork !== undefined)
    const enableNetwork = !active.networkEnabled
    const existing = await this.options.manager.getChainAuthorization(
      origin,
      this.chainId,
      active.executionMode
    )
    if (
      !forceReview &&
      !enableNetwork &&
      existing?.accounts.some(account => accountRefsEqual(account, active.reference))
    ) {
      return this.getAccounts(origin)
    }
    const available = await this.listAvailableAccounts(active)
    const preselectedIds = available
      .filter(
        item =>
          accountRefsEqual(item.reference, active.reference) ||
          existing?.accounts.some(account => accountRefsEqual(account, item.reference))
      )
      .map(item => item.id)
    const decision = await this.options.approval.requestExternalApproval(origin, 'evmConnect', {
      chainId: this.chainId,
      chainName: 'EVM',
      connectionNetwork: {
        label: this.options.network.displayName,
        icon: this.options.network.iconChain
      },
      address: active.address,
      executionMode: active.executionMode,
      ...(enableNetwork
        ? {
            enableNetwork: {
              label: this.options.network.displayName,
              icon: this.options.network.iconChain
            }
          }
        : {}),
      accounts: available.map(item => ({
        id: item.id,
        label: item.label,
        address: item.address,
        required: accountRefsEqual(item.reference, active.reference)
      })),
      preselectedIds,
      ...dappApprovalMetadata(tabInfo)
    })
    if (!decision.approved) {
      throw new Eip1193ProviderError(4001, 'User rejected the connection request.')
    }
    return this.options.runActiveOperation(async () => {
      this.assertActiveRuntime()
      const current = await this.requireUnlockedActiveAccount(enableNetwork)
      if (!activeAccountsEqual(current, active)) {
        throw new Eip1193ProviderError(
          4100,
          'The active EVM account changed. Review the connection request again.'
        )
      }
      const selectedIds = decision.selectedIds ?? preselectedIds
      const chosen = available.filter(item => selectedIds.includes(item.id))
      if (!chosen.some(item => accountRefsEqual(item.reference, current.reference))) {
        throw new Eip1193ProviderError(4100, 'The active EVM account must remain authorized.')
      }
      if (!current.networkEnabled && enableAccountNetwork) {
        if (
          authorizationRevision !== (await this.options.manager.getAuthorizationRevision(origin))
        ) {
          throw new Eip1193ProviderError(4100, 'Site authorization changed. Connect again.')
        }
        await tabInfo.sourceDocument?.check()
        await enableAccountNetwork(current.reference)
        if (!activeAccountsEqual(await this.requireUnlockedActiveAccount(), active)) {
          throw new Eip1193ProviderError(4100, 'Wallet account changed. Connect again.')
        }
      }
      await tabInfo.sourceDocument?.check()
      await this.options.manager.setEvmAuthorizedAccounts(
        origin,
        tabInfo,
        chosen.map(item => item.reference),
        current.reference,
        authorizationRevision,
        this.chainId,
        active.executionMode
      )
      return Object.freeze([...new Set(chosen.map(item => item.address))])
    })
  }

  private async getPermissions(
    origin: string
  ): Promise<readonly Readonly<Record<string, unknown>>[]> {
    const accounts = await this.getAccounts(origin)
    return accounts.length > 0 ? permissionsFor(accounts) : Object.freeze([])
  }

  private async getBalance(
    params: readonly unknown[] | undefined,
    origin: string
  ): Promise<string> {
    if (!Array.isArray(params) || params.length !== 2 || params[1] !== 'latest') {
      throw new Eip1193ProviderError(-32602, 'eth_getBalance supports the latest block tag only.')
    }
    const address = parseEvmAddress(params[0], 'Balance account')
    const active = await this.requireAuthorizedAccount(origin, address)
    return toRpcQuantity(await this.options.rpc.getNativeBalance(active.address))
  }

  private async getCode(params: readonly unknown[] | undefined): Promise<string> {
    const request = parseEip1193AddressBlockRequest(params, {
      method: 'eth_getCode',
      addressLabel: 'Contract address',
      allowPending: false
    })
    return this.options.rpc.getCode(request.address, undefined, 'metadata')
  }

  private async loadOptionalAuthorizedAccount(
    origin: string
  ): Promise<ActiveEvmDAppAccount | null> {
    try {
      return await this.requireAuthorizedAccount(origin)
    } catch (error) {
      if (error instanceof Eip1193ProviderError && error.code === 4100) return null
      throw error
    }
  }

  private async call(params: readonly unknown[] | undefined, origin: string): Promise<string> {
    const request = parseEip1193Call(params, this.chainId)
    const active = request.from
      ? await this.requireAuthorizedAccount(origin, request.from)
      : await this.loadOptionalAuthorizedAccount(origin)
    return this.options.rpc.call(
      {
        ...(active === null ? {} : { from: active.address }),
        to: request.to,
        valueRaw: request.valueRaw,
        data: request.data
      },
      request.blockTag
    )
  }

  private async getTransactionCount(
    params: readonly unknown[] | undefined,
    origin: string
  ): Promise<string> {
    const request = parseEip1193AddressBlockRequest(params, {
      method: 'eth_getTransactionCount',
      addressLabel: 'Transaction count account',
      allowPending: true
    })
    const active = await this.requireAuthorizedAccount(origin, request.address)
    return toRpcQuantity(
      await this.options.rpc.getTransactionCount(active.address, request.blockTag)
    )
  }

  private async estimateGas(
    params: readonly unknown[] | undefined,
    origin: string
  ): Promise<string> {
    const request = parseEip1193EstimateGas(params, this.chainId)
    const active = await this.requireAuthorizedAccount(origin, request.from)
    return toRpcQuantity(
      await this.options.rpc.estimateGas({
        from: active.address,
        to: request.to,
        valueRaw: request.valueRaw,
        data: request.data
      })
    )
  }

  private async sendTransaction(
    params: readonly unknown[] | undefined,
    origin: string,
    tabInfo: EvmDAppTabInfo
  ): Promise<string> {
    if (!this.options.transferController) {
      throw new Eip1193ProviderError(4200, 'EVM transactions are unavailable in this wallet build.')
    }
    const transferController = this.options.transferController
    const trustedErc20 = this.options.network.usdcContract
    const parsed = parseEip1193Transfer(params, {
      chainId: this.chainId,
      nativeAssetId: `${this.chainId}/slip44:${this.options.network.nativeCurrency.slip44Reference}`,
      ...(trustedErc20 === undefined
        ? {}
        : {
            trustedErc20Contract: trustedErc20,
            trustedErc20AssetId: `${this.chainId}/erc20:${trustedErc20.toLowerCase()}`
          })
    })
    const active = await this.requireAuthorizedAccount(origin, parsed.from)
    this.requireCapability(active, 'transaction')
    if (
      'calldata' in parsed.intent &&
      decodeErc20CalldataRequest(parsed.intent.calldata)?.kind === 'approve'
    ) {
      this.requireCapability(active, 'approval')
    }
    const isContractCall = parsed.kind === 'contract-call'
    const privateTransferInput =
      active.executionMode === 'private' && !isContractCall && 'assetId' in parsed.intent
        ? {
            origin,
            chainId: this.chainId,
            account: Object.freeze({
              keyDomainId: active.reference.walletId,
              accountId: active.reference.accountId,
              address: active.address
            }),
            intent: parsed.intent,
            ...(parsed.tokenContract === undefined ? {} : { tokenContract: parsed.tokenContract }),
            tabInfo,
            signal: this.lifetime.signal,
            ensureIdentity: async () => {
              await tabInfo.sourceDocument?.check()
              await this.requireUnchangedExecutionIdentity(origin, active)
            }
          }
        : null
    if (privateTransferInput && this.options.privateTransfer) {
      const recovered = await this.options.privateTransfer.resumePending(privateTransferInput)
      if (recovered) {
        await this.requireUnchangedExecutionIdentity(origin, active)
        return recovered
      }
    }
    const prepareDirect = (stationPaysGas: boolean) =>
      isContractCall
        ? transferController.prepareContractCall(
            parsed.intent,
            undefined,
            undefined,
            undefined,
            active.executionMode,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            stationPaysGas
          )
        : transferController.prepare(
            parsed.intent,
            undefined,
            undefined,
            active.executionMode,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            stationPaysGas
          )
    let stationPrepared = false
    let nativeBalanceRaw: string | null = null
    // A missing or failing balance read is "unknown", never a hard failure here.
    const readNativeBalance = async (address: string): Promise<string | null> => {
      try {
        return await this.options.rpc.getNativeBalance(address)
      } catch {
        return null
      }
    }
    let feeQuote: { l1FeeWei: string | null; standardFeeAmountRaw: string | null } = {
      l1FeeWei: null,
      standardFeeAmountRaw: null
    }
    let stationAvailability: Promise<boolean> | null = null
    const stationAvailable = () => {
      if (!this.options.gasStation) return Promise.resolve(false)
      stationAvailability ??= this.options.gasStation
        .available(active.context.keyDomainSource)
        .catch(() => false)
      return stationAvailability
    }
    const stationCoversNetworkFee = (funding: EvmNativeShortage): Promise<boolean> => {
      if (!this.options.gasStation) return Promise.resolve(false)
      return this.options.gasStation
        .coversNetworkFee({
          feeRaw: funding.maximumGasCostRaw,
          standardFeeRaw: funding.maximumGasCostRaw
        })
        .catch(() => false)
    }
    /**
     * Prepare with the Gas Station fallback. Only a fee shortfall retries Station-paid; the
     * Station never covers principal, and a failed retry reports the first (reviewed) error.
     */
    const prepareWithStationFallback = async <T>(
      prepare: (stationPaysGas: boolean) => Promise<T>
    ): Promise<{ result: T; stationPaysGas: boolean }> => {
      try {
        return { result: await prepare(false), stationPaysGas: false }
      } catch (error) {
        const funding = error instanceof EvmTransactionError ? error.insufficientFunds : undefined
        if (
          !funding ||
          isEvmPrincipalShortage(funding) ||
          !(await stationAvailable()) ||
          (active.executionMode === 'private' && !(await stationCoversNetworkFee(funding)))
        ) {
          throw error
        }
        try {
          return { result: await prepare(true), stationPaysGas: true }
        } catch {
          throw error
        }
      }
    }
    let prepared: Awaited<ReturnType<typeof prepareDirect>>
    while (true) {
      try {
        const outcome = await prepareWithStationFallback(station => prepareDirect(station))
        prepared = outcome.result
        stationPrepared = outcome.stationPaysGas
        nativeBalanceRaw = await readNativeBalance(active.address)
        break
      } catch (error) {
        const funding = error instanceof EvmTransactionError ? error.insufficientFunds : undefined
        if (
          active.executionMode !== 'private' ||
          this.options.network.networkMode !== 'mainnet' ||
          !funding
        ) {
          if (isSendQueueUnavailable(error))
            void this.options.onSendQueueBlocked?.().catch(() => {})
          throw mapEvmTransactionPreparationError(error)
        }
        const decision = await this.options.approval.requestExternalApproval(
          origin,
          'evmGasFunding',
          {
            chainId: this.options.network.numericChainId,
            chainName: this.options.network.displayName,
            iconChain: this.options.network.iconChain,
            privateAddress: active.address,
            nativeCurrency: this.options.network.nativeCurrency,
            ...funding,
            ...dappApprovalMetadata(tabInfo)
          }
        )
        if (!decision.approved) {
          throw new Eip1193ProviderError(
            4001,
            'User rejected funding the Confidential Gas balance.'
          )
        }
        await this.requireUnchangedExecutionIdentity(origin, active)
      }
    }
    const persistOperation = async (transactionId: EvmDAppOperationRecord['transactionId']) => {
      await this.options.operationStore.put(
        Object.freeze({
          schemaVersion: 1 as const,
          transactionId,
          keyDomainId: active.reference.walletId,
          accountId: active.reference.accountId,
          origin
        })
      )
    }
    try {
      await persistOperation(prepared.graph.root.id)
    } catch {
      await transferController.reject(prepared.graph.root.id).catch(() => {})
      throw new Error('The dApp transaction could not be persisted for approval')
    }
    let submitted = false
    let reportSigningFailure: ((error: unknown) => Promise<void>) | undefined
    let finishInlinePrompt: (() => void) | undefined
    let approvalActive = true
    let sendPrivately = false
    let transferPrivacyRevision = 0
    const privateState: { prepared: EvmDAppPrivateTransferPreparation | null } = { prepared: null }
    let privacyError: string | undefined
    let directPrepared = true
    let selectedFee: EvmFeeSelection = { kind: 'tier', tier: 'standard' }
    let selectedCalldata = 'calldata' in parsed.intent ? parsed.intent.calldata : null
    const siteAmountRaw = (() => {
      if (!('calldata' in parsed.intent)) return undefined
      const decoded = decodeErc20CalldataRequest(parsed.intent.calldata)
      return decoded?.kind === 'approve' ? decoded.amountRaw : undefined
    })()
    try {
      await this.requireUnchangedExecutionIdentity(origin, active)
      const displayTokenMetadata = await readEvmDappDisplayTokenMetadata(
        this.options.rpc,
        this.options.network,
        prepared.review.summary
      )
      const approvalData = (review: typeof prepared.review, feeSelection: EvmFeeSelection) => ({
        chainName: this.options.network.displayName,
        iconChain: this.options.network.iconChain,
        displayTokenMetadata,
        executionMode: active.executionMode,
        ...(privateTransferInput
          ? {
              privacyTransferAvailable: this.options.privateTransfer !== undefined,
              sendPrivately,
              transferPrivacyRevision,
              privateTransfer: privateState.prepared?.approvalData ?? null,
              ...(privacyError ? { privacyError } : {})
            }
          : {}),
        privacyRoute:
          active.executionMode === 'private' && isContractCall ? 'direct-contract' : 'onchain',
        nativeCurrency: this.options.network.nativeCurrency,
        token:
          'assetId' in parsed.intent &&
          parsed.intent.assetId.includes('/erc20:') &&
          trustedErc20 !== undefined
            ? { symbol: 'USDC', decimals: 6 }
            : null,
        review,
        intent:
          'calldata' in parsed.intent && selectedCalldata !== null
            ? { ...parsed.intent, calldata: selectedCalldata }
            : parsed.intent,
        ...(siteAmountRaw === undefined ? {} : { siteAmountRaw }),
        feeSelection,
        ...(feeSelection.kind === 'tier' ? { feeTier: feeSelection.tier } : {}),
        feeEditingAvailable: !sendPrivately,
        stationPaysGas: stationPrepared,
        nativeBalanceRaw,
        feeQuote,
        ...dappApprovalMetadata(tabInfo)
      })
      const contractIntent = (calldata: string) => {
        if (!('calldata' in parsed.intent)) {
          throw new Error('This transaction cannot change its spending cap.')
        }
        return {
          chainId: parsed.intent.chainId,
          contractAddress: parsed.intent.contractAddress,
          valueRaw: parsed.intent.valueRaw,
          calldata
        }
      }
      const requireSelectedCalldata = () => {
        if (selectedCalldata === null) {
          throw new Error('This transaction cannot change its spending cap.')
        }
        return selectedCalldata
      }
      /** Refreshes the Station quote inputs for the approval data; failures keep the previous value. */
      const refreshFeeQuote = async (feeSelection: EvmFeeSelection) => {
        try {
          const estimate = isContractCall
            ? await transferController.estimateContractCallFee(
                contractIntent(requireSelectedCalldata()),
                feeSelection,
                active.executionMode,
                undefined,
                stationPrepared
              )
            : await transferController.estimateTransferFee(
                parsed.intent,
                feeSelection,
                active.executionMode,
                undefined,
                stationPrepared
              )
          feeQuote = {
            l1FeeWei: estimate.l1FeeWei ?? null,
            standardFeeAmountRaw:
              feeSelection.kind === 'tier' && feeSelection.tier === 'standard'
                ? estimate.maximumFeeWei
                : feeQuote.standardFeeAmountRaw
          }
        } catch {
          // The quote only scales the Station freeze; keep the previous value when unavailable.
        }
      }
      const adoptReplacement = async (
        replacement: Awaited<ReturnType<typeof transferController.prepareContractCall>>,
        feeSelection: EvmFeeSelection,
        calldata: string | null,
        stationPaysGas: boolean
      ) => {
        let adopted = false
        try {
          if (!approvalActive) throw new Error('Approval request is no longer active')
          await this.requireUnchangedExecutionIdentity(origin, active)
          if (!approvalActive) throw new Error('Approval request is no longer active')
          try {
            await persistOperation(replacement.graph.root.id)
          } catch {
            throw new Error('The dApp transaction could not be persisted for approval')
          }
          if (!approvalActive) throw new Error('Approval request is no longer active')
          await transferController.reject(prepared.graph.root.id).catch(() => {})
          await this.options.operationStore.delete(prepared.graph.root.id).catch(() => {})
          if (!approvalActive) throw new Error('Approval request is no longer active')
          prepared = replacement
          directPrepared = true
          selectedFee = feeSelection
          stationPrepared = stationPaysGas
          if (calldata !== null) selectedCalldata = calldata
          if (privateTransferInput) transferPrivacyRevision += 1
          nativeBalanceRaw = await readNativeBalance(active.address)
          await refreshFeeQuote(feeSelection)
          adopted = true
          return approvalData(replacement.review, feeSelection)
        } finally {
          if (!adopted) {
            await transferController.reject(replacement.graph.root.id).catch(() => {})
            await this.options.operationStore.delete(replacement.graph.root.id).catch(() => {})
          }
        }
      }
      const reprepareForFeeSelection = async (feeSelection: EvmFeeSelection) => {
        if (sendPrivately) throw new Error('Switch to direct transfer before changing its fee.')
        const replacedTransactionId = prepared.graph.root.id
        await this.requireUnchangedExecutionIdentity(origin, active)
        const outcome = await prepareWithStationFallback(stationPaysGas =>
          isContractCall
            ? transferController.prepareContractCall(
                contractIntent(requireSelectedCalldata()),
                feeSelection,
                undefined,
                undefined,
                active.executionMode,
                undefined,
                undefined,
                replacedTransactionId,
                undefined,
                undefined,
                undefined,
                stationPaysGas
              )
            : transferController.prepare(
                parsed.intent,
                undefined,
                feeSelection,
                active.executionMode,
                undefined,
                undefined,
                undefined,
                replacedTransactionId,
                undefined,
                undefined,
                undefined,
                stationPaysGas
              )
        )
        return adoptReplacement(
          outcome.result,
          feeSelection,
          isContractCall ? requireSelectedCalldata() : null,
          outcome.stationPaysGas
        )
      }
      const changeApprovalAmount = async (amountRaw: string) => {
        if (!isContractCall || sendPrivately) {
          throw new Error('This transaction cannot change its spending cap.')
        }
        const calldata = requireSelectedCalldata()
        const current = decodeErc20CalldataRequest(calldata)
        if (!current || current.kind !== 'approve') {
          throw new Error('This transaction cannot change its spending cap.')
        }
        const nextCalldata = replaceErc20ApproveAmount(calldata, amountRaw)
        const replacedTransactionId = prepared.graph.root.id
        await this.requireUnchangedExecutionIdentity(origin, active)
        const outcome = await prepareWithStationFallback(stationPaysGas =>
          transferController.prepareContractCall(
            contractIntent(nextCalldata),
            selectedFee,
            undefined,
            undefined,
            active.executionMode,
            undefined,
            undefined,
            replacedTransactionId,
            undefined,
            undefined,
            undefined,
            stationPaysGas
          )
        )
        const replacement = outcome.result
        const summary = replacement.review.summary
        const preparedApprove =
          summary.schema === 'evm.transaction.v1'
            ? decodeErc20CalldataRequest(summary.fields.calldata.value)
            : null
        if (
          !preparedApprove ||
          preparedApprove.kind !== 'approve' ||
          preparedApprove.spender.toLowerCase() !== current.spender.toLowerCase() ||
          preparedApprove.amountRaw !== amountRaw
        ) {
          await transferController.reject(replacement.graph.root.id).catch(() => {})
          await this.options.operationStore.delete(replacement.graph.root.id).catch(() => {})
          throw new Error('The prepared spending cap does not match the requested amount.')
        }
        return adoptReplacement(replacement, selectedFee, nextCalldata, outcome.stationPaysGas)
      }
      const estimateFeeTierPreviews = async () => {
        if (!approvalActive || sendPrivately) throw new Error('Fee preview is unavailable')
        await this.requireUnchangedExecutionIdentity(origin, active)
        const tiers = ['low', 'standard', 'fast'] as const
        const results = await Promise.allSettled(
          tiers.map(tier =>
            isContractCall
              ? transferController.estimateContractCallFee(
                  contractIntent(requireSelectedCalldata()),
                  { kind: 'tier', tier },
                  active.executionMode,
                  undefined,
                  stationPrepared
                )
              : transferController.estimateTransferFee(
                  parsed.intent,
                  { kind: 'tier', tier },
                  active.executionMode,
                  undefined,
                  stationPrepared
                )
          )
        )
        await this.requireUnchangedExecutionIdentity(origin, active)
        if (!approvalActive || sendPrivately) throw new Error('Fee preview is unavailable')
        return Object.fromEntries(
          results.flatMap((result, index) =>
            result.status === 'fulfilled' ? [[tiers[index], result.value.maximumFeeWei]] : []
          )
        )
      }
      const changeTransferPrivacy = async (enabled: boolean) => {
        if (!approvalActive || !privateTransferInput || !this.options.privateTransfer) {
          throw new Error('Private transfer selection is unavailable.')
        }
        await this.requireUnchangedExecutionIdentity(origin, active)
        transferPrivacyRevision += 1
        sendPrivately = enabled
        privacyError = undefined
        const previous = privateState.prepared
        privateState.prepared = null
        if (previous) await previous.cancel()
        if (!enabled) {
          try {
            return await reprepareForFeeSelection(selectedFee)
          } catch (error) {
            privacyError = 'Unable to prepare the direct transfer. Try again.'
            throw error
          }
        }
        if (directPrepared) {
          await transferController.reject(prepared.graph.root.id)
          directPrepared = false
          await this.options.operationStore.delete(prepared.graph.root.id)
        }
        let candidate: EvmDAppPrivateTransferPreparation | null = null
        try {
          if (
            parsed.kind === 'native-transfer' &&
            (await this.options.rpc.getCode(privateTransferInput.intent.recipient)) !== '0x'
          ) {
            throw new Eip1193ProviderError(
              4200,
              'This recipient is a contract. Use a direct transfer.'
            )
          }
          candidate = await this.options.privateTransfer.prepareExactOutput(privateTransferInput)
          await this.requireUnchangedExecutionIdentity(origin, active)
          if (!approvalActive) throw new Error('Approval request is no longer active')
          privateState.prepared = candidate
          candidate = null
        } catch (error) {
          if (!approvalActive) throw error
          privacyError = describePrivateTransferPreparationError(error)
        } finally {
          if (candidate) await candidate.cancel().catch(() => {})
        }
        return approvalData(prepared.review, selectedFee)
      }
      let decision: Awaited<ReturnType<typeof this.options.approval.requestExternalApproval>>
      await refreshFeeQuote(selectedFee)
      try {
        decision = await this.options.approval.requestExternalApproval(
          origin,
          'evmTransaction',
          approvalData(prepared.review, { kind: 'tier', tier: 'standard' }),
          {
            onNetworkFeeTierChange: tier => reprepareForFeeSelection({ kind: 'tier', tier }),
            onEvmFeeSelectionChange: reprepareForFeeSelection,
            onEvmApprovalAmountChange: changeApprovalAmount,
            onEvmFeeTierPreviews: estimateFeeTierPreviews,
            ...(privateTransferInput && this.options.privateTransfer
              ? { onEvmTransferPrivacyChange: changeTransferPrivacy }
              : {})
          }
        )
      } finally {
        approvalActive = false
      }
      if (!decision.approved) {
        throw new Eip1193ProviderError(4001, 'User rejected the transaction request.')
      }
      reportSigningFailure = decision.reportSigningFailure
      finishInlinePrompt = decision.finishInlinePrompt
      if (privateTransferInput && decision.transferPrivacyRevision !== transferPrivacyRevision) {
        throw new Eip1193ProviderError(-32000, 'The transfer review changed. Review it again.')
      }
      if (sendPrivately) {
        // Only the route reviewed in this approval may execute. Quote errors never
        // fall through to the original direct transfer.
        const confidential = privateState.prepared
        if (!confidential || privacyError) {
          throw new Eip1193ProviderError(
            -32000,
            'Review a valid Confidential quote before sending.'
          )
        }
        await this.requireUnchangedExecutionIdentity(origin, active)
        await tabInfo.sourceDocument?.check()
        privateState.prepared = null
        const destinationHash = await confidential.execute(decision.signingHost ?? {})
        await this.requireUnchangedExecutionIdentity(origin, active)
        return destinationHash
      }
      if (!directPrepared || privacyError) {
        throw new Eip1193ProviderError(-32000, 'Review the direct transfer again before sending.')
      }
      reportSigningFailure = undefined
      if (stationPrepared) {
        // Station-paid preparations skipped the builder's balance check; re-verify before signing.
        const summary = prepared.review.summary
        if (summary.schema !== 'evm.transaction.v1') {
          throw new Eip1193ProviderError(-32000, 'Unable to verify the reviewed EVM transfer.')
        }
        const fields = summary.fields
        const balanceRaw = await readNativeBalance(fields.from)
        // A missing L1 quote is only "zero" on chains without an L1 component; on OP
        // Stack it means estimation failed and the real requirement is unknown.
        const l1FeeWei =
          feeQuote.l1FeeWei ?? (isOpStackEvmChain(prepared.review.chainId) ? null : '0')
        if (balanceRaw === null || l1FeeWei === null) {
          throw new Eip1193ProviderError(
            -32000,
            'The network fee could not be verified. Review the transaction again.'
          )
        }
        const requiredNative =
          BigInt(fields.valueWei) + BigInt(fields.maximumFeeWei) + BigInt(l1FeeWei)
        if (BigInt(balanceRaw) < requiredNative) {
          throw new Eip1193ProviderError(
            -32000,
            'Insufficient funds for the transaction and network fee.'
          )
        }
      }
      const submission = await getTrustedChainAdapter({
        family: 'evm',
        capability: 'dappTransaction',
        scope: transferController
      }).transaction.approve(
        prepared.graph.root.id,
        prepared.review.payloadFingerprint.digestHex,
        async context => {
          await tabInfo.sourceDocument?.check()
          const current = await this.requireUnchangedExecutionIdentity(origin, active)
          if (
            current.context.generationId !== context.generationId ||
            current.context.chainAccount.id !== context.chainAccount.id
          ) {
            throw new Eip1193ProviderError(
              4100,
              'The active EVM account changed. Review the transaction request again.'
            )
          }
        },
        {
          origin,
          displayTokenMetadata,
          signal: this.lifetime.signal,
          ...decision.signingHost
        }
      )
      submitted = true
      await this.options.operationStore.delete(prepared.graph.root.id).catch(() => {})
      await this.requireUnchangedExecutionIdentity(origin, active)
      const transactionHash = submission.graph.segments.find(segment => segment.role === 'origin')
        ?.evidence?.transactionHash
      if (!transactionHash || !/^0x[0-9a-fA-F]{64}$/.test(transactionHash)) {
        throw new Error('Approved EVM transfer is missing its signed transaction hash')
      }
      await this.options.onTransactionSubmitted?.().catch(() => {})
      return transactionHash.toLowerCase()
    } catch (error) {
      await reportSigningFailure?.(error)
      if (!isSendQueueUnavailable(error)) throw error
      void this.options.onSendQueueBlocked?.().catch(() => {})
      throw mapEvmTransactionPreparationError(error)
    } finally {
      if (privateState.prepared) await privateState.prepared.cancel().catch(() => {})
      if (!submitted) {
        await this.options.transferController.reject(prepared.graph.root.id).catch(() => {})
        await this.options.operationStore.delete(prepared.graph.root.id).catch(() => {})
      }
      finishInlinePrompt?.()
    }
  }

  private async signMessage(
    origin: string,
    request:
      | ReturnType<typeof parsePersonalSignRequest>
      | ReturnType<typeof parseTypedDataV4Request>,
    tabInfo: EvmDAppTabInfo
  ): Promise<string> {
    const active = await this.requireAuthorizedAccount(origin, request.address)
    this.requireCapability(active, 'message' in request ? 'personalSign' : 'typedData')
    const context: TrustedSigningScope<'evm'> = {
      execution: this.options.messageExecution,
      scope: {
        chainId: this.chainId,
        mode: active.executionMode,
        address: active.address,
        origin,
        signal: this.lifetime.signal
      },
      validate: async () => {
        await this.requireUnchangedExecutionIdentity(origin, active)
        await tabInfo.sourceDocument?.check()
      },
      approve: async ({ summary, payloadFingerprint, expiresAt }, payload, validate) => {
        const typedDataJson =
          'typedDataJson' in payload
            ? evmTypedDataJsonForDigest(summary, payload.typedDataJson)
            : null
        const displayTokenMetadata = await readEvmDappDisplayTokenMetadata(
          this.options.rpc,
          this.options.network,
          summary
        )
        await validate()
        const decision = await this.options.approval.requestExternalApproval(origin, 'evmMessage', {
          chainName: this.options.network.displayName,
          iconChain: this.options.network.iconChain,
          executionMode: active.executionMode,
          review: {
            summary,
            payloadFingerprint: { algorithm: 'sha256', digestHex: payloadFingerprint },
            expiresAt
          },
          displayTokenMetadata,
          ...(typedDataJson ? { typedDataJson } : {}),
          ...dappApprovalMetadata(tabInfo)
        })
        return { decision, displayTokenMetadata }
      }
    }
    const signing = getTrustedChainAdapter({
      family: 'evm',
      capability: 'signing',
      scope: context
    }).signing
    return 'message' in request ? signing.signMessage(request) : signing.signTypedData(request)
  }
}
