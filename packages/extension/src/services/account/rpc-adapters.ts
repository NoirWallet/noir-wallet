import type { AdapterFamily } from '@/config/multichain-feature-flags'
import { defineChainCapabilities } from '@/core/chains/registry/operations'
import type { RpcAdapter } from '@/core/chains/contracts/network'
import type { ChainRpcProtocol } from '@/core/chains/chain-endpoint-settings'
import { getZcashChainId, getBitcoinChainId } from '@/core/chains/registry'
import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import { attestBitcoinEsploraEndpoint } from '@/infrastructure/chains/bitcoin'
import { attestEvmRpcEndpoint } from '@/infrastructure/chains/evm'
import { attestNearRpcEndpoint } from '@/infrastructure/chains/near/near-network-attestation'
import { attestSolanaRpcEndpoint } from '@/infrastructure/chains/solana/solana-network-attestation'
import { attestZcashLightwalletdEndpoint } from '@/infrastructure/chains/zcash/lightwalletd-client'

const endpoints = defineChainCapabilities('rpc', {
  evm: { protocol: 'evm-json-rpc', attest: attestEvmRpcEndpoint },
  near: { protocol: 'near-json-rpc', attest: attestNearRpcEndpoint },
  solana: { protocol: 'solana-json-rpc', attest: attestSolanaRpcEndpoint },
  bitcoin: {
    protocol: 'bitcoin-esplora',
    attest: ({ chainId, rpcUrl, signal }) => {
      if (chainId !== getBitcoinChainId(DEFAULT_NETWORK))
        throw new Error('Invalid Bitcoin RPC network')
      return attestBitcoinEsploraEndpoint(chainId, rpcUrl, signal)
    }
  },
  zcash: {
    protocol: 'zcash-lightwalletd',
    attest: ({ chainId, rpcUrl, signal }) => {
      if (chainId !== getZcashChainId(DEFAULT_NETWORK)) throw new Error('Invalid Zcash RPC network')
      return attestZcashLightwalletdEndpoint({
        network: DEFAULT_NETWORK,
        baseUrl: rpcUrl,
        signal
      })
    }
  }
} satisfies Record<AdapterFamily, RpcAdapter>)

const rpcAdapters = new Map<ChainRpcProtocol, RpcAdapter & { family: AdapterFamily }>()
for (const endpoint of Object.values(endpoints)) {
  if (rpcAdapters.has(endpoint.protocol)) throw new Error('Duplicate RPC protocol')
  rpcAdapters.set(endpoint.protocol, endpoint)
}

export async function attestChainRpc(
  chainId: string,
  protocol: ChainRpcProtocol,
  rpcUrl: string,
  signal?: AbortSignal
) {
  const adapter = rpcAdapters.get(protocol)
  if (!adapter) throw new Error('Unsupported RPC protocol')
  await adapter.attest({ chainId, rpcUrl, signal })
}

export function requireRpcAdapter(family: string, protocol: ChainRpcProtocol) {
  if (rpcAdapters.get(protocol)?.family !== family)
    throw new Error('This chain does not have an active custom RPC adapter in this build')
}
