import { DEFAULT_NETWORK } from '@/infrastructure/chains/runtime-network'
import type { ChainEndpointSettings } from '@/core/chains/chain-endpoint-settings'
import { getZcashChainId, parseChainId } from '@/core/chains/registry'
import { ZEC_ZCASH_ASSET } from '@/config/intents'
import { SOLANA_USDC_MINT } from '@/core/chains/solana'
import { resolveSolanaRuntimeNetworkConfig } from '@/core/chains/solana-near-runtime-config'
import { parseKeyDomainId } from '@/core/keyring/domain'
import type { SwapToken } from '@/core/chains/swap-token-catalog'
import type { TaskFundingAsset, TaskLegTokenAccount } from '@/services/task'
import { createJupiterSwapClient, WRAPPED_SOL_MINT } from '@/services/task/jupiter-swap'
import { createJupiterTokenInfoReader } from '@/services/task/jupiter-tokens'
import { createConfiguredSolanaRpcClient } from '@/infrastructure/chains/solana'
import { deriveSolanaAssociatedTokenAccount } from '@/infrastructure/chains/solana/solana-transaction-builder'
import { SOLANA_TOKEN_PROGRAMS } from '@/infrastructure/chains/solana/solana-rpc-types'
import { solanaTransactionNetworkAdapter } from '@/infrastructure/chains/solana/solana-transaction-network-adapter'
import { getTrustedChainAdapter } from '../chains/index'
import { EvmMultichainSigningClient } from '@/infrastructure/keyring/multichain/evm-signing-client'
import { SolanaMultichainSigningClient } from '@/infrastructure/keyring/multichain/solana-signing-client'
import { IndexedDbStorageV2Repository } from '@/infrastructure/persistence/repositories'
import { request } from '@/lib/fetch'
import { getOwnExtensionSenderContext } from '@/lib/runtime-sender'
import {
  resolvePersistedTaskPauseAfterMs,
  SETTINGS_STORAGE_KEY
} from '@/infrastructure/persistence/wallet-settings-storage'
import type {
  ConfidentialFundingCoordinator,
  PrepareConfidentialFundingInput
} from '../confidential/confidential-funding-coordinator'
import { credentialSession } from '../wallet/credential-session'
import { createEvmJsonRpcReader, EVM_NODE_TIMEOUT_MS } from '@noir-wallet/bsc-trade'
import type { TaskFundingEvmPort } from './task-funding-evm'
import { TaskPeaService } from './task-pea'
import { readActiveWorkbenchAccount } from '../dapp/workbench/workbench-account'
import {
  type TaskFundingZcashPort,
  ChromeTaskFundingLoopStore,
  TaskFundingLoopService,
  type CreateTaskFundingReviewInput,
  type TaskFundingShieldPort
} from './task-funding-loop'

export const TASK_FUNDING_LOOP_ALARM = 'task-funding-loop'
const NATIVE_SOL_PROTOCOL_ASSET = 'nep141:sol.omft.near'
const BSC_CHAIN_ID = 'eip155:56'
const NATIVE_BNB_PROTOCOL_ASSET = 'nep141:bnb.omdep.near'
// Arrival and fee records read balances at past blocks; this node keeps far more history than the
// wallet's default BSC endpoint, which forgets balances after about a hundred blocks.

/** How late a task step may run before its task pauses, as the user set it. */
export async function readTaskPauseAfterMs(): Promise<number> {
  const settings = await chrome.storage.local.get(SETTINGS_STORAGE_KEY)
  return resolvePersistedTaskPauseAfterMs(settings[SETTINGS_STORAGE_KEY])
}

