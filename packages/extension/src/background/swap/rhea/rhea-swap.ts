import { isPlainRecord as isRecord } from '@/lib/record'
import { loadConfidentialViewerChoice } from '../../confidential/confidential-viewer-choice'
import { RHEA_API_URL } from '@/config/intents'
import { writeLocalActivity } from '@/infrastructure/persistence/repositories/local-activity'
import { encodeFunctionData, erc20Abi, isAddress } from 'viem'
import {
  isOneClickConfidentialRoute,
  normalizeBuild,
  normalizeQuote,
  parseStoredSwapBuildRequest,
  parseStoredOmniOptions,
  readRheaSwapReportRecordId,
  type QuoteRequest,
  type SwapBuildDataRaw,
  type SwapReportRequestRaw,
  type SwapQuoteDataRaw
} from '@/services/clients/crosschain-dex/protocol'
import { RheaSwapCatalogClient } from '@/services/swap/rhea/rhea-swap-catalog-client'
import {
  RheaSwapSessionCoordinator,
  type RheaSwapQuoteSessionRecord,
  type RheaSwapQuoteSessionStore
} from './rhea-swap-session-coordinator'
import {
  getPrivateWithdrawAsset,
  isPrivateQuotePurpose,
  isPrivateWithdrawPurpose,
  isRheaQuoteFundingScopeValid,
  publicConfidentialRefundViewer,
  rheaSwapQuoteReferral,
  samePrivateWithdrawAsset,
  sameQuotedAccount,
  toRheaSwapProtocolRequest,
  type RheaSwapQuoteScope,
  type RheaSwapToken
} from '@/services/swap/rhea'
import { parseTransactionId, type TransactionGraph } from '@/core/transactions/domain'
import {
  pendingSwapQuoteHandles,
  readRheaSwapStoredString as readStoredString
} from './rhea-swap-pending-store'
import { keySourceSupportsChainFamily } from '@/core/accounts/application'
import type { ChainAccount } from '@/core/accounts/domain'
import {
  findChainEndpointOverride,
  getChainEndpointRuntimeKey
} from '@/core/chains/chain-endpoint-settings'
import { getActiveChainEndpointSettings } from '@/infrastructure/chains/active-chain-endpoint-settings'
import { resolveEvmNetworkCatalog } from '@/core/chains/evm-runtime-config'
import {
  resolveEvmFeatureRuntimePolicy,
  resolveSolanaFeatureRuntimePolicy
} from '@/core/chains/feature-runtime-policy'
import {
  createAssetRegistry,
  createInitialProductChainRegistry,
  getBundledInitialProductAssetDefinitions
} from '@/core/chains/registry'
import { resolveNearRuntimeNetworkConfig } from '@/core/chains/near/runtime-config'
import { resolveSolanaRuntimeNetworkConfig } from '@/core/chains/solana/runtime-config'
import { parseEvmAddress } from '@/core/dapp/eip1193'
import {
  ChromeSessionEvmPendingTransferStore,
  createConfiguredEvmRpcClient,
  loadActiveEvmPortfolioContext,
  parseEvmTransferIntent
} from '@/infrastructure/chains/evm'
import { parseEvmAccountBinding } from '@/core/chains/evm/account-binding'
import {
  EvmTransferOrchestrator,
  type PreparedEvmTransferApproval
} from '@/services/chains/evm/evm-transfer-orchestrator'
import { resolveNearRpcEndpointOptions } from '@/infrastructure/chains/managed-rpc-endpoints'
import type { SessionStorageArea } from '@/infrastructure/chains/pending-transaction-store'
import {
  ChromeSessionSolanaPendingTransferStore,
  createConfiguredSolanaRpcClient,
  parseSolanaPublicKey
} from '@/infrastructure/chains/solana'
import {
  SolanaTransferOrchestrator,
  type PreparedSolanaTransferApproval
} from '@/services/chains/solana/solana-transfer-orchestrator'
import { parseBase58Bytes } from '@/infrastructure/chains/solana/solana-rpc-codecs'
import { EvmMultichainSigningClient } from '@/infrastructure/keyring/multichain/evm-signing-client'
import { SolanaMultichainSigningClient } from '@/infrastructure/keyring/multichain/solana-signing-client'
import {
  IndexedDbStorageV2Repository,
  IndexedDbTransactionRepository
} from '@/infrastructure/persistence/repositories'
import {
  assertMainnetProtocolFeature,
  DEFAULT_NETWORK
} from '@/infrastructure/chains/runtime-network'
import type { OmniPaymentContext, OmniWalletContext } from '@/services/swap/omni-trade/account'
import { fundingAssets, units } from '@/services/swap/omni-trade/funding'
import { credentialSession } from '../../wallet/credential-session'
import { EVM_TRANSACTION_MONITOR_ALARM } from '../../chains/evm/evm-transaction-monitor'
import { SOLANA_TRANSACTION_MONITOR_ALARM } from '../../chains/native/native-transaction-monitor'
import { loadActiveSolanaTransferContext } from '../../chains/solana/solana-transfer'
import { requireSelectedTransferNetwork } from '../../account/transfer-account-network-selection'
import { DEFAULT_REQUEST_TIMEOUT_MS } from '@/config/extension'
import { getEvmNetworkConfigs } from '@/config/networks'
import {
  getConfidentialFundingNetworkConfig,
  getRheaAccessTokens,
  NOIR_SWAP_REFERRAL
} from '@/config/intents'
import { RHEA_SWAP_TRANSACTION_MONITOR_ALARM } from './rhea-swap-transaction-monitor'
import type { OneClickViewer } from '@/core/transactions/one-click-order'
import type { FundingSource, QuoteBinding } from '@/types/wallet'
import { safeBig } from '@/lib/big'
import { ConfidentialFundingApi } from '@/services/clients/near-intents/confidential/funding-api'
import {
  authorizeOneClickOrderOwner,
  needsOneClickOrderAuthorization,
  queryOneClickOrderStatus,
  resolveZcashOneClickViewer
} from '../one-click/one-click-status'
import {
  readInteractiveOneClickAccount,
  prepareOneClickOrderSigner
} from '../one-click/one-click-status-signing'
import {
  OneClickSwapProvider,
  type ResolvePrivateWithdrawViewer
} from '@/services/swap/providers/one-click/provider'
import { backgroundSwapTokenCatalog } from '../swap-token-catalog'
import { parseRheaSwapQuoteRequest } from '@/core/swap/rhea-swap-request'

type WalletInput = Pick<
  OmniWalletContext,
  'walletId' | 'accountId' | 'fromChain' | 'sender' | 'assertActive' | 'unlockEpoch' | 'quoteHandle'
