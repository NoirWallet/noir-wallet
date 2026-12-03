import { secp256k1 } from '@noble/curves/secp256k1'
import { encodeFunctionData, keccak256, type Address, type Hex } from 'viem'
import { hashAuthorization } from 'viem/utils'

import { EvmGasPaymentError } from './errors'
import {
  getUserOperationHash,
  getUserOperationTypedData,
  toPackedUserOperation,
  type UserOperation
} from 'viem/account-abstraction'

export const MAX_UINT256 = (1n << 256n) - 1n

const ESTIMATION_SIGNATURE =
  '0xfffffffffffffffffffffffffffffff0000000000000000000000000000000007aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa1c' as const

/** Unpacked factory sentinel. The bundler packs it into the EntryPoint v0.8 initCode prefix. */
const EIP7702_INIT_CODE_FACTORY = '0x7702' as const

const executeBatchAbi = [
  {
    name: 'executeBatch',
    type: 'function',
    stateMutability: 'nonpayable',
    inputs: [
      {
        name: 'calls',
        type: 'tuple[]',
        components: [
          { name: 'target', type: 'address' },
          { name: 'value', type: 'uint256' },
          { name: 'data', type: 'bytes' }
        ]
      }
    ],
    outputs: []
  }
] as const

const erc20Abi = [
  {
    name: 'approve',
    type: 'function',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'spender', type: 'address' },
      { name: 'amount', type: 'uint256' }
    ],
    outputs: [{ name: '', type: 'bool' }]
  },
  {
    name: 'transfer',
    type: 'function',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'to', type: 'address' },
      { name: 'amount', type: 'uint256' }
    ],
    outputs: [{ name: '', type: 'bool' }]
  },
  {
    name: 'balanceOf',
    type: 'function',
    stateMutability: 'view',
    inputs: [{ name: 'account', type: 'address' }],
    outputs: [{ name: '', type: 'uint256' }]
  },
  {
    name: 'allowance',
    type: 'function',
    stateMutability: 'view',
    inputs: [
      { name: 'owner', type: 'address' },
      { name: 'spender', type: 'address' }
    ],
    outputs: [{ name: '', type: 'uint256' }]
  }
] as const

const entryPointNonceAbi = [
  {
    name: 'getNonce',
    type: 'function',
    stateMutability: 'view',
    inputs: [
      { name: 'sender', type: 'address' },
      { name: 'key', type: 'uint192' }
    ],
    outputs: [{ name: '', type: 'uint256' }]
  }
] as const

export interface SponsoredTransferCall {
  readonly kind: 'native' | 'erc20'
  readonly recipient: Address
  readonly amount: bigint
  readonly token?: Address
}

export interface SponsoredCall {
  readonly target: Address
  readonly value: bigint
  readonly data: Hex
}

/** Approval amounts included in executeBatch. Estimation uses max uint256, never the final userOp. */
export function sponsoredApprovalAmounts(input: {
  readonly allowance: bigint
  readonly feeAmount: bigint
  readonly approveResetRequired: boolean
  readonly forEstimation: boolean
}): readonly bigint[] {
  const target = input.forEstimation ? MAX_UINT256 : input.feeAmount
  if (target < 0n || input.allowance < 0n) throw new Error('Invalid sponsored approval amount')
  if (input.allowance >= target) return Object.freeze([])
  const amounts: bigint[] = []
  if (input.approveResetRequired && input.allowance !== 0n) amounts.push(0n)
  amounts.push(target)
  return Object.freeze(amounts)
}

export function buildSponsoredCalls(input: {
  readonly paymaster: Address
  readonly feeToken: Address
  readonly allowance: bigint
  readonly feeAmount: bigint
  readonly approveResetRequired: boolean
  readonly transfer: SponsoredTransferCall
  readonly forEstimation: boolean
}): readonly SponsoredCall[] {
  const approvals = sponsoredApprovalAmounts(input)
  const calls: SponsoredCall[] = approvals.map(amount =>
    Object.freeze({
      target: input.feeToken,
      value: 0n,
      data: encodeFunctionData({
        abi: erc20Abi,
        functionName: 'approve',
        args: [input.paymaster, amount]
      })
    })
  )
  if (input.transfer.kind === 'native') {
    calls.push(
      Object.freeze({
        target: input.transfer.recipient,
        value: input.transfer.amount,
        data: '0x'
      })
    )
  } else {
    if (!input.transfer.token) throw new Error('ERC-20 transfer is missing its token')
    calls.push(
      Object.freeze({
        target: input.transfer.token,
        value: 0n,
        data: encodeFunctionData({
          abi: erc20Abi,
          functionName: 'transfer',
          args: [input.transfer.recipient, input.transfer.amount]
        })
      })
    )
  }
  return Object.freeze(calls)
}