function resolveBnbAsset(tokens: readonly SwapToken[]): TaskFundingAsset | null {
  const token = tokens.find(
    candidate =>
      candidate.assetId === NATIVE_BNB_PROTOCOL_ASSET &&
      candidate.blockchain.trim().toLowerCase() === 'bsc' &&
      !candidate.contractAddress
  )
  return token?.decimals === 18
    ? Object.freeze({
        assetId: `${BSC_CHAIN_ID}/slip44:714`,
        protocolAssetId: token.assetId,
        chainName: token.blockchain,
        symbol: 'BNB',
        decimals: 18,
        mint: null
      })
    : null
}

// Shield ZEC on Zcash, which a BSC task can be funded from and returned to.
function resolveShieldZecAsset(tokens: readonly SwapToken[]): TaskFundingAsset | null {
  const token = tokens.find(
    candidate =>
      candidate.assetId === ZEC_ZCASH_ASSET &&
      ['zec', 'zcash'].includes(candidate.blockchain.trim().toLowerCase()) &&
      !candidate.contractAddress
  )
  return token?.decimals === 8
    ? Object.freeze({
        assetId: `${getZcashChainId(DEFAULT_NETWORK)}/slip44:133`,
        protocolAssetId: token.assetId,
        chainName: token.blockchain,
        symbol: 'ZEC',
        decimals: 8,
        mint: null
      })
    : null
}

function evmCalldataHex(content: Readonly<{ encoding: string; value: string }>): string {
  if (content.encoding !== 'hex') throw new Error('Task leg calldata is unavailable')
  const value = content.value.toLowerCase()
  return value.startsWith('0x') ? value : `0x${value}`
}

function createBscTaskPort(
  evmSigner: EvmMultichainSigningClient,
  readProtocolTokens: () => Promise<readonly SwapToken[]>
): TaskFundingEvmPort {
  const chainId = parseChainId(BSC_CHAIN_ID).id
  return {
    chainId: BSC_CHAIN_ID,
    nativeAsset: async () => resolveBnbAsset(await readProtocolTokens()),
    shieldZecAsset: async () => resolveShieldZecAsset(await readProtocolTokens()),
    ...createEvmJsonRpcReader({
      rpcUrls: __BSC_TASK_RPC_URLS__,
      fetchImpl: (url, init) =>
        request(url, {
          ...init,
          responseType: 'response',
          acceptHttpErrors: true,
          timeoutMs: EVM_NODE_TIMEOUT_MS
        })
    }),
    sign: async input => {
      const keyDomainId = parseKeyDomainId(input.scope.keyDomainId)
      const { transaction } = input
      const prepared = await evmSigner.prepare(keyDomainId, {
        kind: 'pea-evm-transaction',
        chainId,
        addressIndex: input.scope.accountIndex,
        appId: input.appId,
        transaction: {
          type: 'legacy',
          chainId: BSC_CHAIN_ID.slice('eip155:'.length),
          nonce: String(transaction.nonce),
          gasPrice: transaction.gasPrice,
          gasLimit: transaction.gasLimit,
          to: transaction.to,
          value: transaction.value,
          input: transaction.input
        }
      })
      let confirmAttempted = false
      try {
        const summary = prepared.summary
        if (summary.schema !== 'evm.transaction.v1' || summary.chainId !== BSC_CHAIN_ID) {
          throw new Error('Task leg transaction summary is unavailable')
        }
        input.check({
          from: summary.fields.from,
          to: summary.fields.to,
          nonce: summary.fields.nonce,
          valueWei: summary.fields.valueWei,
          gasLimit: summary.fields.gasLimit,
          gasPriceWei: summary.fields.gasPriceWei,
          calldataByteLength: summary.fields.calldata.byteLength,
          calldata: evmCalldataHex(summary.fields.calldata)
        })
        confirmAttempted = true
        const signed = await evmSigner.confirm(keyDomainId, prepared.commandId)
        if (
          signed.kind !== 'signed-payload' ||
          signed.payload.encoding !== 'hex' ||
          typeof signed.payload.value !== 'string' ||
          signed.transactionId === undefined
        ) {
          throw new Error('EVM signer returned an invalid transaction result')
        }
        return Object.freeze({
          signedTransaction: signed.payload.value.toLowerCase(),
          hash: signed.transactionId.toLowerCase()
        })
      } finally {
        if (!confirmAttempted) {
          await evmSigner.cancel(keyDomainId, prepared.commandId).catch(() => {})
        }
      }
    }
  }
}

