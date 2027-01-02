import { encodeFunctionData, erc20Abi, isAddress, type Address } from 'viem'
import {
  isNoirPublicConfidentialTransferReferral,
  NOIR_SWAP_REFERRAL,
  ZEC_ZCASH_ASSET
} from '@/config/intents'
import { isZcashPaymentAddress, parseZcashAddress } from '@/core/zcash/address'
import { getEvmRouteAssetIdentity } from '@/core/chains/cross-chain-asset-group'
import {
  buildNearConfidentialFungibleDepositActions,
  isNearFungibleContractId,
  nearOperationProtocolAssetId,
  parseNearChainBridgeProtocolAssetId,
  NEAR_FT_TRANSFER_DEPOSIT_YOCTO,
  NEAR_FT_TRANSFER_GAS,
  NEAR_STORAGE_DEPOSIT_GAS,
  NEAR_STORAGE_DEPOSIT_YOCTO,
  parseNearAccountId,
  WRAP_NEAR_CONTRACT_ID,
  type NearIntentsDepositAction
} from '@/core/chains/near'
import { acceptNearDirectDeposit } from '@/core/chains/near/near-incognito-move'
import type { SwapToken } from '@/core/chains/swap-token-catalog'
import type {
  OneClickAccount,
  OneClickStatusQuery
} from '@/services/clients/near-intents/one-click/status-client'
import { isDeprecatedIntentsToken } from '@/core/chains/intents-assets'
import {
  confidentialQuoteAppFeeBps,
  fingerprintConfidentialValue
} from '@/core/transactions/confidential-funding-binding'
import type { OneClickOrder, OneClickViewer } from '@/core/transactions/one-click-order'
import { resolveRheaSwapCanonicalAssetId } from '@/core/transactions/rhea-swap-asset-identity'
import { isEvmNativeQuoteAddress } from '@/core/transactions/rhea-swap-binding'
import {
  type RheaSwapQuoteScope,
  getRheaSwapTokenRouteAddress,
  isPrivateWithdrawPurpose,
  publicConfidentialRefundViewer,
  rheaFeePurpose
} from '@/services/swap/rhea/rhea-swap-model'
import {
  ONE_CLICK_CONFIDENTIAL_BRIDGE,
  chooseConfidentialOneClickViewer,
  confidentialOneClickViewerError
} from '@/services/clients/crosschain-dex/protocol'
import type {
  QuoteRequest,
  SwapBuildDataRaw,
  SwapQuoteDataRaw
} from '@/services/clients/crosschain-dex/protocol'
import {
  parseConfidentialOneClickStatus,
  readConfidentialQuoteAppFees,
  type ConfidentialFundingApi
} from '@/services/clients/near-intents/confidential/funding-api'
import type { FundingSource } from '@/types/wallet'
import type { SwapBuildInput, SwapPricingProvider } from '../../quote-routing'
import { RHEA_SWAP_CHAIN_CATALOG, type AssetRef } from '@/core/swap/rhea-swap-request'

const ROUTER = 'nearintents'
export type ResolvePrivateWithdrawViewer = (
  scope: Pick<RheaSwapQuoteScope, 'walletId' | 'accountId'>
) => Promise<OneClickViewer>

function nearDepositContractId(address: string): string {
  if (address === 'near' || address === 'native' || address === WRAP_NEAR_CONTRACT_ID) {
    return WRAP_NEAR_CONTRACT_ID
  }
  const bridgeContract = parseNearChainBridgeProtocolAssetId(address)
  if (bridgeContract) {
    if (
      nearOperationProtocolAssetId({
        contractId: bridgeContract,
        catalogProtocolAssetId: address
      }) !== address
    ) {
      throw new Error('Confidential transfer asset is unavailable')
    }
    return bridgeContract
  }
  const contractId = parseNearAccountId(address, 'Confidential NEAR token')
  if (!isNearFungibleContractId(contractId)) {
    throw new Error('Confidential transfer asset is unavailable')
  }
  return contractId
}

function nearProtocolAssetId(address: string): string | null {
  try {
    if (parseNearChainBridgeProtocolAssetId(address)) return address
    return `nep141:${nearDepositContractId(address)}`
  } catch {
    return null
  }
}

