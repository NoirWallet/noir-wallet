import {
  ASSET_PRICE_SOURCE_ASSETS,
  EVM_USDC_PROTOCOL_ASSET_BY_CHAIN_ID
} from '@/config/asset-market-assets'
import {
  getEvmNetworkConfigs,
  getSolanaNetworkConfig,
  type EvmNetworkConfig
} from '@/config/networks'
import {
  getRheaAccessTokens,
  RHEA_MCA_MANAGER,
  RHEA_ONE_CLICK_QUOTE_URL,
  rheaOneClickStatusUrl
} from '@/config/intents'
import { parseSolanaPublicKey, SOLANA_USDC_MINT } from '@/core/chains/solana/identifiers'
import { request } from '@/lib/fetch'
import type { OmniSetupFee } from '@/core/services/rhea-swap/rhea-swap-model'

export const feeContracts = {
  USDC: '17208628f84f5d6ad33f0da3bbbeb27ffcb398eac501a31bd6ad2011e36133a1',
  USDT: 'usdt.tether-token.near'
}

function asset(
  token: OmniSetupFee['token'],
  tokenAddress: string,
  originAsset: string,
  decimals = 6
) {
  return { token, tokenAddress, originAsset, decimals }
}

export type FundingAsset = ReturnType<typeof asset>

const usdtRoutes = new Map([
  ['1', ASSET_PRICE_SOURCE_ASSETS.usdt],
  ['56', 'nep141:bnb-0x55d398326f99059ff775485246999027b3197955.omdep.near'],
  ['137', 'nep141:pol-0xc2132d05d31c914a87c6611c10748aeb04b58e8f.omdep.near'],
  ['42161', 'nep141:arb-0xfd086bc7cd5c481dcc9c85ebe478a1c0b69fcbb9.omft.near']
])

function evmFundingAssets(network: EvmNetworkConfig): [string, FundingAsset[]] {
  const chain = String(network.numericChainId)
  const assets: FundingAsset[] = []
  const usdc = EVM_USDC_PROTOCOL_ASSET_BY_CHAIN_ID[network.chainId]
  const bundled = network.bundledErc20Assets?.find(token => token.symbol === 'USDC')
  const contract = (network.usdcContract ?? bundled?.contract)?.toLowerCase()
  if (contract && usdc?.includes(`-${contract}.`)) {
    assets.push(asset('USDC', contract, usdc, bundled?.decimals ?? 6))
  }
  const usdt = usdtRoutes.get(chain)
  const address = usdt?.match(/-(0x[0-9a-f]{40})\./)?.[1]
  if (usdt && address)
    assets.push(asset(chain === '42161' ? 'USDT0' : 'USDT', address, usdt, chain === '56' ? 18 : 6))
  return [network.chainId, assets]
}

export const fundingAssets: ReadonlyMap<string, readonly FundingAsset[]> = new Map([
  ...getEvmNetworkConfigs('mainnet').map(evmFundingAssets),
  [
    getSolanaNetworkConfig('mainnet').chainId,
    [
      asset(
        'USDC',
        SOLANA_USDC_MINT,
        'nep141:sol-5ce3bf3a31af18be40ba30f721101b4341690186.omft.near'
      ),
      asset(
        'USDT',
        'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB',
        'nep141:sol-c800a4bd850783ccb82c2b2c7e84175443606352.omft.near'
      )
    ]
  ]
])

export function units(value: unknown): string {
  if (typeof value !== 'string' || !/^(0|[1-9]\d{0,77})$/.test(value)) {
    throw new Error('Invalid MCA amount')
  }
  return value
}

export async function paymentAmount(rpcUrl: string, feeTokenId: string, fee: string) {
  const response = await request<{ result?: { result?: number[] }; error?: unknown }>(rpcUrl, {
    errorDetails: false,
    json: {
      jsonrpc: '2.0',
      id: 'mca-fee',
      method: 'query',
      params: {
        request_type: 'call_function',
        finality: 'final',
        account_id: RHEA_MCA_MANAGER,
        method_name: 'get_near_value',
        args_base64: btoa(JSON.stringify({ token_id: feeTokenId }))
      }
    }
  })
  const bytes = response.result?.result
  if (response.error || !Array.isArray(bytes)) throw new Error('MCA storage fee unavailable')
  const nearValue = BigInt(units(JSON.parse(new TextDecoder().decode(Uint8Array.from(bytes)))))
  if (nearValue <= 0n) throw new Error('Invalid MCA storage fee')
  const base = BigInt(units(fee)) + nearValue / 10n
  return ((base * 105n) / 100n).toString()
}

