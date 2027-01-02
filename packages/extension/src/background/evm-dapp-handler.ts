import { createEvmWalletRuntimeError, supportsEvmPrivateExecution } from '@/core/chains/evm'
import { classifyError, isUnmappedError } from '../lib/errors'
import { ConfidentialFundingApiError } from '@/services/confidential/confidential-funding-api'
import type { EvmNetworkConfig } from '@/config/networks'
import type { SigningSummary } from '@/core/keyring/domain'
import { bundledTrustedErc20Metadata } from '@/core/chains/evm/trusted-erc20-metadata'
import type { DisplayedErc20Metadata } from '@/core/chains/evm/displayed-erc20-metadata'
import { evmDisplayTokenContracts } from '@/infrastructure/chains/evm/evm-display-token-contracts'
import { readErc20DisplayMetadataBatch } from '@/infrastructure/chains/evm/evm-erc20-metadata-reader'
import {
  EvmRpcError,
  EvmTransactionError,
  type ActiveEvmPortfolioContext,
  type EvmBalanceRpc,
  type EvmDAppReadRpc
} from '@/infrastructure/chains/evm'
import { parseEvmAccountBinding } from '@/infrastructure/chains/evm/evm-account'
import type { EvmMultichainSigningClient } from '@/infrastructure/keyring/multichain/evm-signing-client'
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
  type ParsedEip1193Transfer,
  type EvmDAppRuntimeMethod
} from '@/core/dapp/eip1193'
import { parseChainId } from '@/core/chains/registry'
import {
  connectionHasEvmAuthorization,
  type AccountRef,
  type DAppManager
} from '@/core/dapp/dapp-manager'
import type { SigningResult } from '@/core/keyring/ports'
import type { DAppExecutionMode } from '@/core/dapp/dapp-execution-mode'
import type { BackgroundEvmTransferController } from './evm-transfer-controller'
import type { EvmDAppOperationRecord } from './evm-dapp-operation-store'
import type { DAppChainAccountDescriptor } from './dapp-chain-account-catalog'
import { dappApprovalMetadata, type DAppTabInfo } from './dapp-document'
import type {
  EvmDAppPrivateTransferPort,
  EvmDAppPrivateTransferPreparation
} from './evm-dapp-private-transfer'
import type { ZecPaymentSource } from './zec-payment-sources'
import {
  reviewZcashPayment,
  type EvmDAppZcashPayment,
  type EvmDAppZcashPaymentInput,
  type EvmDAppZcashPaymentPort
} from './evm-dapp-zcash-payment'
import type { EvmFeeSelection } from '@/infrastructure/chains/evm'
import { decodeErc20CalldataRequest } from '@/infrastructure/chains/evm/evm-contract-call-classification'
import { replaceErc20ApproveAmount } from '@/infrastructure/chains/evm/erc20-approve-amount'
import { evmTypedDataJsonForDigest } from '@/infrastructure/chains/evm/evm-typed-data-copy'
import {
  activeDAppSessionAccountMatches,
  selectDAppSessionAccounts,
  type DAppSessionAccountProposal,
  type DAppSessionAccountSelection
} from './dapp-session-accounts'
import { toHex, type Hex } from 'viem'
import { requestLedgerSignature } from './ledger-signing-coordinator'
import {
  digestLedgerPayload,
  ledgerEvmPersonalSummary,
  ledgerEvmTypedDataSummary
} from './ledger-evm-dapp-review'
import type { LedgerEvmSigningRequest } from '@/lib/ledger/evm'
import {
  evmPersonalSignatureRecovers,
  evmTypedDataSignatureRecovers
} from '@/lib/ledger/evm-signature'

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
      readonly onZecSourceChange?: (source: ZecPaymentSource) => Promise<unknown>
      readonly onSubmit?: (payload: unknown) => Promise<unknown>
    }
  ) => Promise<{
    readonly approved: boolean
    readonly requestId: string
    readonly selectedIds?: readonly string[]
    readonly transferPrivacyRevision?: number
  }>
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
  readonly hasUnlockSession: () => Promise<boolean>
  readonly runActiveOperation: <T>(operation: () => Promise<T>) => Promise<T>
  readonly transferController: BackgroundEvmTransferController | null
  readonly privateTransfer?: EvmDAppPrivateTransferPort
  readonly zcashPayment?: EvmDAppZcashPaymentPort
  readonly onTransactionSubmitted?: () => Promise<void>
  readonly onSendQueueBlocked?: (reason: EvmDAppSendQueueBlock) => Promise<void>
  readonly operationStore: Readonly<{
    put: (record: EvmDAppOperationRecord) => Promise<void>
    delete: (transactionId: string) => Promise<void>
  }>
  readonly signer: EvmMultichainSigningClient
  readonly rpc: Pick<EvmBalanceRpc, 'getNativeBalance'> & EvmDAppReadRpc
  readonly resolveExecutionIdentity?: (
    account: Readonly<{
      context: ActiveEvmPortfolioContext
      reference: AccountRef
      mainAddress: string
      mainAddressIndex: number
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
}

export type EvmDAppSendQueueBlock = 'nonce-recovery-required' | 'nonce-queue-unavailable'

function sendQueueBlock(error: unknown): EvmDAppSendQueueBlock | null {
  return error instanceof EvmTransactionError &&
    (error.code === 'nonce-recovery-required' || error.code === 'nonce-queue-unavailable')
    ? error.code
    : null
}

export function mapEvmTransactionPreparationError(error: unknown): unknown {
  const reason = sendQueueBlock(error)
  if (reason) {
    return new Eip1193ProviderError(
      -32000,
      reason === 'nonce-recovery-required'
        ? 'Open Activity in Noir Wallet to review the pending transaction before retrying. No transaction was sent.'
        : createEvmWalletRuntimeError(reason).message
    )
  }
  return error instanceof EvmTransactionError && error.code === 'insufficient-funds'
    ? new Eip1193ProviderError(-32000, 'Insufficient funds for the transaction and network fee.')
    : error
}

async function requireOpenPage(tabInfo: EvmDAppTabInfo): Promise<void> {
  await tabInfo.sourceDocument?.check()
  if (tabInfo.isPageOpen && !(await tabInfo.isPageOpen())) {
    throw new Error('The page that asked for this payment is closed. Pay again from the site.')
  }
}

/** Without a ZEC quote, the site gets the reason its own transfer failed. */
function ignoreQuoteFailure(error: unknown): null {
  if (error instanceof Eip1193ProviderError) throw error
  return null
}

const LEDGER_BLIND_SIGNING_MESSAGE =
  'The Ethereum app did not sign this message. If the device asks for blind signing, enable Blind signing in the Ethereum app settings and try again.'

export function mapLedgerMessageSigningError(error: unknown): unknown {
  if (error instanceof Eip1193ProviderError) return error
  // CoW repeats eth_sign when the provider returns -32603, including after the request is already eth_sign.
  return explicitLedgerSignatureRejection(error)
    ? new Eip1193ProviderError(4001, 'User rejected the signature request.')
    : new Eip1193ProviderError(-32000, LEDGER_BLIND_SIGNING_MESSAGE)
}

function explicitLedgerSignatureRejection(error: unknown): boolean {
  let rejected = false
  let blindSigningStatus = false
  visitLedgerFailure(error, (record, message) => {
    const codes = `${record.errorCode ?? ''} ${message}`
    if (/\b6985\b/i.test(codes)) blindSigningStatus = true
    if (/\b(?:6982|5501)\b/i.test(codes)) rejected = true
    if (
      record._tag === 'ActionRefusedError' ||
      record._tag === 'ConditionOfUseNotSatisfiedError' ||
      record.name === 'AbortError'
    ) {
      rejected = true
    }
    if (isLedgerCancelText(message)) rejected = true
  })
  return rejected && !blindSigningStatus
}

function isLedgerCancelText(message: string): boolean {
  return (
    message.includes('User rejected the signature request.') ||
    message.includes('Ledger request was cancelled') ||
    message.includes('Ledger signing tab was closed') ||
    message.includes('Ledger operation was cancelled') ||
    message.includes('Canceled by user') ||
    message.includes('Action refused on device') ||
    message.includes('Request was rejected on the Ledger device.') ||
    message.includes('The action was cancelled on your Ledger.')
  )
}

function visitLedgerFailure(
  error: unknown,
  visit: (record: Record<string, unknown>, message: string) => void
): void {
  const seen = new Set<object>()
  const step = (value: unknown): void => {
    if (typeof value === 'string') {
      visit({}, value)
      return
    }
    if (!value || typeof value !== 'object' || seen.has(value)) return
    seen.add(value)
    const record = value as Record<string, unknown>
    visit(record, typeof record.message === 'string' ? record.message : '')
    step(record.cause)
    step(record.originalError)
    step(record.err)
  }
  step(error)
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
  readonly addressIndex: number
  readonly executionMode: DAppExecutionMode
  readonly networkEnabled: boolean
}

function accountRefsEqual(left: AccountRef, right: AccountRef): boolean {
  return left.walletId === right.walletId && left.accountId === right.accountId
}

function activeAccountsEqual(left: ActiveEvmDAppAccount, right: ActiveEvmDAppAccount): boolean {
  return (
    accountRefsEqual(left.reference, right.reference) &&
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
  private active = true

  constructor(private readonly options: BackgroundEvmDAppHandlerOptions) {
    this.chainId = parseChainId(options.network.chainId).id
    this.eip1193ChainId = toEip1193ChainId(options.network.numericChainId)
  }

  deactivate(): void {
    this.active = false
  }

  private assertActiveRuntime(): void {
    if (!this.active) {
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
        return this.signPersonalMessage(params, origin, tabInfo)
      case 'eth_signTypedData_v4':
        return this.signTypedData(params, origin, tabInfo)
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

  private async loadActiveAccount(allowDisabled = false): Promise<ActiveEvmDAppAccount> {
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
    const executionIdentity = this.options.resolveExecutionIdentity
      ? await this.options.resolveExecutionIdentity(
          Object.freeze({
            context,
            reference,
            mainAddress,
            mainAddressIndex: binding.addressIndex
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
    return Object.freeze({
      context,
      reference,
      address,
      addressIndex: binding.addressIndex,
      executionMode: executionIdentity.mode,
      networkEnabled: enabledContext !== null
    })
  }

  private assertSoftwareSigningAccount(active: ActiveEvmDAppAccount): void {
    if (!supportsEvmPrivateExecution(active.context.keyDomainSource)) {
      throw new Eip1193ProviderError(
        4200,
        'Keystone EVM signing is available only from the Noir Wallet transaction screen.'
      )
    }
  }

  private async requireUnlockedActiveAccount(allowDisabled = false): Promise<ActiveEvmDAppAccount> {
    if (!(await this.options.hasUnlockSession())) {
      throw new Eip1193ProviderError(4100, 'Unlock Noir Wallet before connecting this site.')
    }
    return this.loadActiveAccount(allowDisabled)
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
  ): Promise<ActiveEvmDAppAccount> {
    const active = await this.requireUnlockedActiveAccount()
    const authorization = await this.options.manager.getChainAuthorization(
      origin,
      this.chainId,
      active.executionMode
    )
    if (
      !authorization ||
      !authorization.accounts.some(account => accountRefsEqual(account, active.reference))
    ) {
      throw new Eip1193ProviderError(
        4100,
        'This site is not authorized for the active EVM account.'
      )
    }
    if (requestedAddress && requestedAddress.toLowerCase() !== active.address) {
      throw new Eip1193ProviderError(4100, 'The requested EVM account is not authorized.')
    }
    return active
  }

  private async requireUnchangedExecutionIdentity(
    origin: string,
    expected: ActiveEvmDAppAccount
  ): Promise<ActiveEvmDAppAccount> {
    this.assertActiveRuntime()
    const current = await this.requireAuthorizedAccount(origin, expected.address)
    if (!activeAccountsEqual(current, expected)) {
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

  /** The site's transfer as a ZEC payment, or null when only the EVM account can make it. */
  private zcashPaymentInput(
    origin: string,
    active: ActiveEvmDAppAccount,
    parsed: ParsedEip1193Transfer
  ): EvmDAppZcashPaymentInput | null {
    if (
      !this.options.zcashPayment ||
      this.options.network.networkMode !== 'mainnet' ||
      active.context.keyDomainSource.kind !== 'software' ||
      (parsed.kind !== 'native-transfer' && parsed.kind !== 'erc20-transfer') ||
      !('recipient' in parsed.intent)
    ) {
      return null
    }
    return Object.freeze({
      purpose: 'payment' as const,
      origin,
      scope: Object.freeze({
        network: this.options.network.networkMode,
        keyDomainId: active.reference.walletId,
        accountId: active.reference.accountId
      }),
      chainId: this.chainId,
      tokenContract: parsed.tokenContract ?? null,
      recipient: parsed.intent.recipient,
      amountRaw: parsed.intent.amountRaw
    })
  }

  private async lacksToken(input: EvmDAppZcashPaymentInput, owner: string): Promise<boolean> {
    if (input.tokenContract === null) return false
    const balance = await this.options.rpc.call(
      {
        to: input.tokenContract,
        valueRaw: '0',
        data: `0x70a08231${owner.slice(2).toLowerCase().padStart(64, '0')}`
      },
      'latest'
    )
    return /^0x[0-9a-fA-F]{64}$/.test(balance) && BigInt(balance) < BigInt(input.amountRaw)
  }

  /** The coins a contract call lacks, or null when it would fail even with them. */
  private async contractFunding(
    origin: string,
    active: ActiveEvmDAppAccount,
    parsed: ParsedEip1193Transfer
  ): Promise<{ input: EvmDAppZcashPaymentInput; requiredRaw: bigint } | null> {
    if (
      this.options.network.networkMode !== 'mainnet' ||
      active.context.keyDomainSource.kind !== 'software' ||
      !('calldata' in parsed.intent)
    ) {
      return null
    }
    const { rpc } = this.options
    const { contractAddress, valueRaw, calldata } = parsed.intent
    const value = BigInt(valueRaw)
    const [balanceRaw, gas, gasPrice] = await Promise.all([
      rpc.getNativeBalance(active.address),
      rpc.estimateGas(
        { from: active.address, to: contractAddress, valueRaw, data: calldata },
        undefined,
        { address: active.address, balanceRaw: (value + 10n ** 20n).toString() }
      ),
      rpc.requestDAppRead('eth_gasPrice', [])
    ])
    if (typeof gasPrice !== 'string' || !/^0x[0-9a-fA-F]{1,64}$/.test(gasPrice)) return null
    // Room for the price of gas to rise while the ZEC is on its way.
    const requiredRaw = value + BigInt(gas) * BigInt(gasPrice) * 4n
    const missing = requiredRaw - BigInt(balanceRaw)
    if (missing <= 0n) return null
    return {
      requiredRaw,
      input: this.zcashFundingInput(origin, active, missing.toString())
    }
  }

  private async fundContractCall(
    origin: string,
    tabInfo: EvmDAppTabInfo,
    active: ActiveEvmDAppAccount,
    parsed: ParsedEip1193Transfer
  ): Promise<boolean> {
    const port = this.options.zcashPayment
    const funding = port && (await this.contractFunding(origin, active, parsed).catch(() => null))
    if (!funding) return false
    const earlier = await port.resume(funding.input)
    if (earlier?.state === 'pending') {
      await this.answerZcashPayment(tabInfo, funding.input, earlier.settle())
    } else {
      const payment = await port.prepare(funding.input).catch(ignoreQuoteFailure)
      if (!payment) return false
      await this.payWithZcash(origin, tabInfo, active, funding.input, payment)
    }
    await this.waitForNativeBalance(active.address, funding.requiredRaw)
    await this.requireUnchangedExecutionIdentity(origin, active)
    return true
  }

  private zcashFundingInput(
    origin: string,
    active: ActiveEvmDAppAccount,
    amountRaw: string
  ): EvmDAppZcashPaymentInput {
    return Object.freeze({
      purpose: 'funding' as const,
      origin,
      scope: Object.freeze({
        network: this.options.network.networkMode as 'mainnet',
        keyDomainId: active.reference.walletId,
        accountId: active.reference.accountId
      }),
      chainId: this.chainId,
      tokenContract: null,
      recipient: active.address,
      amountRaw
    })
  }

  /** The ZEC payment to offer when a site's transfer is more than the account can make. */
  private async quoteZcashPayment(
    input: EvmDAppZcashPaymentInput,
    active: ActiveEvmDAppAccount,
    error: EvmTransactionError
  ): Promise<EvmDAppZcashPayment | null> {
    try {
      if (
        error.code !== 'insufficient-funds' &&
        !(error.code === 'simulation-failed' && (await this.lacksToken(input, active.address)))
      ) {
        return null
      }
      // A contract may refuse coins that do not come with the site's own call.
      if (
        input.tokenContract === null &&
        (await this.options.rpc.getCode(input.recipient)) !== '0x'
      ) {
        return null
      }
      return (await this.options.zcashPayment?.prepare(input)) ?? null
    } catch (cause) {
      return ignoreQuoteFailure(cause)
    }
  }

  private async payWithZcash(
    origin: string,
    tabInfo: EvmDAppTabInfo,
    active: ActiveEvmDAppAccount,
    input: EvmDAppZcashPaymentInput,
    payment: EvmDAppZcashPayment
  ): Promise<string> {
    const sent = await reviewZcashPayment({
      payment,
      data: { ...this.zcashPaymentNetwork(), ...dappApprovalMetadata(tabInfo) },
      show: (data, handlers) =>
        this.options.approval.requestExternalApproval(origin, 'evmZcashPayment', data, handlers),
      beforeSend: async () => {
        await this.requireUnchangedExecutionIdentity(origin, active)
        await requireOpenPage(tabInfo)
      }
    })
    if (!sent) throw new Eip1193ProviderError(4001, 'User rejected the ZEC payment.')
    return this.answerZcashPayment(tabInfo, input, payment.settle())
  }

  /** Answers the site, or keeps the answer for later when its page is gone. */
  private async answerZcashPayment(
    tabInfo: EvmDAppTabInfo,
    input: EvmDAppZcashPaymentInput,
    delivery: Promise<string>
  ): Promise<string> {
    const destinationHash = await delivery
    await requireOpenPage(tabInfo)
    await this.options.zcashPayment?.answered(input)
    return destinationHash
  }

  private async resumeZcashPayment(
    origin: string,
    tabInfo: EvmDAppTabInfo,
    input: EvmDAppZcashPaymentInput
  ): Promise<string | null> {
    const earlier = await this.options.zcashPayment?.resume(input)
    if (!earlier) return null
    if (earlier.state === 'pending') {
      return this.answerZcashPayment(tabInfo, input, earlier.settle())
    }
    // Paid while the site was closed. The user says whether this is the same purchase.
    let newPurchase = false
    const decision = await this.options.approval.requestExternalApproval(
      origin,
      'evmZcashPayment',
      {
        ...this.zcashPaymentNetwork(),
        ...earlier.approvalData,
        ...dappApprovalMetadata(tabInfo),
        paidHash: earlier.destinationHash
      },
      {
        onSubmit: async () => {
          await this.options.zcashPayment?.answered(input)
          newPurchase = true
          return null
        }
      }
    )
    if (newPurchase) return null
    if (!decision.approved) {
      throw new Eip1193ProviderError(4001, 'User rejected the ZEC payment.')
    }
    return this.answerZcashPayment(tabInfo, input, Promise.resolve(earlier.destinationHash))
  }

  private zcashPaymentNetwork() {
    return {
      chainName: this.options.network.displayName,
      iconChain: this.options.network.iconChain
    }
  }

  /** A delivery can reach the node that reports it before the node this wallet reads. */
  private async waitForNativeBalance(address: string, requiredRaw: bigint): Promise<void> {
    for (let attempt = 0; attempt < 60; attempt += 1) {
      const balance = await this.options.rpc.getNativeBalance(address).catch(() => '0')
      if (BigInt(balance) >= requiredRaw) return
      await new Promise(resolve => setTimeout(resolve, 1_000))
    }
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
    if (
      !supportsEvmPrivateExecution(active.context.keyDomainSource) &&
      !(
        active.context.keyDomainSource.kind === 'hardware' &&
        active.context.keyDomainSource.vendor === 'ledger'
      )
    ) {
      this.assertSoftwareSigningAccount(active)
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
              address: active.address,
              addressIndex: active.addressIndex
            }),
            intent: parsed.intent,
            ...(parsed.tokenContract === undefined ? {} : { tokenContract: parsed.tokenContract }),
            tabInfo,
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
    const zcashPaymentInput = this.zcashPaymentInput(origin, active, parsed)
    if (zcashPaymentInput) {
      const paid = await this.resumeZcashPayment(origin, tabInfo, zcashPaymentInput)
      if (paid) return paid
    }
    let fundedWithZcash = false
    const executionAccount =
      active.executionMode === 'private'
        ? Object.freeze({
            kind: 'pea' as const,
            address: active.address,
            addressIndex: active.addressIndex
          })
        : undefined
    const prepareTransaction = () =>
      isContractCall
        ? transferController.prepareContractCall(
            parsed.intent,
            undefined,
            undefined,
            executionAccount
          )
        : transferController.prepare(parsed.intent, undefined, undefined, 'main', executionAccount)
    let prepared: Awaited<ReturnType<typeof prepareTransaction>>
    while (true) {
      try {
        prepared = await prepareTransaction()
        break
      } catch (error) {
        const funding = error instanceof EvmTransactionError ? error.insufficientFunds : undefined
        // A Private account that only lacks gas has its own way to get it.
        if (
          error instanceof EvmTransactionError &&
          !(active.executionMode === 'private' && funding)
        ) {
          const payment =
            zcashPaymentInput && (await this.quoteZcashPayment(zcashPaymentInput, active, error))
          if (zcashPaymentInput && payment) {
            return this.payWithZcash(origin, tabInfo, active, zcashPaymentInput, payment)
          }
          if (
            isContractCall &&
            !fundedWithZcash &&
            error.code === 'insufficient-funds' &&
            (await this.fundContractCall(origin, tabInfo, active, parsed))
          ) {
            fundedWithZcash = true
            continue
          }
        }
        if (
          active.executionMode !== 'private' ||
          this.options.network.networkMode !== 'mainnet' ||
          !funding
        ) {
          this.notifySendQueueBlock(error)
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
      const adoptReplacement = async (
        replacement: Awaited<ReturnType<typeof transferController.prepareContractCall>>,
        feeSelection: EvmFeeSelection,
        calldata: string | null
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
          if (calldata !== null) selectedCalldata = calldata
          if (privateTransferInput) transferPrivacyRevision += 1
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
        if (isContractCall) {
          const calldata = requireSelectedCalldata()
          const replacement = await transferController.prepareContractCall(
            contractIntent(calldata),
            feeSelection,
            undefined,
            executionAccount,
            'main',
            undefined,
            undefined,
            replacedTransactionId
          )
          return adoptReplacement(replacement, feeSelection, calldata)
        }
        const replacement = await transferController.prepare(
          parsed.intent,
          undefined,
          feeSelection,
          'main',
          executionAccount,
          undefined,
          undefined,
          replacedTransactionId
        )
        return adoptReplacement(replacement, feeSelection, null)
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
        const replacement = await transferController.prepareContractCall(
          contractIntent(nextCalldata),
          selectedFee,
          undefined,
          executionAccount,
          'main',
          undefined,
          undefined,
          replacedTransactionId
        )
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
        return adoptReplacement(replacement, selectedFee, nextCalldata)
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
                  'main',
                  executionAccount
                )
              : transferController.estimateTransferFee(
                  parsed.intent,
                  { kind: 'tier', tier },
                  'main',
                  executionAccount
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
        const destinationHash = await confidential.execute()
        await this.requireUnchangedExecutionIdentity(origin, active)
        return destinationHash
      }
      if (!directPrepared || privacyError) {
        throw new Eip1193ProviderError(-32000, 'Review the direct transfer again before sending.')
      }
      let submission = await this.options.transferController.approveForDApp(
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
        }
      )
      if (submission.status === 'external-signature-required') {
        if (
          active.context.keyDomainSource.kind !== 'hardware' ||
          active.context.keyDomainSource.vendor !== 'ledger'
        ) {
          throw new Eip1193ProviderError(4200, 'Unsupported external EVM signer')
        }
        const external = await transferController.getExternalSigningRequest(prepared.graph.root.id)
        if (
          external?.vendor !== 'ledger' ||
          !external.ledgerRequest ||
          external.ledgerRequest.kind !== 'transaction'
        ) {
          throw new Error('Ledger EVM signing request is unavailable')
        }
        const signed = await requestLedgerSignature(external.ledgerRequest, {
          scope: { ...active.context.chainAccount.scope, chainId: this.chainId },
          payloadFingerprint: { algorithm: 'sha256', digestHex: external.payloadFingerprint },
          expiresAt: external.expiresAt,
          origin,
          summary: prepared.review.summary,
          ...(displayTokenMetadata.length > 0 ? { displayTokenMetadata } : {}),
          validate: async () => {
            await tabInfo.sourceDocument?.check()
            await this.requireUnchangedExecutionIdentity(origin, active)
            const current = await transferController.getExternalSigningRequest(
              prepared.graph.root.id
            )
            if (
              current?.vendor !== 'ledger' ||
              current.payloadFingerprint !== external.payloadFingerprint ||
              JSON.stringify(current.ledgerRequest) !== JSON.stringify(external.ledgerRequest)
            ) {
              throw new Error('Ledger EVM transaction changed before signing')
            }
          }
        })
        await tabInfo.sourceDocument?.check()
        submission = await transferController.submitExternalSignature(
          prepared.graph.root.id,
          external.payloadFingerprint,
          signed.signatureHex
        )
      }
      submitted = true
      await this.options.operationStore.delete(prepared.graph.root.id).catch(() => {})
      const transactionHash = submission.graph.segments.find(segment => segment.role === 'origin')
        ?.evidence?.transactionHash
      if (!transactionHash || !/^0x[0-9a-fA-F]{64}$/.test(transactionHash)) {
        throw new Error('Approved EVM transfer is missing its signed transaction hash')
      }
      await this.options.onTransactionSubmitted?.().catch(() => {})
      return transactionHash.toLowerCase()
    } catch (error) {
      this.notifySendQueueBlock(error)
      throw sendQueueBlock(error) ? mapEvmTransactionPreparationError(error) : error
    } finally {
      if (privateState.prepared) await privateState.prepared.cancel().catch(() => {})
      if (!submitted) {
        await this.options.transferController.reject(prepared.graph.root.id).catch(() => {})
        await this.options.operationStore.delete(prepared.graph.root.id).catch(() => {})
      }
    }
  }

  private notifySendQueueBlock(error: unknown): void {
    const reason = sendQueueBlock(error)
    if (reason) void this.options.onSendQueueBlocked?.(reason).catch(() => {})
  }

  private async signPersonalMessage(
    params: readonly unknown[] | undefined,
    origin: string,
    tabInfo: EvmDAppTabInfo
  ): Promise<string> {
    const parsed = parsePersonalSignRequest(params)
    const active = await this.requireAuthorizedAccount(origin, parsed.address)
    if (
      active.context.keyDomainSource.kind === 'hardware' &&
      active.context.keyDomainSource.vendor === 'ledger'
    ) {
      return this.signLedgerMessage(
        origin,
        active,
        {
          kind: 'personal-sign',
          messageHex: toHex(parsed.message),
          derivationPath: active.context.chainAccount.derivation.path,
          expectedAddress: active.address
        },
        await ledgerEvmPersonalSummary(this.chainId, active.address, parsed.message),
        parsed.message,
        tabInfo
      )
    }
    this.assertSoftwareSigningAccount(active)
    return this.signMessage(
      origin,
      active,
      {
        kind:
          active.executionMode === 'private' ? 'pea-evm-personal-message' : 'evm-personal-message',
        chainId: this.chainId,
        addressIndex: active.addressIndex,
        message: parsed.message
      },
      tabInfo
    )
  }

  private async signTypedData(
    params: readonly unknown[] | undefined,
    origin: string,
    tabInfo: EvmDAppTabInfo
  ): Promise<string> {
    const parsed = parseTypedDataV4Request(params, this.options.network.numericChainId)
    const active = await this.requireAuthorizedAccount(origin, parsed.address)
    if (
      active.context.keyDomainSource.kind === 'hardware' &&
      active.context.keyDomainSource.vendor === 'ledger'
    ) {
      const typedData = JSON.parse(parsed.typedDataJson) as Readonly<Record<string, unknown>>
      return this.signLedgerMessage(
        origin,
        active,
        {
          kind: 'typed-data',
          typedData,
          derivationPath: active.context.chainAccount.derivation.path,
          expectedAddress: active.address
        },
        ledgerEvmTypedDataSummary(this.chainId, active.address, typedData),
        new TextEncoder().encode(parsed.typedDataJson),
        tabInfo,
        parsed.typedDataJson
      )
    }
    this.assertSoftwareSigningAccount(active)
    return this.signMessage(
      origin,
      active,
      {
        kind: active.executionMode === 'private' ? 'pea-evm-typed-data' : 'evm-typed-data',
        chainId: this.chainId,
        addressIndex: active.addressIndex,
        typedDataJson: parsed.typedDataJson
      },
      tabInfo
    )
  }

  private async signMessage(
    origin: string,
    active: ActiveEvmDAppAccount,
    payload: Parameters<EvmMultichainSigningClient['prepare']>[1],
    tabInfo: EvmDAppTabInfo
  ): Promise<string> {
    const prepared = await this.options.signer.prepare(
      active.context.chainAccount.scope.keyDomainId,
      payload
    )
    let confirmed = false
    try {
      await this.requireUnchangedExecutionIdentity(origin, active)
      const typedDataJson =
        'typedDataJson' in payload
          ? evmTypedDataJsonForDigest(prepared.summary, payload.typedDataJson)
          : null
      const displayTokenMetadata = await readEvmDappDisplayTokenMetadata(
        this.options.rpc,
        this.options.network,
        prepared.summary
      )
      const decision = await this.options.approval.requestExternalApproval(origin, 'evmMessage', {
        chainName: this.options.network.displayName,
        iconChain: this.options.network.iconChain,
        executionMode: active.executionMode,
        review: prepared,
        displayTokenMetadata,
        ...(typedDataJson ? { typedDataJson } : {}),
        ...dappApprovalMetadata(tabInfo)
      })
      if (!decision.approved) {
        throw new Eip1193ProviderError(4001, 'User rejected the signature request.')
      }
      const signed = await this.options.runActiveOperation(async () => {
        const current = await this.requireUnchangedExecutionIdentity(origin, active)
        await tabInfo.sourceDocument?.check()
        const result = await this.options.signer.confirm(
          current.context.chainAccount.scope.keyDomainId,
          prepared.commandId
        )
        const verified = await this.requireAuthorizedAccount(origin, active.address)
        this.assertActiveRuntime()
        if (!activeAccountsEqual(verified, current)) {
          throw new Eip1193ProviderError(
            4100,
            'The EVM account authorization changed before signing completed.'
          )
        }
        return result
      })
      confirmed = true
      return this.requireMatchingSignature(signed, active.address)
    } finally {
      if (!confirmed) {
        await this.options.signer
          .cancel(active.context.chainAccount.scope.keyDomainId, prepared.commandId)
          .catch(() => {})
      }
    }
  }

  private async signLedgerMessage(
    origin: string,
    active: ActiveEvmDAppAccount,
    request: Extract<LedgerEvmSigningRequest, { kind: 'personal-sign' | 'typed-data' }>,
    summary: Awaited<ReturnType<typeof ledgerEvmPersonalSummary>>,
    payload: Uint8Array,
    tabInfo: EvmDAppTabInfo,
    typedDataJson?: string
  ): Promise<string> {
    try {
      return await this.signApprovedLedgerMessage(
        origin,
        active,
        request,
        summary,
        payload,
        tabInfo,
        typedDataJson
      )
    } catch (error) {
      throw mapLedgerMessageSigningError(error)
    }
  }

  private async signApprovedLedgerMessage(
    origin: string,
    active: ActiveEvmDAppAccount,
    request: Extract<LedgerEvmSigningRequest, { kind: 'personal-sign' | 'typed-data' }>,
    summary: Awaited<ReturnType<typeof ledgerEvmPersonalSummary>>,
    payload: Uint8Array,
    tabInfo: EvmDAppTabInfo,
    typedDataJson?: string
  ): Promise<string> {
    if (!this.options.transferController)
      throw new Eip1193ProviderError(4200, 'Ledger EVM signing is unavailable')
    const binding = await this.options.transferController.getLedgerSignerBinding(
      active.context.chainAccount
    )
    if (
      binding.derivationPath !== request.derivationPath ||
      binding.address.toLowerCase() !== active.address
    ) {
      throw new Error('Ledger EVM signing account binding changed')
    }
    const payloadFingerprint = await digestLedgerPayload(payload)
    const expiresAt = Date.now() + 10 * 60_000
    const typedDataCopy =
      request.kind === 'typed-data' ? evmTypedDataJsonForDigest(summary, typedDataJson) : null
    const displayTokenMetadata = await readEvmDappDisplayTokenMetadata(
      this.options.rpc,
      this.options.network,
      summary
    )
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
      ...(typedDataCopy ? { typedDataJson: typedDataCopy } : {}),
      ...dappApprovalMetadata(tabInfo)
    })
    if (!decision.approved)
      throw new Eip1193ProviderError(4001, 'User rejected the signature request.')
    const signed = await requestLedgerSignature(request, {
      scope: { ...active.context.chainAccount.scope, chainId: this.chainId },
      payloadFingerprint: { algorithm: 'sha256', digestHex: payloadFingerprint },
      expiresAt,
      origin,
      summary,
      ...(displayTokenMetadata.length > 0 ? { displayTokenMetadata } : {}),
      validate: async () => {
        await tabInfo.sourceDocument?.check()
        await this.requireUnchangedExecutionIdentity(origin, active)
        const current = await this.options.transferController!.getLedgerSignerBinding(
          active.context.chainAccount
        )
        if (
          current.derivationPath !== binding.derivationPath ||
          current.address !== binding.address
        ) {
          throw new Error('Ledger EVM account changed before signing')
        }
      }
    })
    const valid =
      request.kind === 'personal-sign'
        ? evmPersonalSignatureRecovers(
            active.address,
            request.messageHex as Hex,
            signed.signatureHex as Hex
          )
        : evmTypedDataSignatureRecovers(request.typedData, active.address, signed.signatureHex)
    if (!valid) throw new Error('Ledger EVM signature does not match the approved request')
    await this.requireUnchangedExecutionIdentity(origin, active)
    return signed.signatureHex
  }

  private requireMatchingSignature(result: SigningResult, expectedAddress: string): string {
    if (
      result.kind !== 'signature' ||
      result.signature.encoding !== 'hex' ||
      result.address?.toLowerCase() !== expectedAddress
    ) {
      throw new Error('EVM signature result does not match the approved account')
    }
    return result.signature.value
  }
}
