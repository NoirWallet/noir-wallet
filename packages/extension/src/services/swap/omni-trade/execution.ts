import { base58, base64 } from '@scure/base'
import { VersionedTransaction } from '@solana/web3.js'
import { decodeFunctionData, encodeFunctionData, erc20Abi, parseAbi, zeroAddress } from 'viem'
import { isEvmNativeQuoteAddress } from '@/core/transactions/rhea-swap-binding'
import { isZcashPaymentAddress } from '@/core/zcash/address'
import {
  assertSingleStepSwap,
  normalizeBuild,
  type SwapBuild,
  type SwapBuildDataRaw,
  type SwapBuildRequestRaw,
  type SwapExecution
} from '@/services/clients/crosschain-dex/protocol'
import { parseCanonicalBase64 } from '@/infrastructure/chains/solana/solana-rpc-codecs'
import {
  bindBridge,
  check,
  json,
  readSigning,
  record,
  same,
  verifiedSignature
} from '@/services/swap/omni-trade/protocol'

const bridgeAbi = parseAbi(['function initTransfer(address,uint128,uint128,uint128,string,string)'])

function evmCall(
  build: SwapBuild,
  request: SwapBuildRequestRaw,
  account: string,
  message?: string
) {
  const execution = build.execution
  check(execution.kind === 'evm-transaction', 'EVM execution')
  const { tx, approval } = execution
  const sender = request.sender.toLowerCase()
  const target = tx.to.toLowerCase() as `0x${string}`
  const native = isEvmNativeQuoteAddress(build.fromChain, request.tokenIn)
  const token = native ? zeroAddress : request.tokenIn.toLowerCase()
  check(
    target !== zeroAddress && target !== token && (!tx.from || tx.from.toLowerCase() === sender),
    'bridge target or sender'
  )
  const data = tx.data.toLowerCase() as `0x${string}`
  let args
  try {
    args = decodeFunctionData({ abi: bridgeAbi, data }).args
  } catch {
    throw new Error('Invalid Omni Trade bridge call')
  }
  const [asset, amount, fee, nativeFee, recipient, payload] = args
  if (request.fromChain === '56' && request.toChain === 'zcash' && request.fee != null) {
    const entry = record(record(request.fee).entry)
    check(
      target === '0x073c8a225c8cf9d3f9157f5c1a1dbe02407f5720' &&
        fee.toString() === entry.tokenFee &&
        nativeFee.toString() === entry.nativeFee,
      'ZEC bridge fees or target'
    )
  }
  check(
    asset.toLowerCase() === token &&
      amount > 0n &&
      amount.toString() === request.amountIn &&
      fee < amount &&
      BigInt(tx.value) === nativeFee + (native ? amount : 0n) &&
      recipient === `near:${account}` &&
      (message === undefined || same(json(payload), json(message))) &&
      encodeFunctionData({ abi: bridgeAbi, functionName: 'initTransfer', args }) === data,
    'bridge parameters'
  )
  if (approval) {
    const declared = record(build.raw.approve).spender
    const call = approval.tx
    check(
      !native &&
        call.to.toLowerCase() === token &&
        call.value === '0' &&
        (!call.from || call.from.toLowerCase() === sender) &&
        (declared === undefined ||
          (typeof declared === 'string' && declared.toLowerCase() === target)) &&
        approval.spender.toLowerCase() === target &&
        call.data.toLowerCase() ===
          encodeFunctionData({
            abi: erc20Abi,
            functionName: 'approve',
            args: [target, amount]
          }),
      'approval'
    )
  }
  return {
    message: payload,
    call: { target, params: args.slice(0, 5), approval: Boolean(approval) }
  }
}