>

function depositReviewStorage(): SessionStorageArea {
  const local: Record<string, unknown> = {}
  return {
    async get(key) {
      if (key === null) return { ...(await chrome.storage.session.get(null)), ...local }
      return Object.prototype.hasOwnProperty.call(local, key)
        ? { [key]: local[key] }
        : chrome.storage.session.get(key)
    },
    async set(items) {
      Object.assign(local, items)
    },
    async remove(keys) {
      for (const key of Array.isArray(keys) ? keys : [keys]) delete local[key]
    }
  }
}

export async function createOmniWalletContext(input: WalletInput): Promise<OmniWalletContext> {
  const storage = new IndexedDbStorageV2Repository()
  const { walletId, accountId, fromChain, sender, assertActive: assertCurrent } = input
  assertMainnetProtocolFeature('Swap')
  const settings = getActiveChainEndpointSettings()
  const runtimeKey = getChainEndpointRuntimeKey(settings)
  const near = resolveNearRuntimeNetworkConfig(DEFAULT_NETWORK, settings)
  const rpcUrl = findChainEndpointOverride(settings, near.chainId)?.rpc
    ? near.rpcUrl
    : resolveNearRpcEndpointOptions(near.network)[0].url
  const solana = fromChain === 'solana'
  const family = solana ? 'solana' : 'evm'
  const policy = solana ? resolveSolanaFeatureRuntimePolicy : resolveEvmFeatureRuntimePolicy
  const solanaNetwork = resolveSolanaRuntimeNetworkConfig(DEFAULT_NETWORK, settings)
  const networks = resolveEvmNetworkCatalog(DEFAULT_NETWORK, settings).filter(
    network => network.source !== 'custom'
  )
  const evmNetwork = networks.find(network => network.chainId === `eip155:${fromChain}`)
  if (!policy(__ENABLED_CHAIN_FEATURE_FLAGS__).newOperationsEnabled || (!solana && !evmNetwork)) {
    throw new Error('Omni Trade source network is unavailable')
  }
  const signingChainId = evmNetwork?.chainId ?? solanaNetwork.chainId
  const chains = createInitialProductChainRegistry(DEFAULT_NETWORK)
  const { signing, transaction } = chains.resolve(signingChainId).capabilities
  if (
    signing.status !== 'available' ||
    !signing.messageFormats.includes(solana ? 'solana-message' : 'eip191') ||
    transaction.status !== 'available' ||
    !transaction.actions.includes('token-transfer')
  ) {
    throw new Error('Omni Trade source network is unsupported')
  }
  const address = solana ? parseSolanaPublicKey : parseEvmAddress
  const owner = address(sender)
  async function readSource(chainId: string = signingChainId) {
    await assertCurrent()
    const context = solana
      ? await requireSelectedTransferNetwork(
          await loadActiveSolanaTransferContext(storage, chainId),
          'solana'
        )
      : await requireSelectedTransferNetwork(
          await loadActiveEvmPortfolioContext(storage, chainId),
          'evm'
        )
    assertMainnetProtocolFeature('Swap')
    if (
      !context ||
      context.keyDomainSource.kind === 'hardware' ||
      !keySourceSupportsChainFamily(context.keyDomainSource, family) ||
      context.chainAccount.scope.keyDomainId !== walletId ||
      context.chainAccount.scope.accountId !== accountId ||
      context.chainAccount.scope.chainId !== chainId ||
      context.chainAccount.identity.kind !== 'account-identifier' ||
      address(context.chainAccount.identity.value) !== owner ||
      getChainEndpointRuntimeKey(getActiveChainEndpointSettings()) !== runtimeKey
    ) {
      throw new Error('Omni Trade source account is unavailable')
    }
    const { chainAccount } = context
    const index =
      'accountIndex' in context
        ? context.accountIndex
        : parseEvmAccountBinding(chainAccount, chainAccount.scope.chainId).addressIndex
    return { chainAccount, index }
  }
  const { chainAccount, index } = await readSource()
  const { keyDomainId, chainId: sourceChainId } = chainAccount.scope
  async function assertActive() {
    const current = await readSource()
    if (current.chainAccount.id !== chainAccount.id || current.index !== index) {
      throw new Error('Omni Trade source account changed')
    }
  }

  async function signMessage(message: string) {
    await assertActive()
    const evmSigner = new EvmMultichainSigningClient({ credentials: credentialSession })
    const solanaSigner = new SolanaMultichainSigningClient({ credentials: credentialSession })
    const bytes = new TextEncoder().encode(message)
    const signer = solana ? solanaSigner : evmSigner
    const prepared = solana
      ? await solanaSigner.prepare(keyDomainId, {
          kind: 'solana-message',
          chainId: sourceChainId,
          accountIndex: index,
          message: bytes
        })
      : await evmSigner.prepare(keyDomainId, {
          kind: 'evm-personal-message',
          chainId: sourceChainId,
          addressIndex: index,
          message: bytes
        })
    let consumed = false
    try {
      const { summary } = prepared
      await assertActive()
      if (
        prepared.execution.kind !== 'internal' ||
        prepared.expiresAt <= Date.now() ||
        summary.review.level === 'blocked' ||
        summary.chainId !== sourceChainId ||
        summary.schema !== (solana ? 'solana.message.v1' : 'evm.personal-message.v1') ||
        address(summary.fields.signer) !== owner
      ) {
        throw new Error('Invalid Omni Trade signing request')
      }
      const result = await signer.confirm(keyDomainId, prepared.commandId)
      consumed = true
      if (
        result.kind !== 'signature' ||
        address(result.address) !== owner ||
        result.signature.encoding !== (solana ? 'utf8' : 'hex') ||
        typeof result.signature.value !== 'string'
      ) {
        throw new Error('Invalid Omni Trade signer')
      }
      await assertActive()
      return solana
        ? parseBase58Bytes(result.signature.value, 64, 'Solana signature')
        : result.signature.value
    } finally {
      if (!consumed) await signer.cancel(keyDomainId, prepared.commandId).catch(() => {})
    }
  }

  async function payment(chainId: string): Promise<OmniPaymentContext> {
    const network = networks.find(candidate => candidate.chainId === chainId)
    if (solana ? chainId !== signingChainId : !network)
      throw new Error('Unsupported MCA payment network')
    const { transaction } = chains.resolve(chainId).capabilities
    if (transaction.status !== 'available' || !transaction.actions.includes('token-transfer'))
      throw new Error('Unsupported MCA payment network')
    const { chainAccount, index: paymentIndex } = await readSource(chainId)
    if (paymentIndex !== index) throw new Error('Omni Trade payment account changed')
    async function assertPaymentActive() {
      await assertActive()
      if (chainId === signingChainId) return
      const current = await readSource(chainId)
      if (current.chainAccount.id !== chainAccount.id || current.index !== paymentIndex)
        throw new Error('Omni Trade payment account changed')
    }
    return createOmniPaymentContext({
      chains,
      chainAccount,
      index: paymentIndex,
      owner,
      assertActive: assertPaymentActive,
      solanaRpc: solana ? createConfiguredSolanaRpcClient(solanaNetwork) : undefined,
      evmRpc: network && createConfiguredEvmRpcClient(DEFAULT_NETWORK, network)
    })
  }
  return Object.freeze({ ...input, rpcUrl, assertActive, signMessage, payment })
}