function resolveAsset(asset: AssetRef, tokens: readonly SwapToken[]): SwapToken {
  const nearProtocolId = asset.chain === 'near' ? nearProtocolAssetId(asset.address) : null
  const evm = /^[1-9]\d*$/.test(asset.chain)
  const identity = evm
    ? getEvmRouteAssetIdentity(
        `eip155:${asset.chain}`,
        asset.address,
        isEvmNativeQuoteAddress(asset.chain, asset.address)
      )
    : null
  const canonicalId = identity && `${identity.chainId}/${identity.namespace}:${identity.reference}`
  const blockchain = RHEA_SWAP_CHAIN_CATALOG.find(
    chain => chain.apiChainId === asset.chain
  )?.blockchain
  const matches = tokens.filter(token => {
    if (
      isDeprecatedIntentsToken(token) ||
      (asset.decimals !== undefined && token.decimals !== asset.decimals)
    )
      return false
    if (asset.chain === 'zcash') return token.assetId === ZEC_ZCASH_ASSET && asset.address === 'zec'
    if (nearProtocolId !== null) return token.assetId === nearProtocolId
    if (evm)
      return canonicalId !== null && resolveRheaSwapCanonicalAssetId(token.assetId) === canonicalId
    return (
      token.blockchain === blockchain &&
      (asset.address === token.assetId ||
        asset.address === token.contractAddress ||
        (!token.contractAddress &&
          asset.address ===
            getRheaSwapTokenRouteAddress({
              rheaChainId: asset.chain,
              rheaAddress: token.assetId,
              isNative: true
            })))
    )
  })
  if (matches.length !== 1) throw new Error('Confidential transfer asset is unavailable')
  return matches[0]!
}

function nearBatchAction(action: NearIntentsDepositAction) {
  return {
    methodName: action.methodName,
    args: action.args,
    gas: action.gas,
    deposit: action.depositYocto
  }
}

/** Estimate batch. Recipient storage is included so Max keeps the registration deposit. */
function conservativeNearDepositActions(
  contractId: string,
  depositAddress: string,
  amount: string,
  originAssetId?: string
): readonly NearIntentsDepositAction[] {
  if (contractId === WRAP_NEAR_CONTRACT_ID) {
    return [
      {
        methodName: 'storage_deposit',
        args: { account_id: depositAddress, registration_only: true },
        gas: NEAR_STORAGE_DEPOSIT_GAS.toString(),
        depositYocto: NEAR_STORAGE_DEPOSIT_YOCTO.toString()
      },
      {
        methodName: 'ft_transfer',
        args: { receiver_id: depositAddress, amount },
        gas: NEAR_FT_TRANSFER_GAS.toString(),
        depositYocto: NEAR_FT_TRANSFER_DEPOSIT_YOCTO.toString()
      }
    ]
  }
  return buildNearConfidentialFungibleDepositActions({
    contractId,
    ...(originAssetId === undefined ? {} : { originAssetId }),
    depositAddress,
    amountRaw: BigInt(amount),
    recipientRegistered: false
  }).actions
}

export class OneClickSwapProvider implements SwapPricingProvider {
  constructor(
    private readonly api: Pick<ConfidentialFundingApi, 'quote'>,
    private readonly queryStatus: (input: OneClickStatusQuery) => Promise<unknown>,
    private readonly getTokens: () => Promise<readonly SwapToken[]>,
    private readonly resolveZcashViewer?: (
      scope: OneClickAccount,
      refundTo: string,
      fundingSource: FundingSource
    ) => Promise<OneClickViewer | undefined>,
    private readonly resolvePrivateWithdrawViewer?: ResolvePrivateWithdrawViewer
  ) {}

  async quote(
    request: QuoteRequest,
    signal?: AbortSignal,
    scope?: RheaSwapQuoteScope
  ): Promise<SwapQuoteDataRaw> {
    const { origin, destination } = await this.resolveAssets(request, signal)
    const result = await this.requestQuote(
      request,
      origin.assetId,
      destination.assetId,
      { dry: true },
      scope,
      signal
    )
    return {
      bestQuote: {
        router: ROUTER,
        estimatedOut: result.quote.amountOut,
        minAmountOut: result.quote.minAmountOut,
        amountIn: result.quote.amountIn,
        appFeeBps: confidentialQuoteAppFeeBps(result),
        appFeesFingerprint: await fingerprintConfidentialValue(
          readConfidentialQuoteAppFees(result)
        ),
        expiresAt: Date.parse(result.quote.deadline),
        bridge: {
          provider: ONE_CLICK_CONFIDENTIAL_BRIDGE,
          originAsset: origin.assetId,
          destinationAsset: destination.assetId
        }
      }
    }
  }

