import { ed25519 } from '@noble/curves/ed25519'
import { base58 } from '@scure/base'
import { toHex } from 'viem'
import { RHEA_MCA_MANAGER, RHEA_ZEC_WRAPPER } from '@/config/intents'
import { evmPersonalSignatureRecovers } from '@/infrastructure/chains/evm/evm-message-signature'
import { parseNearAccountId } from '@/core/chains/near/identifiers'
import {
  isOmniTrade,
  parseStoredOmniOptions,
  type SwapBuildDataRaw,
  type SwapBuildRequestRaw
} from '@/core/services/rhea-swap/rhea-swap-protocol'

export function check(condition: unknown, field: string): asserts condition {
  if (!condition) throw new Error(`Invalid Omni Trade ${field}`)
}

export function record(value: unknown): Record<string, unknown> {
  check(value && typeof value === 'object' && !Array.isArray(value), 'payload')
  return value as Record<string, unknown>
}

export function same(left: unknown, right: unknown): boolean {
  if (left === right) return true
  if (!left || !right || typeof left !== 'object' || typeof right !== 'object') return false
  return (
    Array.isArray(left) === Array.isArray(right) &&
    Object.keys(left).length === Object.keys(right).length &&
    Object.entries(left).every(
      ([key, value]) =>
        Object.prototype.hasOwnProperty.call(right, key) && same(value, Reflect.get(right, key))
    )
  )
}

export function json(message: unknown): Record<string, unknown> {
  check(typeof message === 'string' && message.length <= 65536, 'message')
  try {
    const parsed = JSON.parse(message, (_, value) => {
      check(typeof value !== 'number' || Number.isSafeInteger(value), 'message number')
      return value
    })
    const compact = message.replace(/"(?:[^"\\]|\\.)*"|\s+/g, part =>
      part.startsWith('"') ? part : ''
    )
    check(JSON.stringify(parsed) === compact, 'message encoding')
    return record(parsed)
  } catch {
    throw new Error('Invalid Omni Trade message')
  }
}

function address(value: unknown, expected: string): boolean {
  return (
    typeof value === 'string' &&
    (/^0x[\da-f]{40}$/i.test(expected)
      ? value.toLowerCase() === expected.toLowerCase()
      : value === expected)
  )
}

const bscZec = '0x1ba42e5193dfa8b03d15dd1b86a3113bbbef8eeb'
const nearZec = 'zec.omft.near'
const mappedZec = `bnb-${bscZec}.omdep.near`

function units(value: unknown): bigint {
  check(typeof value === 'string' && /^(0|[1-9]\d{0,77})$/.test(value), 'ZEC units')
  return BigInt(value)
}

function readFunctionCall(value: unknown, token: string, method: string, gas: string) {
  const call = record(record(value).FunctionCall)
  check(Array.isArray(call.function_calls), 'ZEC calls')
  const { args, deposit } = record(call.function_calls[0])
  check(
    same(value, {
      FunctionCall: {
        receiver_id: token,
        function_calls: [{ method_name: method, args, deposit, gas }]
      }
    }) &&
      (method === 'storage_deposit' ? units(deposit) <= 1250000000000000000000n : deposit === '1'),
    'ZEC call'
  )
  return json(args)
}