function createOmniPaymentContext({
  chains,
  chainAccount,
  index,
  owner,
  assertActive,
  solanaRpc,
  evmRpc
}: {
  chains: ReturnType<typeof createInitialProductChainRegistry>
  chainAccount: ChainAccount
  index: number
  owner: string
  assertActive: () => Promise<void>
  solanaRpc?: ReturnType<typeof createConfiguredSolanaRpcClient>
  evmRpc?: ReturnType<typeof createConfiguredEvmRpcClient>
}): OmniPaymentContext {
  const { chainId, keyDomainId } = chainAccount.scope
  const solana = !!solanaRpc
  const address = solana ? parseSolanaPublicKey : parseEvmAddress
  function fundingToken(tokenAddress: string) {
    const reference = address(tokenAddress)
    const token = fundingAssets.get(chainId)?.find(asset => asset.tokenAddress === reference)
    if (!token) throw new Error('Unsupported Omni Trade funding token')
    return token
  }

  async function balance(tokenAddress: string) {
    const token = fundingToken(tokenAddress)
    if (solanaRpc) {
      await solanaRpc.assertExpectedChain()
      const { accounts } = await solanaRpc.getTokenAccountsByMints(owner, [token.tokenAddress])
      return accounts
        .reduce(
          (total, account) =>
            account.mint === token.tokenAddress && account.decimals === token.decimals
              ? total + BigInt(account.amountRaw)
              : total,
          0n
        )
        .toString()
    }
    if (!evmRpc) throw new Error('EVM RPC is unavailable')
    await evmRpc.assertExpectedChain()
    return BigInt(await evmRpc.getErc20Balance(token.tokenAddress, owner)).toString()
  }

  const fund: OmniPaymentContext['fund'] = async ({
    tokenAddress,
    amount,
    depositAddress,
    deadline,
    beforeBroadcast
  }) => {
    const { token, decimals, tokenAddress: reference } = fundingToken(tokenAddress)
    const recipient = address(depositAddress)
    if (
      recipient === owner ||
      recipient === reference ||
      /^(0x0{40}|1{32})$/.test(recipient) ||
      units(amount) === '0' ||
      (solana && BigInt(amount) > 0xffffffffffffffffn)
    ) {
      throw new Error('Invalid Omni Trade deposit')
    }
    async function assertDeposit() {
      await assertActive()
      if (!Number.isSafeInteger(deadline) || deadline <= Date.now()) {
        throw new Error('Omni Trade deposit expired')
      }
    }
    await assertDeposit()
    const namespace = solana ? 'token' : 'erc20'
    const assetId = `${chainId}/${namespace}:${reference}`
    const bundled = getBundledInitialProductAssetDefinitions(DEFAULT_NETWORK)
    const registry = createAssetRegistry(chains, bundled)
    const existing = registry.inspect(assetId)
    if (existing && existing.metadata.decimals !== decimals)
      throw new Error('Omni Trade token decimals mismatch')
    const assets = existing
      ? registry
      : createAssetRegistry(chains, [
          ...bundled,
          {
            chainId,
            namespace,
            reference,
            kind: 'token',
            metadata: { name: token, symbol: token, decimals },
            source: 'protocol',
            verification: 'trusted'
          }
        ])
    const repository = new IndexedDbTransactionRepository()
    const review = depositReviewStorage()
    const onMonitoringRequired = () =>
      chrome.alarms.create(
        solana ? SOLANA_TRANSACTION_MONITOR_ALARM : EVM_TRANSACTION_MONITOR_ALARM,
        { delayInMinutes: 0.1 }
      )
    const options = { assets, repository, onMonitoringRequired }
    let transfer: SolanaTransferOrchestrator | EvmTransferOrchestrator
    let prepared: PreparedEvmTransferApproval | PreparedSolanaTransferApproval
    if (solanaRpc) {
      const solanaSigner = new SolanaMultichainSigningClient({ credentials: credentialSession })
      transfer = new SolanaTransferOrchestrator({
        ...options,
        chainId,
        pendingStore: new ChromeSessionSolanaPendingTransferStore(review),
        signer: {
          prepare: solanaSigner.prepare.bind(solanaSigner),
          cancel: solanaSigner.cancel.bind(solanaSigner),
          async confirm(key, command, signal) {
            await assertDeposit()
            const signed = await solanaSigner.confirm(key, command, signal)
            await assertDeposit()
            return signed
          }
        },
        rpc: solanaRpc,
        canBroadcastSigned: async () => {
          await assertDeposit()
          await beforeBroadcast()
          return true
        }
      })
      prepared = await transfer.prepare({
        chainAccount,
        accountIndex: index,
        recipient,
        assetId,
        amountRaw: amount
      })
    } else if (evmRpc) {
      const evmSigner = new EvmMultichainSigningClient({ credentials: credentialSession })
      transfer = new EvmTransferOrchestrator({
        ...options,
        networkMode: DEFAULT_NETWORK,
        pendingStore: new ChromeSessionEvmPendingTransferStore(review),
        signer: {
          prepare: evmSigner.prepare.bind(evmSigner),
          cancel: evmSigner.cancel.bind(evmSigner),
          async confirm(key, command, signal) {
            await assertDeposit()
            const signed = await evmSigner.confirm(key, command, signal)
            await assertDeposit()
            return signed
          }
        },
        rpc: {
          ...evmRpc,
          async broadcastRawTransaction(raw, signal) {
            await assertDeposit()
            await beforeBroadcast()
            return evmRpc.broadcastRawTransaction(raw, signal)
          }
        }
      })
      prepared = await transfer.prepare({
        chainAccount,
        intent: parseEvmTransferIntent({ assetId, recipient, amountRaw: amount })
      })
    } else throw new Error('Omni Trade funding is unavailable')

    const approval = {
      scope: { keyDomainId, accountId: chainAccount.scope.accountId },
      transactionId: prepared.graph.root.id,
      payloadFingerprint: prepared.signing.payloadFingerprint.digestHex
    }
    try {
      await assertDeposit()
      if (
        prepared.signing.execution.kind !== 'internal' ||
        prepared.signing.summary.review.level === 'blocked'
      ) {
        throw new Error('Omni Trade funding cannot be signed')
      }
      const result = await transfer.approve(approval)
      const hash = result.graph.segments[0]?.evidence?.transactionHash
      if (result.status !== 'broadcast' || !hash)
        throw new Error('Omni Trade deposit broadcast not confirmed')
      return { chainId, hash }
    } catch (error) {
      await transfer.reject(approval).catch(() => {})
      throw error
    }
  }
  return { assertActive, balance, fund }
}

