import { hexToBytes, type Hex } from 'viem'
import {
  assertEvmMessageSignature,
  type HardwareEvmMessageBinding,
  type HardwareEvmMessageRequest
} from '@/infrastructure/keyring/evm-message-signing'
import { parseSigningSummary } from '@/core/keyring/domain'
import { createEvmPersonalMessageSummary } from '@/core/keyring/domain/evm-personal-message-summary'
import {
  assertDeviceApprovalLive,
  assertEvmDeviceUnchanged,
  createEvmDeviceSigner,
  type EvmDeviceApproval,
  type EvmDeviceBinding
} from '@/infrastructure/keyring/evm-device-adapter'
import type { HardwareEvmSigningContextResolver } from '@/infrastructure/keyring/hardware-evm-signing-context'
import { createEvmTypedDataSummary } from '@/infrastructure/keyring/multichain/evm-typed-data-summary'
import { sha256, utf8Bytes } from '@/infrastructure/keyring/multichain/signing-adapter-common'
import { signingAdapter } from './hardware-adapters'

export type {
  HardwareEvmMessageBinding,
  HardwareEvmMessageRequest
} from '@/infrastructure/keyring/evm-message-signing'

const sign = createEvmDeviceSigner(vendor => signingAdapter(vendor)?.evm)

export async function requestHardwareEvmTransactionSignature(
  signer: EvmDeviceBinding,
  unsignedTransactionHex: string,
  binding: EvmDeviceApproval
): Promise<string> {
  const signed = await sign(signer, { kind: 'transaction', unsignedTransactionHex }, binding)
  return signed.signatureHex
}

function messagePayload(request: HardwareEvmMessageRequest, digestHex: string) {
  const { chainId } = request.chainAccount.scope
  const { expectedAddress } = request
  if (request.kind === 'personal-sign') {
    if (
      request.messageHex.length > 2 + 128 * 1024 ||
      !/^0x(?:[0-9a-fA-F]{2})*$/.test(request.messageHex)
    ) {
      throw new Error('Invalid hardware EVM message')
    }
    const messageHex = request.messageHex as Hex
    const bytes = hexToBytes(messageHex)
    return {
      message: { kind: request.kind, messageHex },
      bytes,
      summary: createEvmPersonalMessageSummary(chainId, expectedAddress, bytes, digestHex)
    }
  }
  if (request.kind !== 'typed-data' || request.typedDataJson.length > 256 * 1024) {
    throw new Error('Invalid hardware EVM typed data')
  }
  const typedData = JSON.parse(request.typedDataJson) as Readonly<Record<string, unknown>>
  if (!typedData || typeof typedData !== 'object' || Array.isArray(typedData)) {
    throw new Error('Invalid hardware EVM typed data')
  }
  return {
    message: { kind: request.kind, typedData },
    bytes: utf8Bytes(request.typedDataJson),
    summary: createEvmTypedDataSummary(chainId, expectedAddress, typedData)
  }
}

export function hardwareEvmMessageSummary(request: HardwareEvmMessageRequest, digestHex: string) {
  return messagePayload(request, digestHex).summary
}

export async function requestHardwareEvmMessageSignature(
  resolver: Pick<HardwareEvmSigningContextResolver, 'resolve'>,
  request: HardwareEvmMessageRequest,
  binding: HardwareEvmMessageBinding,
  signMessage = sign,
  now = Date.now
): Promise<{ readonly signatureHex: string }> {
  const { chainAccount, mode, expectedAddress } = request
  const { scope } = chainAccount
  assertDeviceApprovalLive(binding, now)
  if (mode !== 'main' && mode !== 'private') throw new Error('Invalid EVM execution mode')
  const { message, bytes, summary } = messagePayload(request, binding.payloadFingerprint.digestHex)
  const reviewed = parseSigningSummary(binding.summary, {
    chainId: scope.chainId,
    family: 'evm',
    operation: 'message'
  })
  const digestHex = await sha256(bytes)
  if (
    binding.payloadFingerprint.algorithm !== 'sha256' ||
    binding.payloadFingerprint.digestHex !== digestHex ||
    JSON.stringify(summary) !== JSON.stringify(reviewed)
  ) {
    throw new Error('Hardware message does not match the review')
  }
  assertDeviceApprovalLive(binding, now)
  const signer: EvmDeviceBinding = await resolver.resolve(chainAccount, mode)
  if (signer.address.toLowerCase() !== expectedAddress.toLowerCase()) {
    throw new Error('Hardware account does not match the reviewed signer')
  }
  const approval: EvmDeviceApproval = {
    ...binding,
    scope,
    summary,
    payloadFingerprint: { algorithm: 'sha256', digestHex }
  }
  const { signatureHex } = await signMessage(signer, message, approval)
  assertEvmMessageSignature(
    message,
    signer.address,
    signatureHex,
    'Hardware signature does not match the reviewed message'
  )
  assertDeviceApprovalLive(binding, now)
  assertEvmDeviceUnchanged(signer, await resolver.resolve(chainAccount, mode))
  await approval.validate()
  assertDeviceApprovalLive(binding, now)
  return Object.freeze({ signatureHex })
}
