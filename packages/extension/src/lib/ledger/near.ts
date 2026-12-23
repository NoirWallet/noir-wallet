import {
  Apdu,
  type DeviceManagementKit,
  type DeviceSessionId
} from '@ledgerhq/device-management-kit'
import { ed25519 } from '@noble/curves/ed25519'
import { base64ToBytes, bytesToBase64 } from '@/lib/bytes'
import {
  ledgerNearIncognitoPath,
  validateLedgerNearDerivationPath
} from '@/core/wallet/ledger-derivation-path'
import { isDevelopmentBuild } from '@/config/build-channel'
import { parseChainId } from '@/core/chains/registry'
import type { IncognitoDeviceRequest, NearDeviceProof } from '@/lib/hardware-incognito-device'
import { nearPublicKeyFromImplicitAccountId, parseNearPublicKey } from '@/core/chains/near'
import type {
  LedgerNearSigningRequest,
  LedgerNearSigningResponse
} from '@/core/keyring/protocol/ledger-signing'
import {
  getLedgerDeviceName,
  openLedgerApp,
  type LedgerSessionOptions,
  withLedgerSession
} from './device'
import {
  ledgerNearPathBytes,
  ledgerNearPublicKeyParameters,
  supportsLedgerNearDelegateAction
} from './near-model'

const NEAR_CLA = 0x80
const GET_PUBLIC_KEY = 4
const GET_VERSION = 6
const CHUNK_SIZE = 123
const MAINNET_APP_NETWORK = 0x57
const NEP413_PREFIX = [0x9d, 0x01, 0x00, 0x80]
const NEP366_PREFIX = [0x6e, 0x01, 0x00, 0x40]
const NEAR_LEDGER_SIGN = {
  'near-transaction': { instruction: 2, prefix: null },
  'near-nep413-message': { instruction: 7, prefix: NEP413_PREFIX },
  'near-delegate-action': { instruction: 8, prefix: NEP366_PREFIX }
} as const

export interface LedgerNearAccountExport {
  readonly path: string
  readonly publicKey: string
  readonly address: string
  readonly deviceModel: string
  readonly deviceName: string
  readonly appVersion: string
}

export type {
  LedgerNearSigningRequest,
  LedgerNearSigningResponse
} from '@/core/keyring/protocol/ledger-signing'

export type LedgerNearDeviceOptions = LedgerSessionOptions

function normalizePath(path: string): string {
  return validateLedgerNearDerivationPath(path.startsWith('m/') ? path : `m/${path}`)
}

async function sendNearApdu(
  dmk: DeviceManagementKit,
  sessionId: DeviceSessionId,
  instruction: number,
  p1: number,
  data: Uint8Array,
  signal?: AbortSignal,
  p2 = MAINNET_APP_NETWORK
): Promise<Uint8Array> {
  signal?.throwIfAborted()
  const response = await dmk.sendApdu({
    sessionId,
    apdu: new Apdu(NEAR_CLA, instruction, p1, p2, data).getRawApdu()
  })
  signal?.throwIfAborted()
  if (response.statusCode[0] !== 0x90 || response.statusCode[1] !== 0x00) {
    const status = [...response.statusCode].map(byte => byte.toString(16).padStart(2, '0')).join('')
    throw Object.assign(new Error(`Ledger NEAR app rejected the request (0x${status})`), {
      statusCode: status
    })
  }
  return response.data
}

async function readNearPublicKey(
  dmk: DeviceManagementKit,
  sessionId: DeviceSessionId,
  path: string,
  displayAndConfirm: boolean,
  signal?: AbortSignal
): Promise<Uint8Array> {
  const { p1, data } = ledgerNearPublicKeyParameters(path, displayAndConfirm)
  return sendNearApdu(dmk, sessionId, GET_PUBLIC_KEY, p1, data, signal)
}

async function assertNearApp(
  dmk: DeviceManagementKit,
  sessionId: DeviceSessionId,
  signal?: AbortSignal,
  onInteraction?: (interaction: string) => void
): Promise<string> {
  const appVersion = await openLedgerApp(dmk, sessionId, 'NEAR', signal, onInteraction)
  await sendNearApdu(dmk, sessionId, GET_VERSION, 0, new Uint8Array(), signal, 0)
  return appVersion
}