function validateZecIntent(
  intent: Record<string, unknown>,
  raw: SwapBuildDataRaw,
  request: SwapBuildRequestRaw,
  account: string,
  identityKey: string
) {
  const forward = request.fromChain === 'zcash'
  const { nonce, deadline, tx_requests: calls } = intent
  const now = BigInt(Date.now())
  const signing = record(raw.mcaSigning)
  const wallet = { EVM: identityKey.slice(2) }
  check(
    (forward
      ? request.toChain === '56' && request.tokenIn === 'zec' && address(request.tokenOut, bscZec)
      : request.fromChain === '56' &&
        request.toChain === 'zcash' &&
        address(request.tokenIn, bscZec) &&
        request.tokenOut === 'zec') &&
      request.recipient &&
      address(raw.recipient, request.recipient) &&
      address(raw.sender, request.sender) &&
      raw.bridgeMessageRecipient === account &&
      raw.nearToken === nearZec &&
      raw.nearMappedToken === mappedZec &&
      raw.amountIn === request.amountIn &&
      raw.estimatedOut === request.expectedOut &&
      raw.minAmountOut === request.minAmountOut &&
      same(raw.fee, request.fee) &&
      same(intent, { nonce, deadline, tx_requests: calls }) &&
      same(signing.business, intent) &&
      same(json(signing.signerWalletJson), wallet) &&
      units(nonce) >= 0n &&
      units(deadline) > now &&
      units(deadline) <= now + 31n * 60_000n &&
      Array.isArray(calls) &&
      calls.length >= 2 &&
      calls.length <= 4,
    'ZEC route'
  )
  const fee = record(request.fee)
  const entry = record(fee.entry)
  const exit = record(fee.exit)
  const input = units(request.amountIn)
  const output = units(request.expectedOut)
  const near = units(raw.nearAmount)
  const mapped = units(raw.nearMappedAmount)
  check(
    units(request.minAmountOut) > 0n &&
      output >= units(request.minAmountOut) &&
      exit.tokenFee === '0' &&
      units(exit.nativeFee) >= 0n &&
      (forward
        ? near > 0n &&
          near + units(entry.tokenFee) === input &&
          mapped === output &&
          entry.nativeFee === '0'
        : mapped === input &&
          near === output + units(exit.gasFee) + units(exit.protocolFee) &&
          exit.nativeFee === '0' &&
          entry.tokenFee === '0'),
    'ZEC amounts'
  )
  const storageTokens = new Set([nearZec, mappedZec])
  for (const call of calls.slice(0, -2)) {
    const token = record(record(call).FunctionCall).receiver_id
    check(typeof token === 'string' && storageTokens.delete(token), 'ZEC storage token')
    const storage = readFunctionCall(call, token, 'storage_deposit', '5000000000000')
    check(same(storage, { account_id: account, registration_only: true }), 'ZEC storage')
  }
  const conversion = readFunctionCall(
    calls.at(-2),
    forward ? nearZec : mappedZec,
    'ft_transfer_call',
    '85000000000000'
  )
  const bridge = readFunctionCall(
    calls.at(-1),
    forward ? mappedZec : nearZec,
    'ft_transfer_call',
    '60000000000000'
  )
  const converted = forward ? raw.nearMappedAmount : raw.nearAmount
  const destination = json(bridge.msg)
  const recipient = destination.recipient
  check(
    account.endsWith(`.${RHEA_MCA_MANAGER}`) &&
      typeof recipient === 'string' &&
      (forward
        ? recipient.startsWith('bnb:') && address(recipient.slice(4), identityKey)
        : recipient === `zcash:${request.recipient}`) &&
      same(
        { ...conversion, msg: json(conversion.msg) },
        {
          receiver_id: RHEA_ZEC_WRAPPER,
          amount: forward ? raw.nearAmount : raw.nearMappedAmount,
          msg: forward
            ? { type: 'wrap', min_amount_out: converted, wrapped_token_id: mappedZec }
            : { type: 'unwrap', min_amount_out: converted }
        }
      ) &&
      same(
        { ...bridge, msg: destination },
        {
          receiver_id: 'omni.bridge.near',
          amount: converted,
          msg: { fee: '0', native_token_fee: exit.nativeFee, recipient }
        }
      ),
    'ZEC destination'
  )
  if (!forward) {
    check(same(json(raw.bridgeMessage), { b: { s: [intent, ''] }, w: [wallet] }), 'ZEC bridge')
  }
}

function validateIntent(intent: Record<string, unknown>, request: SwapBuildRequestRaw): void {
  const recipient = request.recipient ?? request.sender
  check(
    recipient &&
      request.tokenOut &&
      address(intent.recipient, recipient) &&
      address(intent.tokenOut, request.tokenOut),
    'destination'
  )
  check(
    /^[1-9]\d{0,77}$/.test(request.minAmountOut) && intent.minAmountOut === request.minAmountOut,
    'minimum output'
  )
  const expected: Record<string, unknown> = {
    amountIn: request.amountIn,
    fromChain: request.fromChain,
    toChain: request.toChain,
    quoteId: request.quoteId,
    expectedOut: request.expectedOut,
    quoteMinAmountOut: request.quoteMinAmountOut,
    mcaAccountId: request.mca?.mcaAccountId,
    fee: request.fee
  }
  for (const [key, value] of Object.entries(intent)) {
    if (key === 'recipient' || key === 'tokenOut' || key === 'minAmountOut') continue
    if (key === 'type' || key === 'action' || key === 'kind') {
      check(typeof value === 'string' && /^(?:omni[-_]?trade|swap|trade)$/i.test(value), 'action')
    } else if (key === 'sender' || key === 'tokenIn') {
      check(address(value, request[key]), key)
    } else if (key === 'nonce') {
      check(typeof value === 'string' && /^\d{1,78}$/.test(value), 'nonce')
    } else {
      check(
        Object.prototype.hasOwnProperty.call(expected, key) &&
          typeof value === 'string' &&
          value === expected[key],
        'intent field'
      )
    }
  }
}