function resolveTaskFundingAsset(
  tokens: readonly SwapToken[],
  chainId: string,
  kind: 'sol' | 'usdc'
): TaskFundingAsset | null {
  const solanaTokens = tokens.filter(token => token.blockchain.trim().toLowerCase() === 'sol')
  if (kind === 'sol') {
    const token = solanaTokens.find(
      candidate => candidate.assetId === NATIVE_SOL_PROTOCOL_ASSET && !candidate.contractAddress
    )
    return token?.decimals === 9
      ? Object.freeze({
          assetId: `${chainId}/slip44:501`,
          protocolAssetId: token.assetId,
          chainName: token.blockchain,
          symbol: 'SOL',
          decimals: 9,
          mint: null
        })
      : null
  }
  const token = solanaTokens.find(candidate => candidate.contractAddress === SOLANA_USDC_MINT)
  return token
    ? Object.freeze({
        assetId: `${chainId}/token:${SOLANA_USDC_MINT}`,
        protocolAssetId: token.assetId,
        chainName: token.blockchain,
        symbol: token.symbol.slice(0, 32),
        decimals: token.decimals,
        mint: SOLANA_USDC_MINT
      })
    : null
}

export function createBackgroundTaskFundingLoopService(
  deps: Readonly<{
    endpointSettings?: ChainEndpointSettings
    getShield: () => ConfidentialFundingCoordinator | null
    // Every token the deposit service takes, on every chain; loaded if this background has not yet.
    readProtocolTokens: () => Promise<readonly SwapToken[]>
    refreshProtocolAssets: (force: boolean) => Promise<void>
    // The active account's Zcash funds, for tasks funded from Zcash.
    zcash?: TaskFundingZcashPort
  }>
): TaskFundingLoopService {
  const network = resolveSolanaRuntimeNetworkConfig(DEFAULT_NETWORK, deps.endpointSettings)
  const solanaChainId = parseChainId(network.chainId).id
  const storage = new IndexedDbStorageV2Repository()
  const rpc = createConfiguredSolanaRpcClient({ chainId: network.chainId, rpcUrl: network.rpcUrl })
  const solanaSigner = new SolanaMultichainSigningClient({ credentials: credentialSession, rpc })
  const evmSigner = new EvmMultichainSigningClient({ credentials: credentialSession })
  const tasks = new TaskPeaService({
    deriver: {
      deriveEvmTaskPeas: (keyDomainId, addressIndex, appIds) =>
        evmSigner.deriveTaskPeas(keyDomainId, addressIndex, appIds),
      deriveSolanaTaskPeas: (keyDomainId, accountIndex, appIds) =>
        solanaSigner.deriveTaskPeas(keyDomainId, accountIndex, appIds)
    }
  })
  const readProtocolTokens = () =>
    deps.readProtocolTokens().catch((): readonly SwapToken[] => Object.freeze([]))
  const requireShield = () => {
    const shield = deps.getShield()
    if (!shield) throw new Error('Shield is unavailable in this network')
    return shield
  }
  // The coordinator checks each asset against the deposit service's list, which a restarted
  // background lacks until it is read, and is rebuilt when that catalog changes.
  const currentShield = async (input: PrepareConfidentialFundingInput) => {
    await readProtocolTokens()
    if (!requireShield().hasCurrentFundingAssets(input)) await deps.refreshProtocolAssets(true)
    return requireShield()
  }
  const shield: TaskFundingShieldPort = {
    refreshBalances: (scope, authorize) => requireShield().refreshBalances(scope, authorize),
    preview: async input => (await currentShield(input)).preview(input),
    prepare: async input => (await currentShield(input)).prepare(input),
    confirm: (planId, fingerprint) => requireShield().confirm(planId, fingerprint),
    getPlan: planId => requireShield().getPlan(planId),
    cancel: planId => requireShield().cancel(planId),
    createExternalDeposit: async input => {
      await readProtocolTokens()
      if (!requireShield().hasExternalDepositAsset(input.source)) {
        await deps.refreshProtocolAssets(true)
      }
      return requireShield().createExternalDeposit(input)
    },
    refreshExternalDeposit: (depositId, force) =>
      requireShield().refreshExternalDeposit(depositId, force)
  }
  const tokenAccounts = async (owner: string): Promise<readonly TaskLegTokenAccount[]> => {
    const [legacy, token2022] = await Promise.all([
      rpc.getTokenAccountsByOwner(owner, 'legacy'),
      rpc.getTokenAccountsByOwner(owner, 'token2022')
    ])
    return Object.freeze(
      [...legacy.accounts, ...token2022.accounts].map(account =>
        Object.freeze({
          address: account.accountAddress,
          mint: account.mint,
          program: account.program,
          amountRaw: account.amountRaw,
          decimals: account.decimals,
          isNative: account.isNative,
          state: account.state
        })
      )
    )
  }
  return new TaskFundingLoopService({
    store: new ChromeTaskFundingLoopStore(),
    loadContext: async () => {
      if (!(await credentialSession.hasUnlockSession())) {
        throw new Error('Unlock Noir Wallet to continue the task')
      }
      // Task legs derive from keys inside the wallet, so hardware accounts cannot fund them. The
      // service checks each task against the chains the account has enabled.
      const account = await readActiveWorkbenchAccount(storage, network.chainId)
      if (!account) throw new Error('Select a recovery phrase account with BSC or Solana enabled')
      return Object.freeze({ scope: account.scope, solanaChainId, families: account.families })
    },
    resolveAsset: async kind =>
      resolveTaskFundingAsset(await readProtocolTokens(), solanaChainId, kind),
    shield,
    chain: {
      getBalance: address => rpc.getBalance(address),
      getTokenAccounts: tokenAccounts,
      getLatestBlockhash: () => rpc.getLatestBlockhash(),
      getBlockHeight: () => rpc.getBlockHeight(),
      getSignatureStatus: signature =>
        getTrustedChainAdapter({ family: 'solana', capability: 'monitor' }).monitor.getStatus(
          rpc,
          signature
        ),
      getTransactionSummary: (signature, owner) => rpc.getTransactionSummary(signature, owner),
      broadcast: transaction =>
        solanaTransactionNetworkAdapter.submitSignedTransaction(rpc, transaction),
      ownTokenAccounts: owner => [
        deriveSolanaAssociatedTokenAccount(
          owner,
          WRAPPED_SOL_MINT,
          SOLANA_TOKEN_PROGRAMS.legacy.programId
        ),
        deriveSolanaAssociatedTokenAccount(
          owner,
          WRAPPED_SOL_MINT,
          SOLANA_TOKEN_PROGRAMS.token2022.programId
        )
      ]
    },
    signer: {
      sign: async input => {
        const keyDomainId = parseKeyDomainId(input.scope.keyDomainId)
        const prepared = await solanaSigner.preparePeaTransaction(keyDomainId, {
          kind: 'pea-solana-transaction',
          chainId: parseChainId(input.chainId).id,
          accountIndex: input.scope.accountIndex,
          appId: input.appId,
          transaction: input.transaction
        })
        let confirmAttempted = false
        try {
          if (prepared.summary.schema !== 'solana.transaction.v1') {
            throw new Error('Task leg transaction summary is unavailable')
          }
          input.check(prepared.summary)
          confirmAttempted = true
          const signed = await solanaSigner.confirm(keyDomainId, prepared.commandId)
          if (
            signed.kind !== 'signed-payload' ||
            signed.payload.encoding !== 'base64' ||
            signed.transactionId === undefined
          ) {
            throw new Error('Solana signer returned an invalid transaction result')
          }
          return Object.freeze({
            signedTransaction: signed.payload.value,
            signature: signed.transactionId
          })
        } finally {
          if (!confirmAttempted) {
            await solanaSigner.cancel(keyDomainId, prepared.commandId).catch(() => {})
          }
        }
      }
    },
    evm: createBscTaskPort(evmSigner, readProtocolTokens),
    ...(deps.zcash ? { zcash: deps.zcash } : {}),
    swap: createJupiterSwapClient(),
    tokenInfo: createJupiterTokenInfoReader(),
    tasks,
    scheduleTick: async at => {
      await chrome.alarms.create(TASK_FUNDING_LOOP_ALARM, {
        when: Math.max(at, Date.now() + 1_000)
      })
    },
    readPauseAfterMs: readTaskPauseAfterMs,
    wait: ms => new Promise(resolve => setTimeout(resolve, ms))
  })
}