function nearPublicKey(bytes: Uint8Array): string {
  if (bytes.byteLength !== 32) throw new Error('Ledger returned an invalid NEAR public key')
  const implicitAccountId = [...bytes].map(byte => byte.toString(16).padStart(2, '0')).join('')
  return nearPublicKeyFromImplicitAccountId(implicitAccountId)
}

export async function exportLedgerNearAccount(
  path: string,
  options: LedgerNearDeviceOptions
): Promise<LedgerNearAccountExport> {
  const normalizedPath = normalizePath(path)
  return withLedgerSession(options, async ({ dmk, sessionId, device }) => {
    const appVersion = await assertNearApp(dmk, sessionId, options.signal, options.onInteraction)
    const publicKeyBytes = await readNearPublicKey(
      dmk,
      sessionId,
      normalizedPath,
      true,
      options.signal
    )
    const publicKey = nearPublicKey(publicKeyBytes)
    return Object.freeze({
      path: normalizedPath,
      publicKey,
      address: [...publicKeyBytes].map(byte => byte.toString(16).padStart(2, '0')).join(''),
      deviceModel: device.deviceModel.model,
      deviceName: getLedgerDeviceName(device.deviceModel.model, device.name),
      appVersion
    })
  })
}

export async function exportLedgerNearAccounts(
  paths: readonly string[],
  options: LedgerNearDeviceOptions
): Promise<readonly LedgerNearAccountExport[]> {
  const normalizedPaths = paths.map(normalizePath)
  if (normalizedPaths.length === 0) return []
  return withLedgerSession(options, async ({ dmk, sessionId, device }) => {
    const appVersion = await assertNearApp(dmk, sessionId, options.signal, options.onInteraction)
    const results: LedgerNearAccountExport[] = []
    for (const path of normalizedPaths) {
      options.signal?.throwIfAborted()
      const publicKeyBytes = await readNearPublicKey(dmk, sessionId, path, false, options.signal)
      const publicKey = nearPublicKey(publicKeyBytes)
      results.push(
        Object.freeze({
          path,
          publicKey,
          address: [...publicKeyBytes].map(byte => byte.toString(16).padStart(2, '0')).join(''),
          deviceModel: device.deviceModel.model,
          deviceName: getLedgerDeviceName(device.deviceModel.model, device.name),
          appVersion
        })
      )
    }
    return results
  })
}

export async function signLedgerNearRequest(
  request: LedgerNearSigningRequest,
  options: LedgerNearDeviceOptions
): Promise<LedgerNearSigningResponse> {
  const payload = parseNearPayload(request)
  return withLedgerSession(options, async ({ dmk, sessionId }) => {
    const appVersion = await assertNearApp(dmk, sessionId, options.signal, options.onInteraction)
    if (payload.kind === 'near-delegate-action' && !supportsLedgerNearDelegateAction(appVersion)) {
      throw new Error('Update the Ledger NEAR app to 2.0.0 or later to sign delegate actions.')
    }
    return signNearPayload(payload, options, dmk, sessionId)
  })
}

function parseNearPayload(request: LedgerNearSigningRequest) {
  if (request.chainId !== 'near:mainnet' && request.chainId !== 'near:testnet') {
    throw new Error('Unsupported Ledger NEAR chain')
  }
  const path = normalizePath(request.path)
  const expectedPublicKey = parseNearPublicKey(
    request.expectedPublicKey,
    'Expected NEAR public key'
  )
  const payload = base64ToBytes(request.payloadBase64)
  if (payload.byteLength === 0 || payload.byteLength > 1024 * 1024) {
    throw new Error('Invalid Ledger NEAR signing payload')
  }
  const signing = NEAR_LEDGER_SIGN[request.kind]
  if (signing.prefix && !signing.prefix.every((byte, index) => payload[index] === byte)) {
    throw new Error(
      request.kind === 'near-delegate-action'
        ? 'Ledger NEAR delegate action requires a NEP-366 payload'
        : 'Ledger NEAR message requires a NEP-413 payload'
    )
  }
  return { path, expectedPublicKey, payload, signing, kind: request.kind }
}

