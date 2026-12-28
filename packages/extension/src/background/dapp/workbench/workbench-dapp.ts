import { UI_CONFIG } from '@/config/extension'
import { DEFAULT_NETWORK } from '@/infrastructure/chains/runtime-network'
import { isDevelopmentBuild } from '@/config/build-channel'
import type { ChainEndpointSettings } from '@/core/chains/chain-endpoint-settings'
import { parseChainId } from '@/core/chains/registry'
import { resolveSolanaRuntimeNetworkConfig } from '@/core/chains/solana-near-runtime-config'
import { Caip25ProviderError } from '@/core/dapp/caip25'
import { createConfiguredSolanaRpcClient } from '@/infrastructure/chains/solana'
import { deriveSolanaAssociatedTokenAccount } from '@/infrastructure/chains/solana/solana-transaction-builder'
import { SOLANA_TOKEN_PROGRAMS } from '@/infrastructure/chains/solana/solana-rpc-types'
import { EvmMultichainSigningClient } from '@/infrastructure/keyring/multichain/evm-signing-client'
import { SolanaMultichainSigningClient } from '@/infrastructure/keyring/multichain/solana-signing-client'
import { IndexedDbStorageV2Repository } from '@/infrastructure/persistence/repositories'

import { credentialLifecycle } from '../../wallet/credential-lifecycle'
import { credentialSession, readAutoLockMs } from '../../wallet/credential-session'
import { dappHandler } from '../dapp-handler'
import { readTaskPauseAfterMs } from '../../task/task-funding'
import { ChromeTaskPeaStore, TaskPeaService } from '../../task/task-pea'
import { TaskPeaSigningService } from '../../task/task-pea-signing'
import { readActiveWorkbenchAccount } from './workbench-account'
import { ChromeWorkbenchConnectionStore } from './workbench-connections'
import {
  WORKBENCH_ACCOUNT_UNAVAILABLE,
  WorkbenchDAppHandler,
  type WorkbenchTaskFunding
} from './workbench-dapp-handler'

type TokenProgramId =
  | typeof SOLANA_TOKEN_PROGRAMS.legacy.programId
  | typeof SOLANA_TOKEN_PROGRAMS.token2022.programId

function isTokenProgramId(value: string): value is TokenProgramId {
  return (
    value === SOLANA_TOKEN_PROGRAMS.legacy.programId ||
    value === SOLANA_TOKEN_PROGRAMS.token2022.programId
  )
}