  async build({
    quote,
    signal,
    scope,
    loadViewerChoice
  }: SwapBuildInput): Promise<SwapBuildDataRaw> {
    const { request, bridge } = quote.buildContext
    const { origin, destination } = await this.resolveAssets(quote, signal)
    if (
      typeof bridge !== 'object' ||
      bridge === null ||
      !('originAsset' in bridge) ||
      bridge.originAsset !== origin.assetId ||
      !('destinationAsset' in bridge) ||
      bridge.destinationAsset !== destination.assetId
    ) {
      throw new Error('Confidential transfer assets changed. Get a new quote.')
    }
    const bonsaiRefund = quote.fromChain === 'zcash' && scope?.zcashFundingSource === 'bonsai'
    const directViewer =
      bonsaiRefund || isPrivateWithdrawPurpose(scope?.purpose)
        ? undefined
        : publicConfidentialRefundViewer(quote.fromChain, request.sender, scope?.purpose)
    const refundScheme =
      quote.fromChain === 'zcash' && !bonsaiRefund
        ? parseZcashAddress(request.sender, 'mainnet').scheme
        : undefined
    const resolved =
      directViewer ??
      (scope &&
      (bonsaiRefund || refundScheme === 'zcash-full-unified' || refundScheme === 'zcash-sapling')
        ? await this.resolveZcashViewer?.(
            { network: 'mainnet', walletId: scope.walletId, accountId: scope.accountId },
            request.sender,
            bonsaiRefund ? 'bonsai' : 'shielded'
          )
        : undefined) ??
      null
    const choice =
      scope && resolved?.chainFamily === 'near' && loadViewerChoice
        ? await loadViewerChoice({
            walletId: scope.walletId,
            accountId: scope.accountId,
            nearAccountId: resolved.walletAddress
          }).catch(() => null)
        : null
    const viewer = chooseConfidentialOneClickViewer(resolved, choice)
    if (resolved?.chainFamily === 'near' && !viewer) {
      throw new Error(
        confidentialOneClickViewerError(resolved, choice) ??
          'Add an Ed25519 key to use this feature.'
      )
    }
    const result = await this.requestQuote(
      {
        ...quote,
        amountIn: request.amountIn,
        swapType: request.swapType,
        sender: request.sender,
        recipient: request.recipient,
        confidentiality: request.confidentiality,
        slippageBps: request.slippage ?? 0,
        extensions: { referral: request.referral }
      },
      origin.assetId,
      destination.assetId,
      { dry: false, viewer: viewer ?? null },
      scope,
      signal
    )
    const { amountIn, amountOut, minAmountOut, depositAddress, depositMemo, timeEstimate } =
      result.quote
    const quotedFeeBps = quote.route.raw.appFeeBps
    if (
      quotedFeeBps !== confidentialQuoteAppFeeBps(result) ||
      quote.route.raw.appFeesFingerprint !==
        (await fingerprintConfidentialValue(readConfidentialQuoteAppFees(result)))
    ) {
      throw new Error('Confidential transfer fees changed. Get a new quote.')
    }
    if (depositMemo || !depositAddress)
      throw new Error('Unsupported confidential deposit instructions')
    const near = quote.fromChain === 'near'
    const zcash = quote.fromChain === 'zcash'
    const tx = near
      ? this.nearTransfer(quote.tokenIn, depositAddress, amountIn, request.recipient ?? '')
      : zcash
        ? this.zcashTransfer(depositAddress, amountIn)
        : this.evmTransfer(quote.tokenIn, depositAddress, amountIn, request.sender)
    return {
      router: ROUTER,
      chainType: near ? 'near' : zcash ? 'zcash' : 'evm',
      isCrossChain: quote.fromChain !== quote.toChain,
      fromChain: quote.fromChain,
      toChain: quote.toChain,
      tokenIn: { ...quote.tokenIn, symbol: origin.symbol, decimals: origin.decimals },
      tokenOut: { ...quote.tokenOut, symbol: destination.symbol, decimals: destination.decimals },
      amountIn,
      estimatedOut: amountOut,
      minAmountOut,
      deposit: {
        depositAddress,
        ...(result.oneClickOrder?.viewer ? { viewer: result.oneClickOrder.viewer } : {}),
        timeEstimate
      },
      tx
    }
  }

  async getStatus(
    order: OneClickOrder,
    scope: Readonly<{ walletId: string; accountId: string }>,
    signal?: AbortSignal
  ): Promise<Record<string, unknown> | null> {
    const value = await this.queryStatus({ network: 'mainnet', ...scope, order, signal })
    if (value === null) return null
    const result = parseConfidentialOneClickStatus(value, order.depositAddress, order.depositMemo)
    return { status: result.status, toHash: result.transactionHash }
  }

  private async resolveAssets(
    request: Pick<QuoteRequest, 'tokenIn' | 'tokenOut'>,
    signal?: AbortSignal
  ) {
    const tokens = await this.getTokens()
    signal?.throwIfAborted()
    return {
      origin: resolveAsset(request.tokenIn, tokens),
      destination: resolveAsset(request.tokenOut, tokens)
    }
  }