export function bindBridge(message: string, intent: Record<string, unknown>, account: string) {
  const bridge = json(message)
  const business = record(bridge.b)
  const slot = business.s
  check(
    Array.isArray(slot) && slot.length === 2 && slot[1] === '' && same(slot[0], intent),
    'signature slot'
  )
  for (const source of [bridge, business]) {
    if ('mcaAccountId' in source) check(source.mcaAccountId === account, 'MCA account')
    check(!('tx_requests' in source || 'actions' in source || 'calls' in source), 'bridge actions')
  }
  return { bridge, slot }
}

export function readSigning(raw: SwapBuildDataRaw, request: SwapBuildRequestRaw) {
  check(
    isOmniTrade(request.router) &&
      isOmniTrade(raw.router) &&
      raw.signingRequest == null &&
      (request.quoteMinAmountOut === undefined ||
        request.quoteMinAmountOut === request.minAmountOut) &&
      (raw.executionType == null ||
        raw.executionType === 'transaction' ||
        raw.executionType === 'mca-message-bridge'),
    'route'
  )
  const signing = record(raw.mcaSigning)
  const signer = record(signing.signer)
  const { mca } = parseStoredOmniOptions({ ...request })
  const expected = mca?.signer
  check(
    expected && typeof signer.chain === 'string' && signer.chain.toLowerCase() === expected.chain,
    'signer'
  )
  const { chain, identityKey } = expected
  check(typeof signer.identityKey === 'string' && typeof identityKey === 'string', 'identity')
  if (chain === 'evm') {
    const key = identityKey.replace(/^0x/i, '').toLowerCase()
    check(
      /^[a-f\d]{40}$/.test(key) &&
        !/^0+$/.test(key) &&
        signer.identityKey.replace(/^0x/i, '').toLowerCase() === key &&
        identityKey.startsWith('0x'),
      'EVM signer'
    )
  } else {
    check(
      identityKey === signer.identityKey &&
        identityKey.length <= 44 &&
        base58.decode(identityKey).length === 32,
      'Solana signer'
    )
  }
  const account = parseNearAccountId(mca?.mcaAccountId)
  const { messageToSign } = signing
  const { bridgeMessageSignaturePath } = raw
  check(
    typeof messageToSign === 'string' &&
      (bridgeMessageSignaturePath === undefined || bridgeMessageSignaturePath === '/b/s/1'),
    'bridge message'
  )
  const intent = json(messageToSign)
  check(Object.keys(intent).length > 0, 'empty intent')
  for (const source of [raw, signing]) {
    if ('mcaAccountId' in source) check(source.mcaAccountId === account, 'MCA account')
  }
  if ('tx_requests' in intent) {
    validateZecIntent(intent, raw, request, account, identityKey)
  } else {
    validateIntent(intent, request)
  }
  return { chain, identityKey, account, messageToSign, intent }
}

export function verifiedSignature(signing: ReturnType<typeof readSigning>, signed: string) {
  const { chain, identityKey, messageToSign } = signing
  check(typeof signed === 'string', 'signature')
  try {
    if (chain === 'evm') {
      const signature = signed.replace(/^0x/i, '')
      check(/^[\da-f]{130}$/i.test(signature), 'signature')
      check(
        evmPersonalSignatureRecovers(identityKey, toHex(messageToSign), `0x${signature}`),
        'signature'
      )
      return signature
    }
    check(
      signed.length <= 88 &&
        ed25519.verify(
          base58.decode(signed),
          new TextEncoder().encode(messageToSign),
          base58.decode(identityKey),
          { zip215: false }
        ),
      'signature'
    )
    return signed
  } catch {
    throw new Error('Invalid Omni Trade signature')
  }
}
