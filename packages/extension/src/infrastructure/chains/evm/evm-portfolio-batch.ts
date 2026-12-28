import {
  decodeFunctionResult,
  encodeFunctionData,
  erc20Abi,
  multicall3Abi,
  toFunctionSelector
} from 'viem'
import type { AssetRegistryEntry } from '@/core/chains/registry'
import { EvmRpcError, type EvmContractRpc } from './evm-rpc-client'

const MULTICALL3 = '0xca11bde05977b3631167028862be2a173976ca11'
const BATCH_SIZE = 50
const BATCH_TIMEOUT_MS = 2_500

export async function readEvmMulticall(
  rpc: EvmContractRpc,
  calls: readonly { target: `0x${string}`; allowFailure: boolean; callData: `0x${string}` }[],
  signal: AbortSignal
) {
  const data = encodeFunctionData({ abi: multicall3Abi, functionName: 'aggregate3', args: [calls] })
  const result = await rpc.callContract(MULTICALL3, data, signal)
  const items = decodeFunctionResult({
    abi: multicall3Abi,
    functionName: 'aggregate3',
    data: result as `0x${string}`
  })
  if (items.length !== calls.length) throw new Error('Invalid Multicall response length')
  return items
}

export async function readBatchedEvmPortfolioBalances(
  rpc: EvmContractRpc,
  assets: readonly AssetRegistryEntry[],
  addresses: readonly `0x${string}`[],
  signal?: AbortSignal,
  onBlockHeight?: (height: number) => void
): Promise<ReadonlyMap<string, ReadonlyMap<string, string>>> {
  const balances = new Map<string, Map<string, string>>()
  let lowestBlock = Infinity
  const deadline = AbortSignal.timeout(BATCH_TIMEOUT_MS)
  const batchSignal = signal ? AbortSignal.any([signal, deadline]) : deadline

  const supported = assets.filter(
    ({ asset }) =>
      (asset.kind === 'native' && asset.namespace === 'slip44') ||
      (asset.kind === 'token' && asset.namespace === 'erc20')
  )
  await Promise.all(
    addresses.map(async address => {
      const accountBalances = new Map<string, string>()
      balances.set(address, accountBalances)
      for (let offset = 0; offset < supported.length; offset += BATCH_SIZE) {
        if (batchSignal.aborted) break
        const batch = supported.slice(offset, offset + BATCH_SIZE)
        const calls = batch.map(({ asset }) => ({
          target: asset.kind === 'native' ? MULTICALL3 : (asset.reference as `0x${string}`),
          allowFailure: true,
          callData:
            asset.kind === 'native'
              ? encodeFunctionData({
                  abi: multicall3Abi,
                  functionName: 'getEthBalance',
                  args: [address]
                })
              : encodeFunctionData({ abi: erc20Abi, functionName: 'balanceOf', args: [address] })
        }))
        if (onBlockHeight)
          calls.push({
            target: MULTICALL3,
            allowFailure: true,
            callData: toFunctionSelector('getBlockNumber()')
          })
        try {
          const items = await readEvmMulticall(rpc, calls, batchSignal)
          items.forEach(({ success, returnData }, index) => {
            if (index === batch.length) {
              const height =
                success && /^0x[0-9a-fA-F]{64}$/.test(returnData) ? Number(returnData) : NaN
              lowestBlock = Math.min(lowestBlock, height)
              return
            }
            if (success && /^0x[0-9a-fA-F]{64}$/.test(returnData)) {
              accountBalances.set(batch[index].asset.id, BigInt(returnData).toString())
            }
          })
        } catch {
          break
        }
      }
    })
  )
  if (signal?.aborted) throw new EvmRpcError('cancelled', 'EVM balance read was cancelled')
  if (
    onBlockHeight &&
    Number.isSafeInteger(lowestBlock) &&
    addresses.every(address => balances.get(address)?.size === assets.length)
  ) {
    onBlockHeight(lowestBlock)
  }
  return balances
}
