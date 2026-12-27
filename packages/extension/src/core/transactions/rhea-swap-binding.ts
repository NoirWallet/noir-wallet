import { getEvmNativeProtocolAssetId } from '@/config/asset-market-assets'
import { isZcashPaymentAddress } from '@/core/zcash/address'

interface SwapInput<Asset> {
  readonly fromChain: string
  readonly toChain: string
  readonly tokenIn: Asset
  readonly tokenOut: Asset
  readonly amountIn: string
}

interface SwapParties {
  readonly sender: string
  readonly recipient?: string
}

type SwapIntent<Asset> = SwapInput<Asset> &
  SwapParties & {
    readonly swapType?: string
    readonly confidentiality?: string
  }

interface OmniAccountBinding {
  readonly mcaAccountId: string
  readonly signer: { readonly chain: string; readonly identityKey: string }
}

interface AddressedAsset {
  readonly address: string
}

interface ExecutionAsset extends AddressedAsset {
  readonly decimals?: number
  readonly isNative?: boolean
}

interface SwapAmounts {
  readonly estimatedOut: string
  readonly minAmountOut: string
}

interface ReviewedQuote extends SwapInput<ExecutionAsset>, SwapAmounts {
  readonly id?: string
  readonly route: { readonly router: string }
  readonly buildContext: {
    readonly request: SwapIntent<string> & {
      readonly enableOmniTrade?: boolean
      readonly mca?: OmniAccountBinding
    }
    readonly bridgeProvider?: string
  }
}

interface PreparedSwap extends SwapInput<ExecutionAsset>, SwapAmounts {
  readonly router: string
  readonly isCrossChain: boolean
  readonly execution: {
    readonly kind: string
    readonly amount?: string
    readonly depositAddress?: string
  }
  readonly deposit?: { readonly depositAddress: string }
  readonly request?: SwapIntent<string> & {
    readonly mca?: OmniAccountBinding
    readonly router: string
    readonly quoteId?: string
    readonly quoteMinAmountOut?: string
    readonly enableDestinationSwap?: boolean
    readonly bridgeProvider?: string
    readonly expectedOut: string
    readonly minAmountOut: string
  }
}

interface EvmSourceBinding {
  readonly chainId: number
  readonly from?: string
}

interface EvmApprovalBinding {
  readonly spender: string
  readonly tx: EvmSourceBinding & {
    readonly to: string
    readonly data: string
    readonly value: string
  }
}

export function isOmniTrade(router: unknown): boolean {
  return typeof router === 'string' && router.trim().toLowerCase() === 'omnitrade'
}

export function isEvmNativeQuoteAddress(chain: string, address: string): boolean {
  return new Set([
    '0x0000000000000000000000000000000000000000',
    '0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee',
    getEvmNativeProtocolAssetId(`eip155:${chain}`)?.toLowerCase(),
    ...(chain === '137' ? ['0x0000000000000000000000000000000000001010'] : [])
  ]).has(address.toLowerCase())
}

export function isWalletSwap(purpose?: string): boolean {
  return purpose === 'wallet-swap' || purpose === 'private-swap'
}

function sameQuoteAssetAddress(
  left: string,
  right: string,
  chain: string,
  isNative: boolean
): boolean {
  if (left === right) return true
  if (!/^[1-9]\d*$/.test(chain)) return false
  const evmAddress = /^0x[0-9a-fA-F]{40}$/
  if (
    evmAddress.test(left) &&
    evmAddress.test(right) &&
    left.toLowerCase() === right.toLowerCase()
  ) {
    return true
  }
  if (!isNative) return false
  return isEvmNativeQuoteAddress(chain, left) && isEvmNativeQuoteAddress(chain, right)
}

export function assertQuoteMatchesRequest(
  quote: SwapInput<AddressedAsset> &
    SwapAmounts & {
      readonly route: { readonly router: string }
      readonly buildContext: {
        readonly request: SwapParties & {
          readonly swapType?: string
          readonly confidentiality?: string
        }
      }
    },
  request: SwapIntent<AddressedAsset>
): void {
  if (BigInt(quote.estimatedOut) <= 0n || BigInt(quote.minAmountOut) <= 0n) {
    throw new Error('Amount is below the minimum for this Swap route')
  }
  if (
    quote.fromChain !== request.fromChain ||
    quote.toChain !== request.toChain ||
    quote.tokenIn.address !== request.tokenIn.address ||
    quote.tokenOut.address !== request.tokenOut.address ||
    (request.swapType === 'EXACT_OUTPUT'
      ? quote.estimatedOut !== request.amountIn || BigInt(quote.amountIn) <= 0n
      : quote.amountIn !== request.amountIn) ||
    quote.buildContext.request.sender !== request.sender ||
    quote.buildContext.request.recipient !== request.recipient ||
    quote.buildContext.request.confidentiality !== request.confidentiality ||
    quote.buildContext.request.swapType !== request.swapType
  ) {
    throw new Error('RHEA Swap quote does not match its request')
  }
  if (
    request.confidentiality === 'basic' &&
    !quote.route.router.toLowerCase().includes('nearintents')
  ) {
    throw new Error('RHEA Swap confidential quote did not use the Near Intents route')
  }
}

