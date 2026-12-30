import type { DisplayedErc20Metadata } from '@/core/chains/evm/displayed-erc20-metadata'
import { deviceOperations, type EvmDeviceVendor } from '@/core/keyring/domain/hardware-capabilities'
import { assertExactKeys } from '@/core/keyring/domain/signing-summary-validation'
import type { LedgerEvmSigningRequest } from '@/core/keyring/protocol/ledger-signing'
import type { DeviceSigningBinding } from './multichain/signing-adapter-common'
import {
  resolveIdentity,
  type EvmIdentityContext
} from '@/infrastructure/chains/evm/evm-account-identity'
import { bytesToBase64, hexToBytes } from '@/lib/bytes'
import {
  createKeystoneEthereumLegacySignRequest,
  createKeystoneEthereumSignRequest,
  parseKeystoneEthereumSignatureCborBase64
} from '@/lib/keystone/ethereum-ur'

export interface EvmDeviceBinding {
  readonly vendor: EvmDeviceVendor
  readonly address: string
  readonly derivationPath: string
  readonly masterFingerprintHex?: string
  readonly publicKey?: string
}

export function assertEvmDeviceUnchanged(signer: EvmDeviceBinding, current: EvmDeviceBinding) {
  if (
    current.address !== signer.address ||
    current.derivationPath !== signer.derivationPath ||
    current.vendor !== signer.vendor ||
    current.masterFingerprintHex !== signer.masterFingerprintHex ||
    current.publicKey !== signer.publicKey
  )
    throw new Error('Hardware signing account changed')
}

export async function resolveEvmDeviceIdentity(
  context: EvmIdentityContext,
  mode: 'main' | 'private',
  resolve: (
    account: EvmIdentityContext['chainAccount'],
    mode: 'main' | 'private'
  ) => Promise<EvmDeviceBinding>
) {
  const { chainAccount, keyDomainSource } = context
  if (keyDomainSource.kind !== 'hardware') throw new Error('Hardware EVM signer is unavailable')
  const signer = await resolve(chainAccount, mode)
  if (
    signer.vendor !== keyDomainSource.vendor ||
    (signer.derivationPath === chainAccount.derivation.path) !== (mode === 'main')
  ) {
    throw new Error('Hardware EVM signer does not match the selected account')
  }
  const identity = await resolveIdentity(context, mode, {
    readHardwarePrivateAddress: async () => signer.address
  })
  if (!identity || identity.identity.value.toLowerCase() !== signer.address.toLowerCase()) {
    throw new Error('Hardware EVM signer does not match the selected account')
  }
  return signer
}

type DevicePayload =
  | { readonly kind: 'transaction'; readonly unsignedTransactionHex: string }
  | { readonly kind: 'personal-sign'; readonly messageHex: string }
  | { readonly kind: 'typed-data'; readonly typedData: Readonly<Record<string, unknown>> }

export type KeystoneEvmSigningRequest = DevicePayload & {
  readonly derivationPath: string
  readonly address: string
  readonly masterFingerprintHex: string
}

export interface EvmDeviceApproval extends DeviceSigningBinding {
  readonly displayTokenMetadata?: readonly DisplayedErc20Metadata[]
}

export type EvmDeviceSignature = Readonly<{ signatureHex: string }>

export type DeviceSign = (
  signer: EvmDeviceBinding,
  payload: DevicePayload,
  approval: EvmDeviceApproval
) => Promise<EvmDeviceSignature>

export function assertDeviceApprovalLive(
  { signal, expiresAt }: Pick<DeviceSigningBinding, 'signal' | 'expiresAt'>,
  now = Date.now
) {
  signal?.throwIfAborted()
  if (!Number.isSafeInteger(expiresAt) || now() >= expiresAt)
    throw new Error('Hardware signing request expired')
}

export function createEvmDeviceSigner(
  resolve: (vendor: string) => DeviceSign | undefined,
  now = Date.now
): DeviceSign {
  return async (signer, payload, approval) => {
    const sign = resolve(signer.vendor)
    const operation =
      payload.kind === 'typed-data'
        ? 'typedData'
        : payload.kind === 'personal-sign'
          ? 'message'
          : 'transaction'
    if (!sign || !deviceOperations(signer.vendor, 'evm')?.[operation])
      throw new Error('Unsupported EVM signing device')
    const { summary, scope } = approval
    const address =
      payload.kind === 'transaction' && summary.schema === 'evm.transaction.v1'
        ? summary.fields.from
        : (payload.kind === 'typed-data' && summary.schema === 'evm.typed-data.v1') ||
            (payload.kind === 'personal-sign' && summary.schema === 'evm.personal-message.v1')
          ? summary.fields.signer
          : undefined
    if (
      summary.review.level === 'blocked' ||
      summary.chainId !== scope.chainId ||
      address?.toLowerCase() !== signer.address.toLowerCase()
    ) {
      throw new Error('Hardware signing request does not match the reviewed account')
    }
    assertDeviceApprovalLive(approval, now)
    const signed = await sign(signer, payload, approval)
    assertDeviceApprovalLive(approval, now)
    await approval.validate()
    assertDeviceApprovalLive(approval, now)
    return signed
  }
}

export interface EvmDeviceTransaction {
  readonly vendor?: EvmDeviceVendor
  readonly ledgerRequest?: Extract<LedgerEvmSigningRequest, { kind: 'transaction' }>
}