export function encodeSponsoredCallData(calls: readonly SponsoredCall[]): Hex {
  return encodeFunctionData({
    abi: executeBatchAbi,
    functionName: 'executeBatch',
    args: [calls.map(call => ({ target: call.target, value: call.value, data: call.data }))]
  })
}

export function encodeEntryPointNonceCall(sender: Address): Hex {
  return encodeFunctionData({
    abi: entryPointNonceAbi,
    functionName: 'getNonce',
    args: [sender, 0n]
  })
}

export function encodeErc20BalanceCall(account: Address): Hex {
  return encodeFunctionData({
    abi: erc20Abi,
    functionName: 'balanceOf',
    args: [account]
  })
}

export function encodeErc20AllowanceCall(owner: Address, spender: Address): Hex {
  return encodeFunctionData({
    abi: erc20Abi,
    functionName: 'allowance',
    args: [owner, spender]
  })
}

export interface Eip7702Authorization {
  readonly chainId: number
  readonly address: Address
  readonly nonce: number
  readonly yParity: 0 | 1
  readonly r: Hex
  readonly s: Hex
}

/** Recovers the signer without viem's dynamic import, which service workers reject. */
export function recoverSponsoredAuthorizationAddress(authorization: Eip7702Authorization): Address {
  const hash = hashAuthorization({
    chainId: authorization.chainId,
    address: authorization.address,
    nonce: authorization.nonce
  })
  try {
    const publicKey = secp256k1.Signature.fromCompact(
      `${authorization.r.slice(2)}${authorization.s.slice(2)}`
    )
      .addRecoveryBit(authorization.yParity)
      .recoverPublicKey(hash.slice(2))
      .toHex(false)
    return `0x${keccak256(`0x${publicKey.slice(2)}` as Hex).slice(-40)}`
  } catch {
    throw new EvmGasPaymentError('account-rejected', 'The fee payment was rejected.')
  }
}

export interface BuiltSponsoredUserOperation {
  /** viem object used for the EntryPoint hash. Factory is set only with an authorization. */
  readonly forHash: UserOperation<'0.8'>
  /** Bundler fields. Factory is omitted; the sender is the EOA. */
  readonly wire: Readonly<Record<string, string | Readonly<Record<string, string>>>>
  readonly callData: Hex
  readonly approveAmount: bigint | null
}

function hexQuantity(value: bigint): string {
  if (value < 0n) throw new Error('Invalid user operation quantity')
  return `0x${value.toString(16)}`
}

function jsonSafe(value: unknown): unknown {
  if (typeof value === 'bigint') return value.toString(10)
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return value
  }
  if (Array.isArray(value)) return value.map(item => jsonSafe(item))
  if (value && typeof value === 'object') {
    const record: Record<string, unknown> = {}
    for (const [key, item] of Object.entries(value)) record[key] = jsonSafe(item)
    return record
  }
  throw new Error('User operation typed data cannot be encoded')
}

/**
 * Hash initCode matches the EntryPoint. With an authorization, the signed initCode is the
 * delegate address and the wire userOp carries the 0x7702 marker plus eip7702Auth.
 * Without one, initCode is empty.
 */