function headers(): Record<string, string> {
  const token = getRheaAccessTokens().swap.trim()
  return token ? { Authorization: `Bearer ${token}` } : {}
}

type QuoteResponse = {
  quote?: Record<string, unknown>
  quoteRequest?: Record<string, unknown>
}

export interface FundingRoute {
  chainId: string
  source: FundingAsset
  feeTokenId: string
  output: string
}

export async function fundingQuote(
  sender: string,
  { chainId, source, feeTokenId, output: amount }: FundingRoute,
  customRecipientMsg: string,
  dry: boolean
) {
  const body = {
    dry,
    swapType: 'EXACT_OUTPUT',
    slippageTolerance: 50,
    originAsset: source.originAsset,
    destinationAsset: `1cs_v1:near:nep141:${feeTokenId}`,
    amount,
    refundTo: sender,
    recipient: RHEA_MCA_MANAGER,
    customRecipientMsg,
    recipientType: 'DESTINATION_CHAIN',
    refundType: 'ORIGIN_CHAIN',
    depositType: 'ORIGIN_CHAIN',
    referral: 'rhea_crosschain_lending',
    deadline: new Date(Date.now() + 3600000).toISOString()
  }
  const response = await request<QuoteResponse & { data?: QuoteResponse }>(
    RHEA_ONE_CLICK_QUOTE_URL,
    {
      headers: headers(),
      json: body,
      ...(dry ? { timeoutMs: 6000 } : {}),
      errorDetails: false
    }
  )
  const { quote, quoteRequest } = response.data ?? response
  if (
    !quote ||
    (!dry && !quoteRequest) ||
    (quoteRequest &&
      Object.entries(body).some(
        ([key, value]) => key !== 'deadline' && quoteRequest[key] !== value
      ))
  )
    throw new Error('MCA payment quote mismatch')
  const amountIn = units(quote.amountIn)
  if (
    amountIn === '0' ||
    BigInt(units(quote.amountOut)) < BigInt(amount) ||
    (quote.minAmountOut != null && BigInt(units(quote.minAmountOut)) < BigInt(amount))
  ) {
    throw new Error('Invalid MCA payment quote')
  }
  const depositAddress = typeof quote.depositAddress === 'string' ? quote.depositAddress : ''
  const deadline = Math.min(
    Date.parse(body.deadline),
    Date.parse(String(quote.deadline)),
    quoteRequest?.deadline == null ? Infinity : Date.parse(String(quoteRequest.deadline)),
    quote.timeWhenInactive == null ? Infinity : Date.parse(String(quote.timeWhenInactive))
  )
  if (!dry) {
    const solana = chainId === getSolanaNetworkConfig('mainnet').chainId
    if (solana) parseSolanaPublicKey(depositAddress)
    else if (!/^0x[\da-f]{40}$/i.test(depositAddress) || /^0x0{40}$/i.test(depositAddress)) {
      throw new Error('Invalid MCA deposit address')
    }
    const recipient = solana ? depositAddress : depositAddress.toLowerCase()
    if (
      recipient === sender ||
      recipient === source.tokenAddress ||
      /^1{32}$/.test(recipient) ||
      quote.depositMemo ||
      !(deadline > Date.now())
    )
      throw new Error('Invalid MCA deposit terms')
  }
  return { amount: amountIn, tokenAddress: source.tokenAddress, deadline, depositAddress }
}

export async function paymentFailed(depositAddress: string) {
  const response = await request<{ status?: string; status_response?: { status?: string } }>(
    rheaOneClickStatusUrl(depositAddress),
    { headers: headers(), errorDetails: false, timeoutMs: 5000 }
  )
  const status = response.status ?? response.status_response?.status
  return status === 'REFUNDED' || status === 'FAILED' || status === 'INCOMPLETE_DEPOSIT'
}