export async function readRheaZcashTransferDeadline(
  binding: QuoteBinding | undefined,
  to: string | undefined,
  amount: string | undefined,
  fundingSource: FundingSource | undefined,
  from?: string,
  hardwareAccount?: { walletId: string; accountId: string }
): Promise<number | undefined> {
  if (binding?.provider !== 'rhea-cross-chain-dex') return undefined
  const service = getRheaSwapSessionCoordinator()
  if (!service || !binding.quoteHandle || !binding.executionId || !to || !amount) {
    throw new Error('RHEA Swap quote is unavailable. Get a new quote and review it again.')
  }
  const amountZats = safeBig(amount).times(1e8)
  if (!amountZats.gt(0) || !amountZats.eq(amountZats.round(0, 0))) {
    throw new Error('Invalid RHEA Swap transfer amount')
  }
  return service.readZcashTransferDeadline(binding.quoteHandle, {
    executionId: binding.executionId,
    hardwareAccount,
    from,
    to,
    amountZats: amountZats.toFixed(0),
    fundingSource
  })
}

const RECORD_PREFIX = 'rhea_swap_quote:'
const MAXIMUM_RECORDS = 16

function parseStoredReportRequest(value: unknown): SwapReportRequestRaw {
  if (!isRecord(value)) throw new Error('Stored RHEA Swap report request is invalid')
  const required = [
    'sender',
    'recipient',
    'from_hash',
    'from_token',
    'to_token',
    'deposit_address',
    'from_chain',
    'to_chain',
    'is_cross_chain',
    'amount_in',
    'estimated_out',
    'router',
    'tx_type'
  ]
  const optional = ['confidentiality', 'multi_addr', 'swapId']
  const allowed = new Set([...required, ...optional])
  if (
    required.some(key => !Object.prototype.hasOwnProperty.call(value, key)) ||
    Object.keys(value).some(key => !allowed.has(key)) ||
    typeof value.is_cross_chain !== 'boolean'
  ) {
    throw new Error('Stored RHEA Swap report request fields are invalid')
  }
  const read = (key: string, maximum = 512) =>
    readStoredString(value[key], `Stored RHEA Swap report ${key}`, maximum)
  if (value.confidentiality !== undefined && value.confidentiality !== 'basic') {
    throw new Error('Stored RHEA Swap report confidentiality is invalid')
  }
  return Object.freeze({
    sender: read('sender'),
    recipient: read('recipient'),
    from_hash: read('from_hash', 256),
    from_token: read('from_token'),
    to_token: read('to_token'),
    deposit_address:
      value.deposit_address === ''
        ? ''
        : readStoredString(value.deposit_address, 'Stored RHEA Swap report deposit address'),
    from_chain: read('from_chain', 32),
    to_chain: read('to_chain', 32),
    is_cross_chain: value.is_cross_chain,
    amount_in: read('amount_in', 78),
    estimated_out: read('estimated_out', 78),
    router: read('router', 128),
    tx_type: read('tx_type', 64),
    ...(value.confidentiality === undefined ? {} : { confidentiality: value.confidentiality }),
    ...(value.multi_addr === undefined ? {} : { multi_addr: read('multi_addr') }),
    ...(value.swapId === undefined ? {} : { swapId: read('swapId', 256) })
  })
}

function readStoredQuoteTiming(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new Error('Stored RHEA Swap quote timing is invalid')
  }
  return value
}

function parseStoredRequest(value: unknown): QuoteRequest {
  if (!isRecord(value)) throw new Error('Stored RHEA Swap quote request is invalid')
  const parsed = parseRheaSwapQuoteRequest({
    fromChain: value.fromChain,
    toChain: value.toChain,
    tokenIn: value.tokenIn,
    tokenOut: value.tokenOut,
    amountIn: value.amountIn,
    slippageBps: value.slippageBps,
    sender: value.sender,
    recipient: value.recipient,
    confidentiality: value.confidentiality,
    // Near Intents quotes persist swapType. Dropping it fails the field-count check below.
    ...(value.swapType === undefined ? {} : { swapType: value.swapType })
  })
  const extensions = value.extensions
  if (!isRecord(extensions) || typeof extensions.referral !== 'string') {
    throw new Error('Stored RHEA Swap referral is invalid')
  }
  const normalized = Object.freeze({
    ...toRheaSwapProtocolRequest(parsed),
    ...parseStoredOmniOptions(value),
    extensions: Object.freeze({ referral: extensions.referral }),
    quoteWaitingTimeMs: readStoredQuoteTiming(value.quoteWaitingTimeMs),
    sameChainTimeoutMs: readStoredQuoteTiming(value.sameChainTimeoutMs),
    crossChainTimeoutMs: readStoredQuoteTiming(value.crossChainTimeoutMs)
  })
  if (Object.keys(value).length !== Object.keys(normalized).length) {
    throw new Error('Stored RHEA Swap quote request fields are invalid')
  }
  return normalized
}

function parseStoredQuoteScope(
  value: unknown,
  fromChain: QuoteRequest['fromChain']
): RheaSwapQuoteScope | undefined {
  if (value === undefined) return undefined
  if (
    !isRecord(value) ||
    Object.keys(value).some(
      key => !['walletId', 'accountId', 'purpose', 'zcashFundingSource'].includes(key)
    ) ||
    typeof value.walletId !== 'string' ||
    typeof value.accountId !== 'string' ||
    (value.purpose !== undefined && !isPrivateQuotePurpose(value.purpose)) ||
    !isRheaQuoteFundingScopeValid(fromChain, value.purpose, value.zcashFundingSource)
  ) {
    throw new Error('Stored Private Swap scope is invalid')
  }
  const { purpose, zcashFundingSource } = value
  return Object.freeze({
    walletId: readStoredString(value.walletId, 'Private Swap wallet ID', 160),
    accountId: readStoredString(value.accountId, 'Private Swap Account ID', 160),
    ...(purpose === undefined ? {} : { purpose }),
    ...(zcashFundingSource === undefined ? {} : { zcashFundingSource })
  })
}