  private async requestQuote(
    request: QuoteRequest,
    originAsset: string,
    destinationAsset: string,
    ownership: { dry: true } | { dry: false; viewer: OneClickViewer | null },
    scope?: RheaSwapQuoteScope,
    signal?: AbortSignal
  ) {
    const referral = request.extensions?.referral
    // Cover keeps confidentiality and the same-chain referral. The public exact-output
    // shortcut is only for quotes that omit confidentiality and settle as noir_swap.
    const publicExactOutput =
      request.swapType === 'EXACT_OUTPUT' &&
      request.fromChain !== request.toChain &&
      request.confidentiality !== 'basic'
    if (
      (!isNoirPublicConfidentialTransferReferral(referral) && referral !== NOIR_SWAP_REFERRAL) ||
      (request.confidentiality !== 'basic' && !publicExactOutput) ||
      !request.recipient ||
      (!/^[1-9]\d*$/.test(request.fromChain) &&
        request.fromChain !== 'zcash' &&
        request.fromChain !== 'near')
    ) {
      throw new Error('Confidential transfer route is invalid')
    }
    if (
      request.fromChain === 'near' &&
      parseNearAccountId(request.sender, 'Confidential NEAR sender') !== request.sender
    ) {
      throw new Error('Confidential NEAR sender is invalid')
    }
    const binding = {
      referral,
      feePurpose: scope?.purpose
        ? rheaFeePurpose(scope.purpose)
        : referral === NOIR_SWAP_REFERRAL
          ? 'swap'
          : 'send',
      originAsset,
      destinationAsset,
      recipient: /^[1-9]\d*$/.test(request.toChain)
        ? request.recipient.toLowerCase()
        : request.recipient,
      amountRaw: request.amountIn,
      depositType: 'ORIGIN_CHAIN',
      recipientType: 'DESTINATION_CHAIN',
      slippageBps: request.slippageBps,
      swapType: request.swapType ?? 'EXACT_INPUT',
      requireConfidentiality: publicExactOutput ? false : undefined
    } as const
    if (scope && isPrivateWithdrawPurpose(scope.purpose)) {
      const viewer = await this.resolvePrivateWithdrawViewer?.(scope)
      if (
        !viewer?.walletAddress ||
        viewer.walletAddress.toLowerCase() === request.sender.toLowerCase()
      ) {
        throw new Error('Shield refund account is unavailable')
      }
      signal?.throwIfAborted()
      return this.api.quote(
        {
          ...binding,
          signerId: viewer.walletAddress,
          viewer,
          refundType: 'CONFIDENTIAL_INTENTS',
          settlement: 'private-withdrawal',
          dry: ownership.dry
        },
        signal
      )
    }
    return this.api.quote(
      {
        ...binding,
        signerId:
          request.fromChain === 'zcash' || request.fromChain === 'near'
            ? request.sender
            : request.sender.toLowerCase(),
        refundType: 'ORIGIN_CHAIN',
        ...ownership,
        ...(referral === NOIR_SWAP_REFERRAL ? { settlement: 'onchain-transfer' as const } : {})
      },
      signal
    )
  }

  private nearTransfer(token: AssetRef, depositAddress: string, amount: string, recipient: string) {
    const accepted = acceptNearDirectDeposit({ depositAddress })
    if (!accepted.ok || !recipient || accepted.depositAddress === recipient) {
      throw new Error(
        accepted.ok
          ? 'Confidential deposit address cannot be the Incognito account'
          : accepted.error
      )
    }
    const contractId = nearDepositContractId(token.address)
    const originAssetId = nearProtocolAssetId(token.address) ?? undefined
    return [
      {
        receiverId: contractId,
        actions: conservativeNearDepositActions(
          contractId,
          accepted.depositAddress,
          amount,
          originAssetId
        ).map(nearBatchAction)
      }
    ]
  }

  private zcashTransfer(depositAddress: string, amount: string) {
    if (!isZcashPaymentAddress(depositAddress, 'mainnet')) {
      throw new Error('Invalid confidential Zcash deposit address')
    }
    return { kind: 'zcash_transfer', depositAddress, amount, decimals: 8 }
  }

  private evmTransfer(token: AssetRef, depositAddress: string, amount: string, sender: string) {
    if (
      !isAddress(depositAddress) ||
      /^0x0{40}$/i.test(depositAddress) ||
      BigInt(amount) >= 1n << 256n
    ) {
      throw new Error('Invalid confidential EVM deposit instructions')
    }
    const transaction = { chainId: Number(token.chain), from: sender }
    if (isEvmNativeQuoteAddress(token.chain, token.address)) {
      return { ...transaction, to: depositAddress, value: amount, data: '0x' }
    }
    return {
      ...transaction,
      to: token.address,
      value: '0',
      data: encodeFunctionData({
        abi: erc20Abi,
        functionName: 'transfer',
        args: [depositAddress as Address, BigInt(amount)]
      })
    }
  }
}