export function assertBuildMatchesQuote(
  build: PreparedSwap,
  quote: ReviewedQuote,
  purpose: string | undefined,
  noBuildRoute: () => Error
): void {
  if (isOmniTrade(quote.route.router) || isOmniTrade(build.router)) {
    const expected = quote.buildContext.request.mca
    const actual = build.request?.mca
    if (
      purpose !== 'wallet-swap' ||
      !quote.buildContext.request.enableOmniTrade ||
      !isOmniTrade(build.router) ||
      !isOmniTrade(quote.route.router) ||
      build.minAmountOut !== quote.minAmountOut ||
      build.estimatedOut !== quote.estimatedOut ||
      build.request?.quoteMinAmountOut !== quote.minAmountOut ||
      build.request?.quoteId !== quote.id ||
      (quote.fromChain === 'near'
        ? build.execution.kind !== 'near-transaction-batch'
        : !expected ||
          actual?.mcaAccountId !== expected.mcaAccountId ||
          actual.signer.chain !== expected.signer.chain ||
          actual.signer.identityKey !== expected.signer.identityKey ||
          (build.execution.kind !== 'omni-trade-signature' &&
            build.execution.kind !==
              (quote.fromChain === 'zcash'
                ? 'zcash-transfer'
                : quote.fromChain === 'solana'
                  ? 'solana-transaction'
                  : 'evm-transaction')))
    ) {
      throw new Error('Omni Trade build does not match the reviewed quote')
    }
  }
  if (
    isWalletSwap(purpose) &&
    build.fromChain === 'zcash' &&
    build.execution.kind !== 'omni-trade-signature' &&
    (build.execution.kind !== 'zcash-transfer' ||
      (isOmniTrade(build.router) &&
        (build.execution.amount !== build.amountIn ||
          build.tokenIn.decimals !== 8 ||
          (build.deposit && build.deposit.depositAddress !== build.execution.depositAddress))) ||
      !isZcashPaymentAddress(build.execution.depositAddress, 'mainnet'))
  ) {
    throw noBuildRoute()
  }
  const mismatches = [
    ['isCrossChain', purpose === 'private-cross-chain-withdraw' && !build.isCrossChain],
    [
      'execution kind',
      purpose === 'private-cross-chain-withdraw' &&
        build.execution.kind !==
          (quote.fromChain === 'near' ? 'near-transaction-batch' : 'evm-transaction')
    ],
    ['fromChain', build.fromChain !== quote.fromChain],
    ['toChain', build.toChain !== quote.toChain],
    [
      'tokenIn.address',
      !sameQuoteAssetAddress(
        build.tokenIn.address,
        quote.tokenIn.address,
        quote.fromChain,
        quote.tokenIn.isNative === true
      )
    ],
    [
      'tokenOut.address',
      !sameQuoteAssetAddress(
        build.tokenOut.address,
        quote.tokenOut.address,
        quote.toChain,
        quote.tokenOut.isNative === true
      )
    ],
    [
      'tokenIn.decimals',
      quote.tokenIn.decimals !== undefined && build.tokenIn.decimals !== quote.tokenIn.decimals
    ],
    [
      'tokenOut.decimals',
      quote.tokenOut.decimals !== undefined && build.tokenOut.decimals !== quote.tokenOut.decimals
    ],
    [
      'amountIn',
      quote.buildContext.request.swapType === 'EXACT_OUTPUT'
        ? build.estimatedOut !== quote.buildContext.request.amountIn ||
          !/^[1-9]\d*$/.test(build.amountIn)
        : build.amountIn !== quote.amountIn
    ],
    ['requested fromChain', build.request?.fromChain !== quote.buildContext.request.fromChain],
    ['requested toChain', build.request?.toChain !== quote.buildContext.request.toChain],
    ['requested tokenIn', build.request?.tokenIn !== quote.buildContext.request.tokenIn],
    ['requested tokenOut', build.request?.tokenOut !== quote.buildContext.request.tokenOut],
    ['requested amountIn', build.request?.amountIn !== quote.buildContext.request.amountIn],
    ['requested router', build.request?.router !== quote.route.router],
    [
      'requested bridge provider',
      build.request?.enableDestinationSwap === false &&
        build.request.bridgeProvider !== quote.buildContext.bridgeProvider
    ],
    ['requested expectedOut', build.request?.expectedOut !== quote.estimatedOut],
    ['requested minAmountOut', build.request?.minAmountOut !== quote.minAmountOut],
    ['sender', build.request?.sender !== quote.buildContext.request.sender],
    ['recipient', build.request?.recipient !== quote.buildContext.request.recipient],
    [
      'confidentiality',
      build.request?.confidentiality !== quote.buildContext.request.confidentiality
    ],
    [
      'confidentiality route',
      quote.buildContext.request.confidentiality === 'basic' &&
        !build.router.toLowerCase().includes('nearintents')
    ],
    [
      'output',
      BigInt(build.estimatedOut) <= 0n ||
        BigInt(build.minAmountOut) <= 0n ||
        BigInt(build.minAmountOut) > BigInt(build.estimatedOut)
    ]
  ] as const
  for (const [field, mismatch] of mismatches) {
    if (mismatch) throw new Error(`RHEA Swap build does not match its quote (${field})`)
  }
}