function solanaCall(
  execution: Extract<SwapExecution, { kind: 'solana-transaction' }>,
  sender: string,
  message: string
) {
  const { transaction, format, metadata } = execution
  check(format === 'base64', 'Solana format')
  const bytes = parseCanonicalBase64(transaction, 1232, 'Omni Trade transaction')
  const wire = VersionedTransaction.deserialize(bytes)
  const body = wire.message
  const tables = body.addressTableLookups.map(item => item.accountKey.toBase58())
  check(
    base64.encode(wire.serialize()) === transaction &&
      wire.signatures.length === 1 &&
      wire.signatures[0].every(byte => byte === 0) &&
      body.staticAccountKeys[0]?.toBase58() === sender &&
      (metadata?.version === undefined ||
        metadata.version === (body.version === 0 ? 'v0' : 'legacy')) &&
      (metadata?.recentBlockhash === undefined ||
        metadata.recentBlockhash === body.recentBlockhash) &&
      (metadata?.transactionSize === undefined || metadata.transactionSize === bytes.length) &&
      (metadata?.addressLookupTableAddresses === undefined ||
        same(metadata.addressLookupTableAddresses, tables)),
    'Solana transaction'
  )
  const encoded = new TextEncoder().encode(message)
  let messageIndex = -1
  for (const [index, instruction] of body.compiledInstructions.entries()) {
    const data = instruction.data
    const offset = data.length - encoded.length
    if (offset < 4 || !encoded.every((byte, index) => data[offset + index] === byte)) continue
    check(
      messageIndex === -1 &&
        new DataView(data.buffer, data.byteOffset).getUint32(offset - 4, true) === encoded.length,
      'Solana bridge message'
    )
    const prefix = data.slice(0, offset - 4)
    if (body.version === 'legacy') body.instructions[index].data = base58.encode(prefix)
    else body.compiledInstructions[index].data = prefix
    messageIndex = index
  }
  check(messageIndex !== -1, 'Solana bridge instruction')
  return { message, call: { messageIndex, body: base64.encode(body.serialize()) } }
}

function validateCall(
  build: SwapBuild,
  request: SwapBuildRequestRaw,
  account: string,
  message?: string
) {
  check(
    build.fromChain === request.fromChain &&
      build.toChain === request.toChain &&
      build.amountIn === request.amountIn,
    'route'
  )
  const { orderId, statusRouter, deposit } = build.raw
  if (orderId != null) check(build.order?.orderId === orderId, 'order ID')
  if (statusRouter != null && build.order)
    check(build.order.router === statusRouter, 'order router')
  if (deposit != null) {
    const details = record(deposit)
    if (details.orderId != null) check(details.orderId === build.order?.orderId, 'deposit order ID')
    if (details.depositAddress != null)
      check(details.depositAddress === build.deposit?.depositAddress, 'deposit address')
  }
  if (build.execution.kind === 'solana-transaction') {
    check(message, 'unverifiable Solana bridge message')
    check(build.raw.approve == null && build.raw.needsApprove !== true, 'Solana approval')
    return solanaCall(build.execution, request.sender, message)
  }
  return evmCall(build, request, account, message)
}

function review(raw: SwapBuildDataRaw, request: SwapBuildRequestRaw, executionId: string) {
  const signing = readSigning(raw, request)
  const template =
    raw.bridgeTransactionTemplate == null ? {} : record(raw.bridgeTransactionTemplate)
  const tx = raw.unsignedTx ?? template.unsignedTxTemplate ?? raw.tx
  const approve = template.approve ?? raw.approve
  for (const candidate of [raw.unsignedTx, template.unsignedTxTemplate, raw.tx]) {
    check(candidate == null || same(candidate, tx), 'conflicting bridge templates')
  }
  check(raw.approve == null || same(approve, raw.approve), 'conflicting approvals')
  if (request.fromChain === 'zcash') {
    check(
      request.tokenIn === 'zec' &&
        request.amountIn !== '0' &&
        raw.amountIn === request.amountIn &&
        raw.needsApprove !== true &&
        approve == null &&
        (raw.fromChain == null || raw.fromChain === request.fromChain) &&
        (raw.toChain == null || raw.toChain === request.toChain),
      'Zcash source'
    )
    if (raw.bridgeMessage != null) {
      check(typeof raw.bridgeMessage === 'string', 'bridge message')
      bindBridge(raw.bridgeMessage, signing.intent, signing.account)
    }
    if (tx != null) {
      const transfer = record(tx)
      check(
        (transfer.kind === 'zcash_transfer' || transfer.kind === 'utxo_transfer') &&
          transfer.amount === request.amountIn &&
          (transfer.decimals === undefined || transfer.decimals === 8),
        'Zcash template'
      )
    }
    const deposit = tx == null ? undefined : record(tx).depositAddress
    if (deposit != null) check(isZcashPaymentAddress(deposit, 'mainnet'), 'Zcash deposit')
    return { signing, approve, deposit, slot: null }
  }
  const payload = { ...raw, tx, approve, executionType: 'transaction', mcaSigning: undefined }
  const build = normalizeBuild(payload, executionId, request)
  check(raw.bridgeMessage === undefined || typeof raw.bridgeMessage === 'string', 'bridge message')
  const { call, message } = validateCall(build, request, signing.account, raw.bridgeMessage)
  const { bridge, slot } = bindBridge(message, signing.intent, signing.account)
  return { signing, call, approve, bridge, slot }
}