function parseStoredRecord(value: unknown): RheaSwapQuoteSessionRecord {
  if (!isRecord(value)) throw new Error('Stored RHEA Swap quote session is invalid')
  const allowed = new Set([
    'schemaVersion',
    'quoteHandle',
    'request',
    'quoteRaw',
    'receivedAt',
    'expiresAt',
    'privateSwapScope',
    'build',
    'submission'
  ])
  if (
    value.schemaVersion !== 1 ||
    typeof value.quoteHandle !== 'string' ||
    !/^rhea-quote:[0-9A-Za-z:_-]{1,128}$/.test(value.quoteHandle) ||
    Object.keys(value).some(key => !allowed.has(key)) ||
    !isRecord(value.quoteRaw) ||
    !Number.isSafeInteger(value.receivedAt) ||
    (value.receivedAt as number) < 0 ||
    (value.expiresAt !== null &&
      (!Number.isSafeInteger(value.expiresAt) ||
        (value.expiresAt as number) <= (value.receivedAt as number)))
  ) {
    throw new Error('Stored RHEA Swap quote session metadata is invalid')
  }
  const request = parseStoredRequest(value.request)
  const privateSwapScope = parseStoredQuoteScope(value.privateSwapScope, request.fromChain)
  if (request.enableOmniTrade && privateSwapScope?.purpose !== 'wallet-swap')
    throw new Error('Invalid stored Omni Trade purpose')
  const referral = request.extensions?.referral
  const expectedReferral = rheaSwapQuoteReferral(privateSwapScope?.purpose, request)
  if (referral !== expectedReferral && referral !== NOIR_SWAP_REFERRAL) {
    throw new Error('Stored RHEA Swap referral does not match its route')
  }
  const quoteRaw = value.quoteRaw as SwapQuoteDataRaw
  normalizeQuote(request, quoteRaw, value.receivedAt as number)
  let build: RheaSwapQuoteSessionRecord['build']
  if (value.build !== undefined) {
    if (!isRecord(value.build)) throw new Error('Stored RHEA Swap build is invalid')
    const keys = Object.keys(value.build)
    const walletGasLimit = value.build.walletGasLimit
    if (
      keys.some(key => !['executionId', 'request', 'raw', 'walletGasLimit'].includes(key)) ||
      typeof value.build.executionId !== 'string' ||
      value.build.executionId.length === 0 ||
      value.build.executionId.length > 160 ||
      !isRecord(value.build.request) ||
      !isRecord(value.build.raw) ||
      (walletGasLimit !== undefined &&
        (typeof walletGasLimit !== 'string' ||
          !/^[1-9]\d{0,19}$/.test(walletGasLimit) ||
          BigInt(walletGasLimit) >= 2n ** 64n))
    ) {
      throw new Error('Stored RHEA Swap build metadata is invalid')
    }
    const buildRequest = parseStoredSwapBuildRequest(value.build.request)
    const buildRaw = value.build.raw as SwapBuildDataRaw
    normalizeBuild(buildRaw, value.build.executionId, buildRequest)
    build = Object.freeze({
      executionId: value.build.executionId,
      request: buildRequest,
      raw: buildRaw,
      ...(walletGasLimit === undefined ? {} : { walletGasLimit })
    })
  }
  let submission: RheaSwapQuoteSessionRecord['submission']
  if (value.submission !== undefined) {
    if (!build || !isRecord(value.submission)) {
      throw new Error('Stored RHEA Swap submission is invalid')
    }
    const keys = Object.keys(value.submission)
    const expected = [
      'sourceHash',
      'orderId',
      'router',
      'statusChainId',
      'reportRequest',
      'reportStatus'
    ]
    const recordId = readRheaSwapReportRecordId(value.submission.recordId)
    if (
      keys.some(
        key =>
          !expected.includes(key) &&
          key !== 'disposeAfterReport' &&
          key !== 'recordId' &&
          key !== 'zcashActivityKey'
      ) ||
      expected.some(key => !keys.includes(key)) ||
      (value.submission.recordId !== undefined && recordId !== value.submission.recordId) ||
      (value.submission.disposeAfterReport !== undefined &&
        typeof value.submission.disposeAfterReport !== 'boolean') ||
      (value.submission.orderId !== null && typeof value.submission.orderId !== 'string') ||
      (value.submission.statusChainId !== null &&
        typeof value.submission.statusChainId !== 'string') ||
      (value.submission.reportStatus !== 'pending' &&
        value.submission.reportStatus !== 'reported' &&
        value.submission.reportStatus !== 'failed')
    ) {
      throw new Error('Stored RHEA Swap submission metadata is invalid')
    }
    submission = Object.freeze({
      ...(value.submission.zcashActivityKey === undefined
        ? {}
        : {
            zcashActivityKey: readStoredString(
              value.submission.zcashActivityKey,
              'Stored Zcash activity key',
              2048
            )
          }),
      sourceHash: readStoredString(
        value.submission.sourceHash,
        'Stored RHEA Swap source hash',
        256
      ),
      orderId:
        value.submission.orderId === null
          ? null
          : readStoredString(value.submission.orderId, 'Stored RHEA Swap order ID', 256),
      router: readStoredString(value.submission.router, 'Stored RHEA Swap router', 128),
      statusChainId:
        value.submission.statusChainId === null
          ? null
          : readStoredString(
              value.submission.statusChainId,
              'Stored RHEA Swap status chain ID',
              32
            ),
      reportRequest: parseStoredReportRequest(value.submission.reportRequest),
      reportStatus: value.submission.reportStatus,
      ...(recordId === undefined ? {} : { recordId }),
      ...(value.submission.disposeAfterReport === undefined
        ? {}
        : { disposeAfterReport: value.submission.disposeAfterReport })
    })
  }
  return Object.freeze({
    schemaVersion: 1,
    quoteHandle: value.quoteHandle,
    request,
    ...(privateSwapScope === undefined ? {} : { privateSwapScope }),
    quoteRaw,
    receivedAt: value.receivedAt as number,
    expiresAt: value.expiresAt as number | null,
    ...(build === undefined ? {} : { build }),
    ...(submission === undefined ? {} : { submission })
  })
}