export function readExactEvmApproval(
  approval: EvmApprovalBinding,
  input: {
    readonly chainId: number
    readonly sender: string
    readonly tokenIn: string
    readonly amountIn: string
  }
): Readonly<{ spender: string; amountRaw: string }> {
  const data = approval.tx.data.toLowerCase()
  const tokenContract = input.tokenIn.toLowerCase()
  if (
    !/^0x[0-9a-fA-F]{40}$/.test(input.sender) ||
    !/^0x[0-9a-f]{40}$/.test(tokenContract) ||
    !/^0x095ea7b3[0-9a-f]{128}$/.test(data) ||
    approval.tx.value !== '0'
  ) {
    throw new Error('RHEA Swap EVM approval is invalid')
  }
  const spender = `0x${data.slice(34, 74)}`
  const amountRaw = BigInt(`0x${data.slice(74, 138)}`).toString()
  if (
    approval.tx.to.toLowerCase() !== tokenContract ||
    spender !== approval.spender.toLowerCase() ||
    amountRaw !== input.amountIn ||
    approval.tx.chainId !== input.chainId ||
    (approval.tx.from && approval.tx.from.toLowerCase() !== input.sender.toLowerCase())
  ) {
    throw new Error('RHEA Swap EVM approval does not match the quoted source asset')
  }
  return Object.freeze({ spender, amountRaw })
}

export function assertRheaEvmTransactionSource(
  tx: EvmSourceBinding,
  sender: string,
  fromChain: string
): void {
  const expectedSender = sender.toLowerCase()
  if (
    (tx.from && tx.from.toLowerCase() !== expectedSender) ||
    String(tx.chainId) !== String(fromChain)
  ) {
    throw new Error('RHEA Swap EVM transaction does not match its source account')
  }
}

export function assertRheaEvmSignatureQuote(
  order: {
    readonly chainId: number
    readonly router: string
    readonly quoteId: string
    readonly signingScheme?: string
    readonly domainChainId: unknown
    readonly receiver: unknown
  },
  build: {
    readonly fromChain: string
    readonly router: string
    readonly request: { readonly enableDestinationSwap?: boolean; readonly quoteId?: string }
  },
  parties: SwapParties,
  quote: { readonly id?: string; readonly route: { readonly router: string } }
): void {
  const { sender, recipient = sender } = parties
  const { domainChainId, receiver } = order
  const orderReceiver =
    receiver === '0x0000000000000000000000000000000000000000' ? sender : receiver
  if (
    !/^0x[0-9a-fA-F]{40}$/.test(sender) ||
    order.chainId !== Number(build.fromChain) ||
    order.router !== 'cow' ||
    build.router !== 'cow' ||
    quote.route.router !== 'cow' ||
    (order.signingScheme !== undefined && order.signingScheme !== 'eip712') ||
    (receiver !== undefined &&
      (typeof orderReceiver !== 'string' ||
        orderReceiver.toLowerCase() !== recipient.toLowerCase())) ||
    ((domainChainId !== undefined || build.request.enableDestinationSwap === false) &&
      String(domainChainId) !== String(order.chainId)) ||
    ((quote.id !== undefined || build.request.enableDestinationSwap === false) &&
      order.quoteId !== quote.id) ||
    (build.request.quoteId !== undefined && order.quoteId !== build.request.quoteId)
  ) {
    throw new Error('RHEA Swap signature order does not match its quote')
  }
}

export function parseBoundedString(value: unknown, label: string, maximum: number): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > maximum ||
    value.trim() !== value ||
    /[\u0000-\u001f\u007f-\u009f]/.test(value)
  ) {
    throw new Error(`${label} is invalid`)
  }
  return value
}