export function validateOmniTradeSigning(
  raw: SwapBuildDataRaw,
  request: SwapBuildRequestRaw
): void {
  review(raw, request, 'review')
}

function finalizedPayload(
  raw: SwapBuildDataRaw,
  result: unknown,
  approve: unknown,
  request: SwapBuildRequestRaw
) {
  const response = record(result)
  const wrapped = 'tx' in response
  assertSingleStepSwap(response)
  check(
    response.signingRequest == null &&
      response.mcaSigning == null &&
      (response.executionType == null || response.executionType === 'transaction'),
    'finalized execution'
  )
  const payload: SwapBuildDataRaw = {
    ...raw,
    executionType: 'transaction',
    tx: wrapped ? response.tx : response,
    approve: 'approve' in response ? response.approve : approve
  }
  for (const key of [
    'mcaSigning',
    'bridgeMessage',
    'bridgeMessageSignaturePath',
    'bridgeTransactionTemplate',
    'unsignedTx'
  ])
    delete payload[key]
  const reviewed: SwapBuildDataRaw = { ...request, chainType: 'cross-chain', ...raw }
  for (const key of [
    'router',
    'fromChain',
    'toChain',
    'chainType',
    'isCrossChain',
    'tokenIn',
    'tokenOut',
    'amountIn',
    'estimatedOut',
    'minAmountOut',
    'quoteId',
    'needsApprove',
    'sender',
    'recipient',
    'fee',
    'mca',
    'quoteMinAmountOut'
  ]) {
    if (key in response) check(same(response[key], reviewed[key]), `finalized ${key}`)
  }
  for (const key of ['orderId', 'statusRouter', 'deposit']) {
    if (response[key] == null) continue
    check(raw[key] == null || same(raw[key], response[key]), `finalized ${key}`)
    payload[key] = response[key]
  }
  return payload
}

export async function prepareOmniTradeExecution(input: {
  raw: SwapBuildDataRaw
  request: SwapBuildRequestRaw
  executionId: string
  signMessage: (message: string) => Promise<string>
  finalize: (body: { signature: string; mcaSigning: { messageToSign: string } }) => Promise<unknown>
}): Promise<SwapBuild> {
  const { executionId, signMessage, finalize } = input
  const raw = structuredClone(input.raw)
  const request = structuredClone(input.request)
  const reviewed = review(raw, request, executionId)
  const { signing, approve, slot } = reviewed
  const { messageToSign } = signing
  const signature = verifiedSignature(signing, await signMessage(messageToSign))
  const result = await finalize({ signature, mcaSigning: { messageToSign } })
  const build = normalizeBuild(
    finalizedPayload(raw, result, approve, request),
    executionId,
    request
  )
  if (slot === null) {
    const { execution } = build
    check(
      execution.kind === 'zcash-transfer' &&
        build.fromChain === request.fromChain &&
        build.toChain === request.toChain &&
        build.amountIn === request.amountIn &&
        execution.amount === request.amountIn &&
        build.tokenIn.address === request.tokenIn &&
        build.tokenIn.decimals === 8 &&
        build.raw.approve == null &&
        build.raw.needsApprove !== true &&
        isZcashPaymentAddress(execution.depositAddress, 'mainnet') &&
        [
          reviewed.deposit,
          build.deposit?.depositAddress,
          raw.depositAddress,
          record(result).depositAddress
        ].every(address => address == null || address === execution.depositAddress),
      'finalized Zcash deposit'
    )
    return build
  }
  slot[1] = signature
  const finalized = validateCall(build, request, signing.account, JSON.stringify(reviewed.bridge))
  check(same(reviewed.call, finalized.call), 'finalized bridge transaction')
  return build
}