async function signNearPayload(
  { path, expectedPublicKey, payload, signing, kind }: ReturnType<typeof parseNearPayload>,
  options: LedgerNearDeviceOptions,
  dmk: DeviceManagementKit,
  sessionId: DeviceSessionId
): Promise<LedgerNearSigningResponse> {
  const actualPublicKeyBytes = await readNearPublicKey(dmk, sessionId, path, false, options.signal)
  const actualPublicKey = nearPublicKey(actualPublicKeyBytes)
  if (actualPublicKey !== expectedPublicKey) {
    throw new Error('Ledger NEAR public key does not match the registered account')
  }
  const data = signing.prefix ? payload.subarray(signing.prefix.length) : payload
  const allData = new Uint8Array(20 + data.byteLength)
  allData.set(ledgerNearPathBytes(path))
  allData.set(data, 20)
  let signature: Uint8Array<ArrayBufferLike> = new Uint8Array()
  for (let offset = 0; offset < allData.byteLength; offset += CHUNK_SIZE) {
    signature = await sendNearApdu(
      dmk,
      sessionId,
      signing.instruction,
      offset + CHUNK_SIZE >= allData.byteLength ? 0x80 : 0,
      allData.subarray(offset, offset + CHUNK_SIZE),
      options.signal
    )
  }
  if (signature.byteLength !== 64) throw new Error('Ledger returned an invalid NEAR signature')
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new Uint8Array(payload)))
  if (!ed25519.verify(signature, digest, actualPublicKeyBytes, { zip215: false })) {
    throw new Error('Ledger NEAR signature does not match the requested payload')
  }
  return Object.freeze({
    kind,
    signatureBase64: bytesToBase64(signature),
    publicKey: actualPublicKey
  })
}

export async function checkLedgerNearIncognito(
  request: Extract<IncognitoDeviceRequest, { chain: 'near' }>,
  options: LedgerNearDeviceOptions,
  previous: NearDeviceProof | undefined,
  progress: (stage: 'address' | 'transaction' | 'message') => void
): Promise<NearDeviceProof> {
  if (!isDevelopmentBuild()) throw new Error('NEAR device check unavailable')
  const path = ledgerNearIncognitoPath(request.publicPath)
  return withLedgerSession(options, async ({ dmk, sessionId }) => {
    await assertNearApp(dmk, sessionId, options.signal, options.onInteraction)
    const primary = await readNearPublicKey(
      dmk,
      sessionId,
      request.publicPath,
      false,
      options.signal
    )
    if (nearPublicKey(primary) !== request.publicKey) throw new Error('Wrong Ledger account')
    progress('address')
    const bytes = await readNearPublicKey(dmk, sessionId, path, true, options.signal)
    const publicKey = nearPublicKey(bytes)
    const address = [...bytes].map(byte => byte.toString(16).padStart(2, '0')).join('')
    if (
      publicKey === request.publicKey ||
      address === request.publicAddress ||
      (previous && (previous.publicKey !== publicKey || previous.address !== address))
    ) {
      throw new Error('Unexpected NEAR account')
    }
    if (previous) return previous
    const { buildNearDeviceCheckPayloads } =
      await import('@/infrastructure/keyring/multichain/near-signing-payload')
    const payloads = await buildNearDeviceCheckPayloads(
      parseChainId(request.chainId).id,
      request.accountIndex,
      publicKey,
      address,
      request.nonce
    )
    const signatures: string[] = []
    for (const payload of payloads) {
      options.signal?.throwIfAborted()
      progress(payload.kind === 'near-transaction' ? 'transaction' : 'message')
      const response = await signNearPayload(
        parseNearPayload({
          ...payload,
          path,
          expectedPublicKey: publicKey,
          chainId: request.chainId
        }),
        options,
        dmk,
        sessionId
      )
      signatures.push(response.signatureBase64)
    }
    return { publicKey, address, signatures }
  })
}
