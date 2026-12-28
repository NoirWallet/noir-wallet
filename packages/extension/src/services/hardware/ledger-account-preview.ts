import { formatBaseUnitDecimalAmount, formatDecimalAmount } from '@/lib/number-format'
import { getEvmNetworkConfigs } from '@/config/networks'
import type { LedgerPublicAccount } from '@/core/wallet/hardware-wallet-data'
import { findChainEndpointOverride } from '@/core/chains/chain-endpoint-settings'
import { setActiveChainEndpointSettings } from '@/infrastructure/chains/active-chain-endpoint-settings'
import {
  resolveActiveEvmNetworkConfig,
  resolveEvmNetworkCatalog,
  type EvmRuntimeNetworkConfig
} from '@/core/chains/evm-runtime-config'
import { resolveSolanaRuntimeNetworkConfig } from '@/core/chains/solana/runtime-config'
import { resolveNearRuntimeNetworkConfig } from '@/core/chains/near/runtime-config'
import { getBitcoinChainId } from '@/core/chains/registry'
import { createConfiguredEvmRpcClient } from '@/infrastructure/chains/evm'
import { createConfiguredSolanaRpcClient } from '@/infrastructure/chains/solana'
import { createConfiguredNearRpcClient } from '@/infrastructure/chains/near'
import { createConfiguredBitcoinEsploraClient } from '@/infrastructure/chains/bitcoin'
import type { Network } from '@/types'
import { chainEndpointSettingsClient } from '@/services/account/chain-endpoint-settings-client'

export type LedgerAccountPreview =
  | {
      readonly status: 'available'
      readonly balanceRaw?: string
      readonly decimals?: number
      readonly symbol?: string
      readonly networkName: string
      readonly used: boolean
      readonly accountName?: string
    }
  | { readonly status: 'unavailable' }

export function ledgerAccountPreviewLabel(preview?: LedgerAccountPreview): string {
  if (!preview) return 'Loading'
  if (preview.status === 'unavailable') return 'Unavailable'
  if (preview.balanceRaw !== undefined && preview.decimals !== undefined) {
    const amount = formatBaseUnitDecimalAmount(BigInt(preview.balanceRaw), preview.decimals)
    const display = formatDecimalAmount(amount, { maximumFractionDigits: 6 })
    return `${display} ${preview.symbol ?? ''}`.trim()
  }
  return preview.used ? 'Activity found' : '—'
}

export async function previewLedgerNearImplicitAccount(input: {
  readonly address: string
  readonly networkName: string
  readonly network: Network
  readonly publicKey: string
  readonly rpc: {
    getAccount(
      accountId: string,
      signal?: AbortSignal
    ): Promise<{ readonly accountId: string; readonly amountRaw: string } | null>
    getAccessKey?(accountId: string, publicKey: string, signal?: AbortSignal): Promise<unknown>
  }
  readonly signal?: AbortSignal
  readonly fetchImpl?: typeof fetch
}): Promise<Extract<LedgerAccountPreview, { readonly status: 'available' }>> {
  const snapshot = await input.rpc.getAccount(input.address, input.signal)
  if (snapshot === null || snapshot.accountId !== input.address) {
    return {
      status: 'available',
      balanceRaw: '0',
      decimals: 24,
      symbol: 'NEAR',
      networkName: input.networkName,
      used: false
    }
  }
  return {
    status: 'available',
    balanceRaw: snapshot.amountRaw,
    decimals: 24,
    symbol: 'NEAR',
    networkName: input.networkName,
    used: true
  }
}

export function ledgerAccountPreviewNetworkName(
  previews: Readonly<Record<string, LedgerAccountPreview>>
): string | undefined {
  return Object.values(previews).find(preview => preview.status === 'available')?.networkName
}

export interface LedgerEvmPreviewChain {
  readonly chainId: `eip155:${string}`
  readonly displayName: string
  readonly iconChain: string
  readonly symbol: string
  readonly decimals: number
}

export function listLedgerEvmPreviewChains(network: Network): readonly LedgerEvmPreviewChain[] {
  return getEvmNetworkConfigs(network).map(config => ({
    chainId: config.chainId,
    displayName: config.displayName,
    iconChain: config.iconChain,
    symbol: config.nativeCurrency.symbol,
    decimals: config.nativeCurrency.decimals
  }))
}

