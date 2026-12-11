import { getBitcoinChainId, getZcashChainId } from '@/core/chains/registry'
import {
  resolveNearRuntimeNetworkConfig,
  resolveSolanaRuntimeNetworkConfig
} from '@/core/chains/solana-near-runtime-config'
import { BitcoinProviderError, type BitcoinDAppRuntimeMethod } from '@/core/dapp/bitcoin-provider'
import { caip25SessionAllowsMethod } from '@/core/dapp/caip25'
import { dappManager } from '@/core/dapp/dapp-manager'
import { Eip1193ProviderError, type EvmDAppRuntimeMethod } from '@/core/dapp/eip1193'
import {
  NativeTransferProviderError,
  type NearDAppRuntimeMethod,
  type SolanaDAppRuntimeMethod
} from '@/core/dapp/native-transfer-provider'
import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import type { BackgroundBitcoinDAppHandler } from '../bitcoin/bitcoin-dapp-handler'
import type { EvmDAppOriginRuntime } from '../evm/evm-dapp-origin-runtime'
import type { BackgroundMultichainSessionDAppHandlerOptions } from '../connections/multichain-session-dapp-handler'
import type { BackgroundNearDAppHandler } from '../near/near-dapp-handler'
import type { BackgroundSolanaDAppHandler } from '../solana/solana-dapp-handler'

type Dispatch = BackgroundMultichainSessionDAppHandlerOptions['dispatch']

interface ChainRuntime {
  readonly evm: EvmDAppOriginRuntime
  readonly bitcoin: BackgroundBitcoinDAppHandler
  readonly solana: BackgroundSolanaDAppHandler | null
  readonly near: BackgroundNearDAppHandler | null
  notifySessionChanged(origin: string): Promise<void> | undefined
  disconnectZcash(origin: string): Promise<boolean>
  requestZcash(
    request: Parameters<Dispatch>[1],
    origin: string,
    tab: Parameters<Dispatch>[3]
  ): Promise<unknown>
}

const CAIP25_CONNECTION_METHODS = new Set([
  'zcash_requestAccounts',
  'zcash_disconnect',
  'eth_requestAccounts',
  'wallet_requestPermissions',
  'wallet_revokePermissions',
  'wallet_switchEthereumChain',
  'wallet_addEthereumChain',
  'connect',
  'requestAccounts',
  'disconnect',
  'switchNetwork',
  'switchChain'
])

export function createDAppChainRouter(runtime: ChainRuntime): Dispatch {
  async function assertCaip25MethodPermission(
    family: Parameters<Dispatch>[0],
    method: string,
    origin: string,
    activeEvmChainId?: string
  ): Promise<void> {
    if (CAIP25_CONNECTION_METHODS.has(method)) return
    const chainId =
      family === 'zcash'
        ? getZcashChainId(DEFAULT_NETWORK)
        : family === 'evm'
          ? (activeEvmChainId ?? (await runtime.evm.get(origin)).getCaip2ChainId())
          : family === 'bitcoin'
            ? getBitcoinChainId(DEFAULT_NETWORK)
            : family === 'solana'
              ? resolveSolanaRuntimeNetworkConfig(DEFAULT_NETWORK).chainId
              : resolveNearRuntimeNetworkConfig(DEFAULT_NETWORK).chainId
    const session = await dappManager.getCaip25Session(origin)
    const scope = session?.scopes.find(candidate => candidate.chainId === chainId)
    if (!scope || caip25SessionAllowsMethod(session, chainId, method)) return
    const message = `${method} is not authorized for CAIP-25 scope ${chainId}.`
    if (family === 'evm') throw new Eip1193ProviderError(4100, message)
    if (family === 'bitcoin') throw new BitcoinProviderError(4100, message)
    if (family === 'solana' || family === 'near') {
      throw new NativeTransferProviderError(4100, message)
    }
    throw new Error(message)
  }

  return async (chainId, request, origin, tabInfo, expectedChainId) => {
    if (chainId === 'evm') {
      const result = await runtime.evm.request(
        {
          method: request.method as EvmDAppRuntimeMethod,
          ...(request.params === undefined ? {} : { params: request.params })
        },
        origin,
        tabInfo,
        async activeChainId => {
          if (expectedChainId && expectedChainId !== activeChainId) {
            throw new Eip1193ProviderError(
              4901,
              'The site network changed. Review the request again.'
            )
          }
          await assertCaip25MethodPermission(chainId, request.method, origin, activeChainId)
        }
      )
      if (
        request.method === 'eth_requestAccounts' ||
        request.method === 'wallet_requestPermissions'
      ) {
        const evm = await runtime.evm.get(origin)
        if (!(await dappManager.getEvmNetworkState(origin))) {
          await dappManager.setEvmActiveChain(origin, evm.getCaip2ChainId(), {
            approve: true,
            expectedActiveChainId: null
          })
        }
      }
      if (
        request.method === 'eth_requestAccounts' ||
        request.method === 'wallet_requestPermissions' ||
        request.method === 'wallet_revokePermissions'
      ) {
        await runtime.notifySessionChanged(origin)
      }
      if (request.method === 'wallet_revokePermissions') runtime.evm.invalidate(origin)
      return result
    }
    await assertCaip25MethodPermission(chainId, request.method, origin)
    const params = Array.isArray(request.params) ? request.params : undefined
    if (chainId === 'bitcoin') {
      return runtime.bitcoin.request(
        {
          method: request.method as BitcoinDAppRuntimeMethod,
          ...(params === undefined ? {} : { params })
        },
        origin,
        tabInfo
      )
    }
    if (chainId === 'solana') {
      if (!runtime.solana) throw new Error('Solana dApp runtime is unavailable')
      return runtime.solana.request(
        {
          method: request.method as SolanaDAppRuntimeMethod,
          ...(params === undefined ? {} : { params })
        },
        origin,
        tabInfo
      )
    }
    if (chainId === 'near') {
      if (!runtime.near) throw new Error('NEAR dApp runtime is unavailable')
      return runtime.near.request(
        {
          method: request.method as NearDAppRuntimeMethod,
          ...(params === undefined ? {} : { params })
        },
        origin,
        tabInfo
      )
    }
    return request.method === 'zcash_disconnect'
      ? runtime.disconnectZcash(origin)
      : runtime.requestZcash(request, origin, tabInfo)
  }
}
