import type { AdapterFamily } from '@/config/multichain-feature-flags'
import type { ChainRpcProtocol } from '@/core/chains/chain-endpoint-settings'
import { getZcashChainId, getBitcoinChainId } from '@/core/chains/registry'
import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import { attestBitcoinEsploraEndpoint } from '@/infrastructure/chains/bitcoin'
import { attestEvmRpcEndpoint } from '@/infrastructure/chains/evm'
import { attestNearRpcEndpoint } from '@/infrastructure/chains/near/near-network-attestation'
import { attestSolanaRpcEndpoint } from '@/infrastructure/chains/solana/solana-network-attestation'
import { attestZcashLightwalletdEndpoint } from '@/infrastructure/chains/zcash/lightwalletd-client'

interface RpcAdapter {
  family: AdapterFamily
  attest: (input: { chainId: string; rpcUrl: string; signal?: AbortSignal }) => Promise<void>
}

const rpcAdapters = new Map<ChainRpcProtocol, RpcAdapter>([
  ['evm-json-rpc', { family: 'evm', attest: attestEvmRpcEndpoint }],
  ['near-json-rpc', { family: 'near', attest: attestNearRpcEndpoint }],
  ['solana-json-rpc', { family: 'solana', attest: attestSolanaRpcEndpoint }],
  [
    'bitcoin-esplora',
    {
      family: 'bitcoin',
      attest: ({ chainId, rpcUrl, signal }) => {
        if (chainId !== getBitcoinChainId(DEFAULT_NETWORK))
          throw new Error('Invalid Bitcoin RPC network')
        return attestBitcoinEsploraEndpoint(chainId, rpcUrl, signal)
      }
    }
  ],
  [
    'zcash-lightwalletd',
    {
      family: 'zcash',
      attest: ({ chainId, rpcUrl, signal }) => {
        if (chainId !== getZcashChainId(DEFAULT_NETWORK))
          throw new Error('Invalid Zcash RPC network')
        return attestZcashLightwalletdEndpoint({
          network: DEFAULT_NETWORK,
          baseUrl: rpcUrl,
          signal
        })
      }
    }
  ]
])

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