export function resolveLedgerEvmPreviewConfig(
  network: Network,
  settingsValue: unknown,
  chainId?: string
): EvmRuntimeNetworkConfig {
  const builtins = getEvmNetworkConfigs(network)
  const builtinIds = new Set<string>(builtins.map(config => config.chainId))
  const catalog = resolveEvmNetworkCatalog(network, settingsValue)
  const builtinConfig = (id: string | undefined): EvmRuntimeNetworkConfig | undefined => {
    if (id === undefined || id.length === 0 || !builtinIds.has(id)) return undefined
    return catalog.find(config => config.chainId === id)
  }

  const requested = builtinConfig(chainId)
  if (requested) return requested
  if (catalog.length === 0) return resolveActiveEvmNetworkConfig(network, settingsValue)

  const active = resolveActiveEvmNetworkConfig(network, settingsValue)
  if (builtinIds.has(active.chainId)) return active

  const fallback = builtinConfig(builtins[0]?.chainId)
  if (fallback) return fallback
  throw new Error('EVM network catalog is empty')
}

export async function readLedgerAccountPreview(
  account: LedgerPublicAccount,
  network: Network,
  signal: AbortSignal,
  evmChainId?: string
): Promise<LedgerAccountPreview> {
  try {
    const settings = setActiveChainEndpointSettings(await chainEndpointSettingsClient.read())
    signal.throwIfAborted()
    if (account.family === 'evm') {
      const config =
        typeof evmChainId === 'string' && evmChainId.length > 0
          ? resolveLedgerEvmPreviewConfig(network, settings, evmChainId)
          : resolveActiveEvmNetworkConfig(network, settings)
      const rpc = createConfiguredEvmRpcClient(network, config)
      await rpc.assertExpectedChain(signal)
      const [balanceRaw, nonce] = await Promise.all([
        rpc.getNativeBalance(account.address, signal),
        rpc.getTransactionCount(account.address, 'latest', signal)
      ])
      return {
        status: 'available',
        balanceRaw,
        decimals: config.nativeCurrency.decimals,
        symbol: config.nativeCurrency.symbol,
        networkName: config.displayName,
        used: BigInt(nonce) > 0n || BigInt(balanceRaw) > 0n
      }
    }
    if (account.family === 'solana') {
      const config = resolveSolanaRuntimeNetworkConfig(network, settings)
      const rpc = createConfiguredSolanaRpcClient(config)
      await rpc.assertExpectedChain(signal)
      const [balanceRaw, signatures] = await Promise.all([
        rpc.getBalance(account.address, signal),
        rpc.getSignaturesForAddress(account.address, 1, undefined, signal)
      ])
      return {
        status: 'available',
        balanceRaw,
        decimals: 9,
        symbol: 'SOL',
        networkName: config.displayName,
        used: signatures.length > 0 || BigInt(balanceRaw) > 0n
      }
    }
    if (account.family === 'near') {
      const config = resolveNearRuntimeNetworkConfig(network, settings)
      const rpc = createConfiguredNearRpcClient(config)
      await rpc.assertExpectedChain(signal)
      return previewLedgerNearImplicitAccount({
        address: account.address,
        networkName: config.displayName,
        network,
        publicKey: account.publicKey,
        rpc,
        signal
      })
    }
    if (account.family === 'bitcoin') {
      const override = findChainEndpointOverride(settings, getBitcoinChainId(network))?.rpc
      const rpc = createConfiguredBitcoinEsploraClient(network, override?.url)
      await rpc.assertExpectedChain(signal)
      const activity = await rpc.getAddressActivity(account.address, signal)
      // A first-address probe is not the balance of the whole xpub account.
      return {
        status: 'available',
        networkName: network === 'mainnet' ? 'Bitcoin' : 'Bitcoin Testnet',
        used: activity.used
      }
    }
    return { status: 'unavailable' }
  } catch (error) {
    signal.throwIfAborted()
    return { status: 'unavailable' }
  }
}