export function buildSponsoredUserOperation(input: {
  readonly sender: Address
  readonly nonce: bigint
  readonly callData: Hex
  readonly gas: {
    readonly preVerificationGas: bigint
    readonly verificationGasLimit: bigint
    readonly callGasLimit: bigint
    readonly paymasterVerificationGasLimit: bigint
    readonly paymasterPostOpGasLimit: bigint
  }
  readonly maxFeePerGas: bigint
  readonly maxPriorityFeePerGas: bigint
  readonly paymaster: Address
  readonly paymasterData: Hex
  readonly signature?: Hex
  readonly authorization?: Eip7702Authorization | null
  readonly approveAmount: bigint | null
}): BuiltSponsoredUserOperation {
  const signature = input.signature ?? ESTIMATION_SIGNATURE
  const forHash: UserOperation<'0.8'> = {
    sender: input.sender,
    nonce: input.nonce,
    callData: input.callData,
    callGasLimit: input.gas.callGasLimit,
    verificationGasLimit: input.gas.verificationGasLimit,
    preVerificationGas: input.gas.preVerificationGas,
    maxFeePerGas: input.maxFeePerGas,
    maxPriorityFeePerGas: input.maxPriorityFeePerGas,
    paymaster: input.paymaster,
    paymasterVerificationGasLimit: input.gas.paymasterVerificationGasLimit,
    paymasterPostOpGasLimit: input.gas.paymasterPostOpGasLimit,
    paymasterData: input.paymasterData,
    signature,
    ...(input.authorization
      ? {
          factory: '0x7702' as Address,
          factoryData: '0x' as Hex,
          authorization: input.authorization
        }
      : {})
  }
  const wire: Record<string, string | Readonly<Record<string, string>>> = {
    sender: input.sender,
    nonce: hexQuantity(input.nonce),
    callData: input.callData,
    callGasLimit: hexQuantity(input.gas.callGasLimit),
    verificationGasLimit: hexQuantity(input.gas.verificationGasLimit),
    preVerificationGas: hexQuantity(input.gas.preVerificationGas),
    maxFeePerGas: hexQuantity(input.maxFeePerGas),
    maxPriorityFeePerGas: hexQuantity(input.maxPriorityFeePerGas),
    paymaster: input.paymaster,
    paymasterVerificationGasLimit: hexQuantity(input.gas.paymasterVerificationGasLimit),
    paymasterPostOpGasLimit: hexQuantity(input.gas.paymasterPostOpGasLimit),
    paymasterData: input.paymasterData,
    signature
  }
  if (input.authorization) {
    wire.factory = EIP7702_INIT_CODE_FACTORY
    wire.factoryData = '0x'
    wire.eip7702Auth = Object.freeze({
      chainId: hexQuantity(BigInt(input.authorization.chainId)),
      address: input.authorization.address,
      nonce: hexQuantity(BigInt(input.authorization.nonce)),
      yParity: hexQuantity(BigInt(input.authorization.yParity)),
      r: input.authorization.r,
      s: input.authorization.s
    })
  }
  return Object.freeze({
    forHash,
    wire: Object.freeze(wire),
    callData: input.callData,
    approveAmount: input.approveAmount
  })
}

export function sponsoredUserOperationHash(input: {
  readonly chainId: number
  readonly entryPoint: Address
  readonly userOperation: UserOperation<'0.8'>
}): Hex {
  return getUserOperationHash({
    chainId: input.chainId,
    entryPointAddress: input.entryPoint,
    entryPointVersion: '0.8',
    userOperation: input.userOperation
  })
}

const PACKED_FIELDS = [
  'sender',
  'nonce',
  'initCode',
  'callData',
  'accountGasLimits',
  'preVerificationGas',
  'gasFees',
  'paymasterAndData'
] as const

/** EIP-712 JSON for the existing typed-data prepare/confirm path. Domain is ERC4337 / 1 / chainId / EntryPoint. */
export function sponsoredUserOperationTypedDataJson(input: {
  readonly chainId: number
  readonly entryPoint: Address
  readonly userOperation: UserOperation<'0.8'>
}): string {
  const typed = getUserOperationTypedData({
    chainId: input.chainId,
    entryPointAddress: input.entryPoint,
    userOperation: input.userOperation
  })
  const packed = toPackedUserOperation(input.userOperation, { forHash: true })
  const message: Record<string, unknown> = {}
  for (const field of PACKED_FIELDS) message[field] = packed[field]
  const document = {
    types: {
      EIP712Domain: [
        { name: 'name', type: 'string' },
        { name: 'version', type: 'string' },
        { name: 'chainId', type: 'uint256' },
        { name: 'verifyingContract', type: 'address' }
      ],
      PackedUserOperation: typed.types.PackedUserOperation
    },
    primaryType: 'PackedUserOperation',
    domain: {
      name: 'ERC4337',
      version: '1',
      chainId: input.chainId,
      verifyingContract: input.entryPoint
    },
    message
  }
  return JSON.stringify(jsonSafe(document))
}

export function estimationAuthorization(input: {
  readonly chainId: number
  readonly delegate: Address
  readonly nonce: bigint
}): Eip7702Authorization {
  if (!Number.isSafeInteger(input.chainId) || input.chainId <= 0) {
    throw new Error('Invalid authorization chain')
  }
  if (input.nonce < 0n || input.nonce > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new Error('Invalid authorization nonce')
  }
  return Object.freeze({
    chainId: input.chainId,
    address: input.delegate,
    nonce: Number(input.nonce),
    yParity: 0,
    r: `0x${'11'.repeat(32)}`,
    s: `0x${'22'.repeat(32)}`
  })
}