const TASK_FUNDING_MESSAGES = new Set([
  'TASK_FUNDING_LIST',
  'TASK_FUNDING_GET',
  'TASK_FUNDING_CREATE_REVIEW',
  'TASK_FUNDING_APPROVE',
  'TASK_FUNDING_DISCARD',
  'TASK_FUNDING_START_WORK',
  'TASK_FUNDING_END',
  'TASK_FUNDING_CONTINUE',
  'TASK_FUNDING_RETRY_LEG',
  'TASK_FUNDING_TICK',
  'TASK_FUNDING_WALLETS'
])

/**
 * Routes task funding messages from the wallet's own pages. Returns false for other messages so
 * the caller keeps dispatching.
 */
export function routeTaskFundingMessage(
  message: Readonly<Record<string, unknown>> & { readonly type: string },
  sender: chrome.runtime.MessageSender,
  sendResponse: (response: unknown) => void,
  getService: () => TaskFundingLoopService | null
): boolean {
  if (!TASK_FUNDING_MESSAGES.has(message.type)) return false
  if (getOwnExtensionSenderContext(sender, chrome.runtime.id) !== 'extension-page') {
    sendResponse({ error: 'Unauthorized task funding request' })
    return true
  }
  const service = getService()
  if (!service) {
    sendResponse({ error: 'Task funding is unavailable in this build' })
    return true
  }
  const loopId = String(message.loopId ?? '')
  const run = (): Promise<unknown> => {
    switch (message.type) {
      case 'TASK_FUNDING_LIST':
        return service.list()
      case 'TASK_FUNDING_GET':
        return service.get(loopId)
      case 'TASK_FUNDING_CREATE_REVIEW':
        return service.createReview(message.request as CreateTaskFundingReviewInput)
      case 'TASK_FUNDING_APPROVE':
        return service.approve(loopId, String(message.reviewFingerprint ?? ''))
      case 'TASK_FUNDING_DISCARD':
        return service.discard(loopId).then(() => true)
      case 'TASK_FUNDING_START_WORK':
        return service.startWork(loopId, Number(message.shareBps))
      case 'TASK_FUNDING_END':
        return service.endTask(loopId)
      case 'TASK_FUNDING_CONTINUE':
        return service.continueTask(loopId)
      case 'TASK_FUNDING_RETRY_LEG':
        return service.returnLegs(loopId, [Number(message.legIndex)])
      case 'TASK_FUNDING_WALLETS':
        return service.wallets()
      default:
        return service.tick().then(() => service.list())
    }
  }
  void run()
    .then(result => sendResponse({ result }))
    .catch(error => {
      console.warn('[Task Funding] Request failed', {
        operation: message.type,
        errorName: error instanceof Error ? error.name : 'UnknownError'
      })
      sendResponse({ error: error instanceof Error ? error.message : 'Task funding failed' })
    })
  return true
}