export class ChromeRheaSwapQuoteStore implements RheaSwapQuoteSessionStore {
  async get(quoteHandle: string): Promise<RheaSwapQuoteSessionRecord | null> {
    const key = this.key(quoteHandle)
    const stored = await chrome.storage.local.get(key)
    return stored[key] === undefined ? null : parseStoredRecord(stored[key])
  }

  async listUnreported(): Promise<readonly string[]> {
    const stored = await chrome.storage.local.get(null)
    const handles: string[] = []
    for (const [key, value] of Object.entries(stored)) {
      if (!key.startsWith(RECORD_PREFIX)) continue
      try {
        const record = parseStoredRecord(value)
        if (record.submission && record.submission.reportStatus !== 'reported') {
          handles.push(record.quoteHandle)
        }
      } catch (error) {
        console.error(error)
      }
    }
    return handles
  }

  async clear(): Promise<void> {
    const stored = await chrome.storage.local.get(null)
    const keys = Object.keys(stored).filter(key => key.startsWith(RECORD_PREFIX))
    if (keys.length > 0) await chrome.storage.local.remove(keys)
  }

  async put(record: RheaSwapQuoteSessionRecord): Promise<void> {
    const parsed = parseStoredRecord(record)
    const stored = await chrome.storage.local.get(null)
    const existing: Array<{ key: string; record: RheaSwapQuoteSessionRecord }> = []
    const corruptKeys: string[] = []
    for (const [key, value] of Object.entries(stored)) {
      if (!key.startsWith(RECORD_PREFIX) || key === this.key(parsed.quoteHandle)) continue
      try {
        existing.push({ key, record: parseStoredRecord(value) })
      } catch (error) {
        console.error(error)
        corruptKeys.push(key)
      }
    }
    if (corruptKeys.length > 0) await chrome.storage.local.remove(corruptKeys)
    existing.sort((left, right) => left.record.receivedAt - right.record.receivedAt)
    const removeCount = Math.max(0, existing.length - MAXIMUM_RECORDS + 1)
    if (removeCount > 0) {
      const protectedHandles = await pendingSwapQuoteHandles()
      const removable = existing.filter(
        item =>
          item.record.submission === undefined && !protectedHandles.has(item.record.quoteHandle)
      )
      if (removable.length < removeCount) {
        throw new Error('RHEA Swap recovery storage is full')
      }
      await chrome.storage.local.remove(removable.slice(0, removeCount).map(item => item.key))
    }
    await chrome.storage.local.set({ [this.key(parsed.quoteHandle)]: parsed })
  }

  async delete(quoteHandle: string): Promise<void> {
    await chrome.storage.local.remove(this.key(quoteHandle))
  }

  private key(quoteHandle: string): string {
    if (!/^rhea-quote:[0-9A-Za-z:_-]{1,128}$/.test(quoteHandle)) {
      throw new Error('Invalid RHEA Swap quote handle')
    }
    return `${RECORD_PREFIX}${encodeURIComponent(quoteHandle)}`
  }
}

export async function recoverRheaWithdrawActivity(
  graph: TransactionGraph,
  quotes: Pick<RheaSwapQuoteSessionStore, 'get'> = new ChromeRheaSwapQuoteStore(),
  repository: Pick<
    IndexedDbTransactionRepository,
    'backfillRheaWithdrawActivity'
  > = new IndexedDbTransactionRepository()
): Promise<TransactionGraph> {
  const { scope, id, intent, kind } = graph.root
  const binding = intent?.protocol
  if (
    kind !== 'transfer' ||
    binding?.provider !== 'rhea-cross-chain-dex' ||
    binding.balanceTransfer !== undefined ||
    binding.userAction !== 'transfer' ||
    !binding.origin.chainId.startsWith('eip155:') ||
    !binding.destination.chainId.startsWith('eip155:')
  ) {
    return graph
  }
  const isCrossChainWithdraw = binding.origin.chainId !== binding.destination.chainId
  if (
    isCrossChainWithdraw
      ? !binding.isCrossChain
      : binding.origin.assetId !== binding.destination.assetId
  ) {
    return graph
  }
  const sourceHash = graph.segments.find(
    segment =>
      segment.role === 'origin' &&
      segment.target.kind === 'onchain' &&
      segment.target.chainId === binding.origin.chainId
  )?.evidence?.transactionHash
  if (!sourceHash || !/^0x[0-9a-f]{64}$/i.test(sourceHash)) return graph
  const quote = await quotes.get(binding.quoteHandle)
  const quoteScope = quote?.privateSwapScope
  const expectedPurpose = isCrossChainWithdraw ? 'private-cross-chain-withdraw' : 'private-transfer'
  if (
    !quote ||
    quoteScope?.purpose !== expectedPurpose ||
    quoteScope.walletId !== scope.keyDomainId ||
    quoteScope.accountId !== scope.accountId ||
    quote.quoteHandle !== binding.quoteHandle ||
    quote.build?.executionId !== binding.executionId ||
    (quote.submission && quote.submission.sourceHash.toLowerCase() !== sourceHash.toLowerCase())
  ) {
    return graph
  }
  const { request } = quote
  if (
    request.confidentiality !== 'basic' ||
    request.fromChain !== binding.origin.protocolChainId ||
    request.toChain !== binding.destination.protocolChainId ||
    request.sender.toLowerCase() !== binding.sender.toLowerCase() ||
    request.sender.toLowerCase() !== intent?.sender?.address.toLowerCase() ||
    !sameQuotedAccount(request.recipient ?? '', binding.destination.recipient, request.toChain) ||
    request.amountIn !== binding.originAmountRaw ||
    (isCrossChainWithdraw
      ? !samePrivateWithdrawAsset(
          binding.origin.assetId,
          getPrivateWithdrawAsset(request.fromChain, request.tokenIn)?.id
        ) ||
        !samePrivateWithdrawAsset(
          binding.destination.assetId,
          getPrivateWithdrawAsset(request.toChain, request.tokenOut)?.id
        )
      : request.tokenIn.address.toLowerCase() !== request.tokenOut.address.toLowerCase() ||
        request.sender.toLowerCase() === binding.destination.recipient.toLowerCase())
  ) {
    return graph
  }
  return (
    (await writeLocalActivity(
      'backfillRheaWithdrawActivity',
      repository,
      scope,
      id,
      binding.quoteHandle,
      binding.executionId,
      sourceHash
    )) ?? graph
  )
}

async function ownsRheaOrderViewer(
  account: NonNullable<Awaited<ReturnType<typeof readInteractiveOneClickAccount>>>,
  originChainId: string,
  viewer: OneClickViewer
) {
  if (viewer.chainFamily === 'near') return account.owns(originChainId, viewer)
  if (viewer.chainFamily !== 'evm') return false
  for (const config of getEvmNetworkConfigs('mainnet')) {
    if (await account.owns(config.chainId, viewer)) return true
  }
  return false
}