export function createBackgroundWorkbenchDAppHandler(
  endpointSettings: ChainEndpointSettings | undefined,
  getFunding: () => WorkbenchTaskFunding | null,
  promptUnlock: () => Promise<void>,
  solanaTasksEnabled: boolean
): WorkbenchDAppHandler {
  const network = resolveSolanaRuntimeNetworkConfig(DEFAULT_NETWORK, endpointSettings)
  const solanaChainId = parseChainId(network.chainId).id
  const storageRepository = new IndexedDbStorageV2Repository()
  const rpc = createConfiguredSolanaRpcClient({ chainId: network.chainId, rpcUrl: network.rpcUrl })
  const solanaSigner = new SolanaMultichainSigningClient({ credentials: credentialSession, rpc })
  const evmSigner = new EvmMultichainSigningClient({ credentials: credentialSession })
  const taskStore = new ChromeTaskPeaStore()
  const tasks = new TaskPeaService({
    store: taskStore,
    deriver: {
      deriveEvmTaskPeas: (keyDomainId, addressIndex, appIds) =>
        evmSigner.deriveTaskPeas(keyDomainId, addressIndex, appIds),
      deriveSolanaTaskPeas: (keyDomainId, accountIndex, appIds) =>
        solanaSigner.deriveTaskPeas(keyDomainId, accountIndex, appIds)
    }
  })
  const signing = new TaskPeaSigningService({
    signer: {
      preparePeaTransaction: (keyDomainId, payload, signal) =>
        solanaSigner.preparePeaTransaction(keyDomainId, payload, signal),
      preparePeaMessage: (keyDomainId, payload, signal) =>
        solanaSigner.preparePeaMessage(keyDomainId, payload, signal),
      confirm: (keyDomainId, commandId, signal, origin) =>
        solanaSigner.confirm(keyDomainId, commandId, signal, origin),
      cancel: (keyDomainId, commandId) => solanaSigner.cancel(keyDomainId, commandId)
    },
    approveTransaction: (origin, prepared) =>
      dappHandler.requestExternalApproval(origin, 'solanaTransaction', {
        chainName: network.displayName,
        review: {
          chainId: prepared.chainId,
          operation: prepared.operation,
          summary: prepared.summary,
          payloadFingerprint: prepared.payloadFingerprint,
          expiresAt: prepared.expiresAt
        }
      }),
    associatedTokenAccount: (owner, mint, tokenProgram) => {
      if (!isTokenProgramId(tokenProgram)) throw new Error('Unsupported Solana token program')
      return deriveSolanaAssociatedTokenAccount(owner, mint, tokenProgram)
    }
  })
  const readAccount = () => readActiveWorkbenchAccount(storageRepository, network.chainId)
  return new WorkbenchDAppHandler({
    tasks,
    solanaTasksEnabled,
    signing,
    ensureUnlocked: async () => {
      if (!(await credentialSession.hasUnlockSession())) await promptUnlock()
    },
    loadContext: async () => {
      if (!(await credentialSession.hasUnlockSession())) {
        throw new Caip25ProviderError(4100, 'Unlock Noir Wallet before using the workbench.')
      }
      const account = await readAccount()
      if (!account) throw new Caip25ProviderError(4100, WORKBENCH_ACCOUNT_UNAVAILABLE)
      return Object.freeze({
        scope: account.scope,
        solanaChainId,
        solanaChainName: network.displayName
      })
    },
    readAccount,
    isUnlocked: () => credentialSession.hasUnlockSession(),
    readAutoLockMs,
    readPauseAfterMs: readTaskPauseAfterMs,
    walletVersion: isDevelopmentBuild() ? chrome.runtime.getManifest().version_name : undefined,
    wasSearched: scope => taskStore.wasSearched(scope),
    connections: new ChromeWorkbenchConnectionStore(),
    approveConnection: async (origin, data) =>
      (await dappHandler.requestExternalApproval(origin, 'workbenchConnect', data)).approved,
    approveAuthorization: async (origin, data) =>
      (await dappHandler.requestExternalApproval(origin, 'taskAuthorization', data)).approved,
    funding: getFunding,
    approveFunding: async (origin, data) =>
      (await dappHandler.requestExternalApproval(origin, 'taskFunding', data)).approved,
    approveKeyExport: async (origin, data, submit) =>
      (
        await dappHandler.requestExternalApproval(origin, 'taskKeyExport', data, {
          onSubmit: submit
        })
      ).approved,
    openShieldDeposit: async assetId => {
      const route = `/shield?${new URLSearchParams({ assetId, provider: 'near-confidential' })}`
      await chrome.windows.create({
        url: chrome.runtime.getURL(`index.html#${route}`),
        type: 'popup',
        width: UI_CONFIG.DAPP_WINDOW.WIDTH,
        height: UI_CONFIG.DAPP_WINDOW.HEIGHT,
        focused: true
      })
    },
    exportTaskKeys: async ({ scope, ...input }) =>
      credentialLifecycle.exportTaskKeys({
        ...input,
        keyDomainId: scope.keyDomainId,
        accountId: scope.accountId,
        network: scope.network,
        binding: await credentialSession.getCredentialBinding(scope.keyDomainId)
      }),
    readSolanaLegHoldings: async address => {
      const [lamports, legacyTokens, token2022Tokens] = await Promise.all([
        rpc.getBalance(address),
        rpc.getTokenAccountsByOwner(address, 'legacy'),
        rpc.getTokenAccountsByOwner(address, 'token2022')
      ])
      return Object.freeze({
        lamports,
        tokens: Object.freeze(
          [...legacyTokens.accounts, ...token2022Tokens.accounts]
            .filter(account => !account.isNative)
            .map(account =>
              Object.freeze({
                mint: account.mint,
                amountRaw: account.amountRaw,
                decimals: account.decimals
              })
            )
        )
      })
    },
    isSolanaLegEmpty: async address => {
      const [balance, legacyTokens, token2022Tokens] = await Promise.all([
        rpc.getBalance(address),
        rpc.getTokenAccountsByOwner(address, 'legacy'),
        rpc.getTokenAccountsByOwner(address, 'token2022')
      ])
      return (
        balance === '0' &&
        legacyTokens.accounts.length === 0 &&
        token2022Tokens.accounts.length === 0
      )
    }
  })
}