export interface EvmTransactionCodec {
  encodeTransaction(unsignedTransactionHex: string, chainId: number, requestId: string): string
  transactionView(unsignedTransactionHex: string): EvmDeviceTransaction
  decodeTransaction(response: string, requestId: string, legacyChainId?: number): string
}

export function encodeKeystoneTransaction(
  input: Parameters<typeof createKeystoneEthereumSignRequest>[0]
) {
  const legacy = !input.unsignedTransactionHex.startsWith('0x02')
  const { cborBase64 } = legacy
    ? createKeystoneEthereumLegacySignRequest(input)
    : createKeystoneEthereumSignRequest(input)
  return { cborBase64, legacy }
}

export function decodeKeystoneSignature(
  response: string,
  requestId: string,
  kind: DevicePayload['kind'],
  legacyChainId?: number
) {
  const signed = parseKeystoneEthereumSignatureCborBase64(
    response,
    legacyChainId === undefined ? kind : 'legacy-transaction'
  )
  if (signed.requestId !== requestId)
    throw new Error('Keystone signature request ID does not match')
  const body = signed.signatureHex.slice(0, 130)
  const recovery = BigInt(`0x${signed.signatureHex.slice(130)}`)
  const parity =
    legacyChainId !== undefined
      ? recovery - 35n - BigInt(legacyChainId) * 2n
      : recovery >= 27n
        ? recovery - 27n
        : recovery
  if (parity !== 0n && parity !== 1n)
    throw new Error('Keystone signature recovery ID does not match')
  return kind === 'transaction' ? `${body}0${parity}` : `${body}${parity === 0n ? '1b' : '1c'}`
}

export function ledgerIdentity(signer: EvmDeviceBinding) {
  if (signer.vendor !== 'ledger' || signer.masterFingerprintHex !== undefined)
    throw new Error('Missing or unsupported EVM device binding')
  return { derivationPath: signer.derivationPath, expectedAddress: signer.address }
}

export function keystoneIdentity(signer: EvmDeviceBinding) {
  const { vendor, derivationPath, address, masterFingerprintHex } = signer
  if (
    vendor !== 'keystone' ||
    typeof masterFingerprintHex !== 'string' ||
    !/^[0-9a-f]{8}$/.test(masterFingerprintHex)
  )
    throw new Error('Missing or unsupported EVM device binding')
  return { derivationPath, address, masterFingerprintHex }
}

type EvmCodec = (signer: EvmDeviceBinding) => EvmTransactionCodec
const codecs = new Map<string, EvmCodec>()

export function registerEvmTransactionCodec(vendor: string, codec: EvmCodec) {
  if (codecs.has(vendor) || !deviceOperations(vendor, 'evm')?.transaction)
    throw new Error('Invalid or duplicate EVM transaction codec')
  codecs.set(vendor, codec)
}

const builtinCodecs: Record<EvmDeviceVendor, EvmCodec> = {
  ledger(signer) {
    const identity = ledgerIdentity(signer)
    return {
      encodeTransaction: unsigned => bytesToBase64(hexToBytes(unsigned)),
      transactionView: unsignedTransactionHex => ({
        vendor: signer.vendor,
        ledgerRequest: Object.freeze({ kind: 'transaction', ...identity, unsignedTransactionHex })
      }),
      decodeTransaction: response => response
    }
  },
  keystone(signer) {
    const identity = keystoneIdentity(signer)
    return {
      encodeTransaction: (unsignedTransactionHex, chainId, requestId) =>
        encodeKeystoneTransaction({ ...identity, unsignedTransactionHex, chainId, requestId })
          .cborBase64,
      transactionView: () => ({}),
      decodeTransaction: (response, requestId, legacyChainId) =>
        decodeKeystoneSignature(response, requestId, 'transaction', legacyChainId)
    }
  }
}

for (const [vendor, codec] of Object.entries(builtinCodecs))
  registerEvmTransactionCodec(vendor, codec)

export function selectEvmDevice(signer: EvmDeviceBinding): EvmTransactionCodec {
  const codec = codecs.get(signer.vendor)
  if (!codec) throw new Error('Unsupported EVM signing device')
  return codec(signer)
}

export function parsePendingDeviceBinding(record: Record<string, unknown>): EvmDeviceBinding {
  const legacy = record.vendor === undefined
  const vendor = legacy ? 'keystone' : record.vendor
  const { address, derivationPath, masterFingerprintHex } = record
  if (
    typeof vendor !== 'string' ||
    !codecs.has(vendor) ||
    typeof derivationPath !== 'string' ||
    !/^m(?:\/(?:0|[1-9][0-9]{0,9})'?){2,16}$/.test(derivationPath) ||
    typeof address !== 'string' ||
    !/^0x[0-9a-f]{40}$/.test(address)
  )
    throw new Error('Invalid pending EVM external signer')
  const fields = ['requestId', 'derivationPath', 'address']
  if (!legacy) {
    fields.push('vendor')
    if (record.mode === 'private') fields.push('mode')
  }
  if (vendor === 'keystone') fields.push('masterFingerprintHex')
  assertExactKeys(record, fields, [], 'Pending EVM external signer')
  const binding = {
    vendor: vendor as EvmDeviceVendor,
    derivationPath,
    address,
    ...(typeof masterFingerprintHex === 'string' && { masterFingerprintHex })
  }
  selectEvmDevice(binding)
  return binding
}