async function readRheaOrderOwner(
  transactionId: string,
  resolvePrivateWithdrawViewer: ResolvePrivateWithdrawViewer,
  checkCache = false
) {
  const account = await readInteractiveOneClickAccount()
  if (!account) return null
  const { active, generationId } = account
  const id = parseTransactionId(transactionId)
  const graph = await new IndexedDbTransactionRepository().get(active, id)
  const binding = graph?.root.intent?.protocol
  if (
    !graph ||
    graph.root.id !== id ||
    graph.root.scope.keyDomainId !== active.keyDomainId ||
    graph.root.scope.accountId !== active.accountId ||
    (graph.root.status !== 'broadcast' && graph.root.status !== 'confirming') ||
    binding?.provider !== 'rhea-cross-chain-dex' ||
    (!binding.origin.chainId.startsWith('eip155:') && binding.origin.chainId !== 'near:mainnet')
  )
    return null
  const origins = graph.segments.filter(segment => segment.role === 'origin')
  const near = binding.origin.chainId === 'near:mainnet'
  const origin = origins[origins.length - 1]
  const hash = origin?.evidence?.transactionHash
  if (
    (near
      ? !origins.length ||
        origins.some(
          item =>
            item.target.kind !== 'onchain' ||
            item.target.chainId !== binding.origin.chainId ||
            !['broadcast', 'confirming', 'final'].includes(item.status)
        )
      : origins.length !== 1) ||
    origin.target.kind !== 'onchain' ||
    origin.target.chainId !== binding.origin.chainId ||
    !['broadcast', 'confirming', 'final'].includes(origin.status) ||
    !hash ||
    !(near ? /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(hash) : /^0x[0-9a-f]{64}$/i.test(hash))
  )
    return null
  const record = await new ChromeRheaSwapQuoteStore().get(binding.quoteHandle)
  if (!record?.build || !record.submission || !record.privateSwapScope) return null
  const { request, build, submission, privateSwapScope: scope } = record
  const sender = request.sender.toLowerCase()
  if (
    !isOneClickConfidentialRoute(
      request.confidentiality,
      request.extensions?.referral,
      record.quoteRaw.bestQuote.bridge
    ) ||
    scope.walletId !== active.keyDomainId ||
    scope.accountId !== active.accountId ||
    record.quoteHandle !== binding.quoteHandle ||
    build.executionId !== binding.executionId ||
    (near
      ? submission.sourceHash !== hash
      : submission.sourceHash.toLowerCase() !== hash.toLowerCase()) ||
    sender !== binding.sender.toLowerCase() ||
    sender !== graph.root.intent?.sender?.address.toLowerCase() ||
    request.fromChain !== binding.origin.protocolChainId ||
    (near
      ? request.fromChain !== 'near'
      : `eip155:${request.fromChain}` !== binding.origin.chainId) ||
    request.toChain !== binding.destination.protocolChainId ||
    (binding.destination.chainId.startsWith('eip155:')
      ? request.recipient?.toLowerCase() !== binding.destination.recipient.toLowerCase()
      : request.recipient !== binding.destination.recipient)
  )
    return null

  const { execution, deposit, router, amountIn, estimatedOut, order } = normalizeBuild(
    build.raw,
    build.executionId,
    build.request
  )
  if (near) {
    if (
      execution.kind !== 'near-transaction-batch' ||
      execution.chain !== 'near' ||
      execution.transactions.some(tx => tx.signerId !== undefined && tx.signerId !== sender) ||
      request.sender !== sender ||
      sender !== binding.sender ||
      sender !== graph.root.intent?.sender?.address ||
      router !== binding.router ||
      amountIn !== binding.originAmountRaw ||
      (request.swapType === 'EXACT_OUTPUT' ? estimatedOut : amountIn) !== request.amountIn ||
      !deposit ||
      deposit.depositMemo ||
      !/^[a-f0-9]{64}$/.test(deposit.depositAddress) ||
      order?.orderId !== submission.orderId ||
      deposit.depositAddress !== submission.orderId
    )
      return null
    const withdraw = isPrivateWithdrawPurpose(scope.purpose)
    const source = publicConfidentialRefundViewer('near', sender, scope.purpose)
    if (!source) return null
    const viewer = deposit.viewer ?? (withdraw ? undefined : source)
    if (!viewer) return null
    const owner = {
      network: 'mainnet' as const,
      walletId: scope.walletId,
      accountId: scope.accountId,
      viewer
    }
    if (checkCache && !(await needsOneClickOrderAuthorization(owner))) return null
    if (!(await account.owns(binding.origin.chainId, source))) return null
    if (withdraw) {
      if (
        binding.balanceTransfer !== 'withdraw' ||
        binding.refundDomain !== 'shield' ||
        (viewer.chainFamily === 'evm'
          ? viewer.signingMode !== 'public'
          : viewer.chainFamily !== 'near')
      )
        return null
      const expected = await resolvePrivateWithdrawViewer(scope)
      if (
        expected.chainFamily !== viewer.chainFamily ||
        expected.signingMode !== viewer.signingMode ||
        (viewer.chainFamily === 'evm'
          ? expected.walletAddress.toLowerCase() !== viewer.walletAddress.toLowerCase()
          : expected.walletAddress !== viewer.walletAddress) ||
        !(await ownsRheaOrderViewer(account, binding.origin.chainId, viewer))
      )
        return null
    } else if (
      binding.balanceTransfer !== undefined ||
      binding.refundDomain !== undefined ||
      viewer.chainFamily !== 'near' ||
      viewer.walletAddress !== sender ||
      !(await account.owns(binding.origin.chainId, viewer))
    )
      return null
    return {
      ...owner,
      generationId,
      chainId: binding.origin.chainId,
      quoteHandle: binding.quoteHandle,
      executionId: binding.executionId,
      hash,
      sender,
      orderId: submission.orderId,
      purpose: scope.purpose
    }
  }
  if (
    execution.kind !== 'evm-transaction' ||
    router !== binding.router ||
    amountIn !== binding.originAmountRaw ||
    (request.swapType === 'EXACT_OUTPUT' ? estimatedOut : amountIn) !== request.amountIn ||
    order?.orderId !== submission.orderId ||
    execution.chain !== request.fromChain ||
    execution.tx.from?.toLowerCase() !== sender ||
    execution.tx.to.toLowerCase() !== binding.sourceTarget.toLowerCase() ||
    !deposit ||
    deposit.depositMemo ||
    deposit.depositAddress !== submission.orderId ||
    !isAddress(deposit.depositAddress)
  )
    return null
  const { tx } = execution
  const reviewed = graph.root.intent?.evm?.unsignedTransaction
  if (
    reviewed &&
    (reviewed.to.toLowerCase() !== tx.to.toLowerCase() ||
      reviewed.value !== tx.value ||
      reviewed.input.toLowerCase() !== tx.data.toLowerCase())
  )
    return null
  if (
    tx.data === '0x'
      ? tx.to.toLowerCase() !== deposit.depositAddress.toLowerCase() || tx.value !== amountIn
      : tx.value !== '0' ||
        tx.data.toLowerCase() !==
          encodeFunctionData({
            abi: erc20Abi,
            functionName: 'transfer',
            args: [deposit.depositAddress, BigInt(amountIn)]
          })
  )
    return null

  const source = publicConfidentialRefundViewer(request.fromChain, sender, scope.purpose)
  const chainId = binding.origin.chainId
  if (!source) return null
  const withdraw = isPrivateWithdrawPurpose(scope.purpose)
  const viewer = deposit.viewer ?? (withdraw ? undefined : source)
  if (viewer?.chainFamily !== 'evm') return null
  const owner = {
    network: 'mainnet' as const,
    walletId: scope.walletId,
    accountId: scope.accountId,
    viewer
  }
  if (checkCache && !(await needsOneClickOrderAuthorization(owner))) return null
  if (!(await account.owns(chainId, source))) return null
  if (withdraw) {
    if (
      binding.balanceTransfer !== 'withdraw' ||
      binding.refundDomain !== 'shield' ||
      viewer.signingMode !== 'public'
    )
      return null
    const expected = await resolvePrivateWithdrawViewer(scope)
    if (
      expected.chainFamily !== viewer.chainFamily ||
      expected.signingMode !== viewer.signingMode ||
      expected.walletAddress.toLowerCase() !== viewer.walletAddress.toLowerCase() ||
      !(await account.owns(chainId, viewer))
    )
      return null
  } else if (
    binding.balanceTransfer !== undefined ||
    binding.refundDomain !== undefined ||
    viewer.signingMode !== source.signingMode ||
    viewer.walletAddress.toLowerCase() !== sender
  )
    return null
  return {
    ...owner,
    generationId,
    chainId,
    quoteHandle: binding.quoteHandle,
    executionId: binding.executionId,
    hash,
    sender,
    orderId: submission.orderId,
    purpose: scope.purpose
  }
}

export async function rheaOrderStatusAuthorization(
  transactionId: string,
  interactive: boolean,
  resolvePrivateWithdrawViewer: ResolvePrivateWithdrawViewer
): Promise<boolean> {
  const owner = await readRheaOrderOwner(transactionId, resolvePrivateWithdrawViewer, !interactive)
  if (!interactive) return owner !== null
  if (!owner) throw new Error('1Click order is unavailable')
  const validate = async () => {
    const current = await readRheaOrderOwner(transactionId, resolvePrivateWithdrawViewer)
    if (JSON.stringify(current) !== JSON.stringify(owner)) throw new Error('1Click order changed')
  }
  await authorizeOneClickOrderOwner(owner, await prepareOneClickOrderSigner(owner, validate))
  return false
}

let service: RheaSwapSessionCoordinator | null | undefined

export function getRheaSwapSessionCoordinator(
  resolvePrivateWithdrawViewer?: ResolvePrivateWithdrawViewer
): RheaSwapSessionCoordinator | null {
  if (service !== undefined) return service
  const accessTokens = getRheaAccessTokens()
  if (!accessTokens.swap) {
    service = null
    return service
  }
  const confidentialConfig = getConfidentialFundingNetworkConfig('mainnet')
  const client = new RheaSwapCatalogClient({
    baseUrl: RHEA_API_URL,
    accessTokens,
    timeoutMs: DEFAULT_REQUEST_TIMEOUT_MS,
    loadViewerChoice: loadConfidentialViewerChoice,
    ...(confidentialConfig
      ? {
          oneClick: new OneClickSwapProvider(
            new ConfidentialFundingApi(
              confidentialConfig,
              async () => {
                throw new Error('NEAR contract view is unavailable')
              },
              accessTokens
            ),
            queryOneClickOrderStatus,
            () => backgroundSwapTokenCatalog.refresh().catch(() => []),
            resolveZcashOneClickViewer,
            resolvePrivateWithdrawViewer
          )
        }
      : {})
  })
  service = new RheaSwapSessionCoordinator(client, new ChromeRheaSwapQuoteStore(), {
    loadViewerChoice: loadConfidentialViewerChoice
  })
  return service
}

const EMPTY_SOURCE_CATALOG: readonly RheaSwapToken[] = Object.freeze([])

export function getCachedBackgroundRheaSwapTokens(): readonly RheaSwapToken[] {
  return service?.catalog.getCachedSourceTokens() ?? EMPTY_SOURCE_CATALOG
}

export async function readBackgroundRheaSwapCatalog(
  input: Parameters<RheaSwapSessionCoordinator['catalog']['listTokens']>[0]
) {
  const service = getRheaSwapSessionCoordinator()
  if (!service) throw new Error('RHEA Swap is unavailable')
  return service.catalog.listTokens(input)
}

export async function recordRheaSwapGraphBroadcast(graph: TransactionGraph): Promise<void> {
  const binding = graph.root.intent?.protocol
  if (!binding || binding.provider !== 'rhea-cross-chain-dex') return
  const origin = graph.segments.find(segment => segment.role === 'origin')
  const sourceHash = origin?.evidence?.transactionHash
  if (!origin || origin.status !== 'broadcast' || !sourceHash) {
    throw new Error('RHEA Swap source transaction evidence is incomplete')
  }
  const rheaSwapSessions = getRheaSwapSessionCoordinator()
  if (!rheaSwapSessions) throw new Error('RHEA Swap is unavailable')
  await chrome.alarms.create(RHEA_SWAP_TRANSACTION_MONITOR_ALARM, { delayInMinutes: 0.1 })
  try {
    await rheaSwapSessions.recordTransactionSubmission(binding.quoteHandle, sourceHash)
    console.info('[RHEA Swap Monitor] Source submission recorded', {
      quoteHandle: binding.quoteHandle,
      transactionId: graph.root.id
    })
  } finally {
    await chrome.alarms.create(RHEA_SWAP_TRANSACTION_MONITOR_ALARM, { delayInMinutes: 0.1 })
  }
}
