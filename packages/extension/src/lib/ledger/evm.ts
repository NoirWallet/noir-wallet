import { SignerEthBuilder } from '@ledgerhq/device-signer-kit-ethereum'
import {
  Apdu,
  ApduParser,
  CommandResultFactory,
  GetAppAndVersionCommand,
  InvalidStatusWordError,
  isSuccessCommandResult,
  type ApduResponse,
  type Command,
  type DeviceManagementKit,
  type DeviceModelId
} from '@ledgerhq/device-management-kit'
import { hexToBytes, isAddress, type Hex } from 'viem'
import type {
  LedgerEvmSigningRequest,
  LedgerEvmSigningResponse
} from '@/core/keyring/protocol/ledger-signing'
import {
  assertDiscoverableEvmPath,
  hardwareIncognitoPath
} from '@/core/wallet/hardware-incognito-path'
import { validateLedgerEvmSigningPath } from '@/core/keyring/protocol/ledger-signing'
import { validateLedgerEvmDerivationPath } from '@/core/wallet/ledger-derivation-path'
import {
  getLedgerDeviceName,
  runLedgerAction,
  withLedgerSession,
  type LedgerSessionOptions
} from './device'
import {
  collectLedgerEvmAccounts,
  validateLedgerEvmAccount,
  type LedgerEvmAccountExport
} from './evm-account-export'
import {
  formatLedgerEvmSignature,
  LedgerBlindSigningDisabledError,
  LedgerEthereumDataRejectedError,
  ledgerEip712HashApdu,
  ledgerEip712SigningHashes,
  ledgerErrorHasStatus,
  resolveLedgerTypedDataSignature
} from './evm-signature'

export type { LedgerEvmAccountExport } from './evm-account-export'

export type {
  LedgerEvmSigningRequest,
  LedgerEvmSigningResponse
} from '@/core/keyring/protocol/ledger-signing'

type LedgerEvmDeviceOptions = LedgerSessionOptions

function normalizePath(path: string): string {
  return validateLedgerEvmDerivationPath(path).slice(2)
}

export async function exportLedgerEvmAccounts(
  paths: readonly string[],
  options: LedgerEvmDeviceOptions
): Promise<readonly LedgerEvmAccountExport[]> {
  const normalizedPaths = paths.map(path => {
    assertDiscoverableEvmPath(path)
    return { derivationPath: path, path: path.slice(2) }
  })
  if (normalizedPaths.length === 0) return []
  return withLedgerSession(options, async ({ dmk, sessionId, device }) => {
    const signer = new SignerEthBuilder({ dmk, sessionId }).build()
    return collectLedgerEvmAccounts({
      paths: normalizedPaths,
      readAddress: path =>
        runLedgerAction(
          signer.getAddress(path, { checkOnDevice: false }),
          options.onInteraction,
          'evm_get_address',
          options.signal
        ),
      readApp: async () => {
        const app = await dmk.sendCommand({ sessionId, command: new GetAppAndVersionCommand() })
        return isSuccessCommandResult(app) ? app.data : null
      },
      deviceModel: device.deviceModel.model,
      deviceName: getLedgerDeviceName(device.deviceModel.model, device.name),
      signal: options.signal
    })
  })
}

function responseStatus(response: ApduResponse): number {
  const bytes = response.statusCode
  if (bytes.length < 2) return -1
  return ((bytes[bytes.length - 2] ?? 0) << 8) | (bytes[bytes.length - 1] ?? 0)
}

type LedgerEip712Signature = { readonly r: string; readonly s: string; readonly v: number }

class SignLedgerEip712HashCommand implements Command<LedgerEip712Signature> {
  readonly name = 'signEIP712'

  constructor(
    private readonly path: string,
    private readonly domainHash: Hex,
    private readonly structHash: Hex
  ) {}

  getApdu(): Apdu {
    const raw = ledgerEip712HashApdu(this.path, this.domainHash, this.structHash)
    return new Apdu(raw[0] ?? 0, raw[1] ?? 0, raw[2] ?? 0, raw[3] ?? 0, raw.subarray(5))
  }

  parseResponse(response: ApduResponse, _deviceModelId: DeviceModelId | void) {
    const status = responseStatus(response)
    if (status !== 0x9000) {
      return CommandResultFactory<LedgerEip712Signature>({
        error: new InvalidStatusWordError(status.toString(16).padStart(4, '0'))
      })
    }
    const parser = new ApduParser(response)
    const v = parser.extract8BitUInt()
    const r = parser.encodeToHexaString(parser.extractFieldByLength(32), true)
    const s = parser.encodeToHexaString(parser.extractFieldByLength(32), true)
    if (v === undefined || !r || !s) {
      return CommandResultFactory<LedgerEip712Signature>({
        error: new InvalidStatusWordError('incomplete signature')
      })
    }
    return CommandResultFactory<LedgerEip712Signature>({ data: { r, s, v } })
  }
}

class GetLedgerEthereumAppConfigurationCommand implements Command<number> {
  readonly name = 'getAppConfiguration'

  getApdu(): Apdu {
    return new Apdu(0xe0, 0x06, 0x00, 0x00)
  }

  parseResponse(response: ApduResponse, _deviceModelId: DeviceModelId | void) {
    const status = responseStatus(response)
    if (status !== 0x9000) {
      return CommandResultFactory<number>({
        error: new InvalidStatusWordError(status.toString(16).padStart(4, '0'))
      })
    }
    const flags = response.data[0]
    if (flags === undefined) {
      return CommandResultFactory<number>({
        error: new InvalidStatusWordError('missing configuration')
      })
    }
    return CommandResultFactory<number>({ data: flags })
  }
}

export async function guardLedgerEthereumBlindSigning(
  dmk: DeviceManagementKit,
  sessionId: string
): Promise<void> {
  try {
    const result = await dmk.sendCommand({
      sessionId,
      command: new GetLedgerEthereumAppConfigurationCommand()
    })
    if (!isSuccessCommandResult(result)) throw new LedgerEthereumDataRejectedError()
    if ((result.data & 0x01) === 0) throw new LedgerBlindSigningDisabledError()
  } catch (error) {
    if (
      error instanceof LedgerBlindSigningDisabledError ||
      error instanceof LedgerEthereumDataRejectedError
    ) {
      throw error
    }
    throw new LedgerEthereumDataRejectedError()
  }
}

function reviewsLedgerPayload(interaction: string): boolean {
  return (
    interaction.length > 0 &&
    interaction !== 'none' &&
    interaction !== 'unlock-device' &&
    interaction !== 'confirm-open-app'
  )
}

async function rejectUnreviewedBlindSigning(
  error: unknown,
  reviewedPayload: boolean,
  dmk: DeviceManagementKit,
  sessionId: string
): Promise<void> {
  const incorrectData = ledgerErrorHasStatus(error, '6a80')
  const rejected = ledgerErrorHasStatus(error, '6985')
  if (reviewedPayload || (!incorrectData && !rejected)) return
  await guardLedgerEthereumBlindSigning(dmk, sessionId)
  if (incorrectData) throw new LedgerEthereumDataRejectedError()
}

function commandFailure(error: unknown): Error {
  const seen = new Set<object>()
  const messageOf = (value: unknown): string | undefined => {
    if (!value || typeof value !== 'object' || seen.has(value)) return undefined
    seen.add(value)
    const record = value as Record<string, unknown>
    if (typeof record.message === 'string' && record.message) return record.message
    return messageOf(record.originalError) ?? messageOf(record.cause)
  }
  const wrapped = new Error(messageOf(error) ?? 'Ledger EIP-712 hash signing failed')
  Object.defineProperty(wrapped, 'cause', { value: error })
  return wrapped
}

async function requestLedgerEip712HashSignature(
  dmk: DeviceManagementKit,
  sessionId: string,
  path: string,
  typedData: Readonly<Record<string, unknown>>,
  options: LedgerEvmDeviceOptions
): Promise<{ readonly r: string; readonly s: string; readonly v: number }> {
  options.signal?.throwIfAborted()
  options.onInteraction?.('sign-eip712')
  const { domainHash, structHash } = ledgerEip712SigningHashes(typedData)
  const result = await dmk.sendCommand({
    sessionId,
    command: new SignLedgerEip712HashCommand(path, domainHash, structHash)
  })
  if (!isSuccessCommandResult(result)) throw commandFailure(result.error)
  return result.data
}

export async function exportLedgerEvmAccount(
  input: LedgerEvmDeviceOptions & {
    readonly accountIndex: number
    readonly derivationPath?: string
  }
): Promise<LedgerEvmAccountExport> {
  if (
    !Number.isSafeInteger(input.accountIndex) ||
    input.accountIndex < 0 ||
    input.accountIndex > 0x7fffffff
  ) {
    throw new Error('Invalid Ledger EVM account index')
  }
  const derivationPath = input.derivationPath ?? `m/44'/60'/0'/0/${input.accountIndex}`
  const path = normalizePath(derivationPath)
  return withLedgerSession(input, async ({ dmk, sessionId, device }) => {
    const signer = new SignerEthBuilder({ dmk, sessionId }).build()
    const account = await runLedgerAction(
      signer.getAddress(path, { checkOnDevice: true }),
      input.onInteraction,
      'evm_get_address',
      input.signal
    )
    const verified = validateLedgerEvmAccount(account)
    input.signal?.throwIfAborted()
    const app = await dmk.sendCommand({ sessionId, command: new GetAppAndVersionCommand() })
    input.signal?.throwIfAborted()
    if (!isSuccessCommandResult(app) || app.data.name !== 'Ethereum') {
      throw new Error('Unable to verify the Ledger Ethereum app')
    }
    return Object.freeze({
      derivationPath,
      ...verified,
      deviceModel: device.deviceModel.model,
      deviceName: getLedgerDeviceName(device.deviceModel.model, device.name),
      appVersion: app.data.version
    })
  })
}

export async function confirmLedgerEvmIncognitoAccounts(
  request: { publicPath: string; publicAddress: string; incognitoPath: string },
  options: LedgerEvmDeviceOptions
) {
  const publicPath = normalizePath(request.publicPath)
  if (
    !isAddress(request.publicAddress) ||
    hardwareIncognitoPath(request.publicPath) !== request.incognitoPath
  ) {
    throw new Error('Invalid Ledger Incognito account binding')
  }
  return withLedgerSession(options, async ({ dmk, sessionId }) => {
    const signer = new SignerEthBuilder({ dmk, sessionId }).build()
    const confirm = async (path: string) => {
      options.signal?.throwIfAborted()
      const account = await runLedgerAction(
        signer.getAddress(path, { checkOnDevice: true }),
        options.onInteraction,
        'evm_get_address',
        options.signal
      )
      options.signal?.throwIfAborted()
      return validateLedgerEvmAccount(account)
    }
    const primary = await confirm(publicPath)
    if (primary.address !== request.publicAddress.toLowerCase()) {
      throw new Error('Connected Ledger does not match the selected EVM account')
    }
    const app = await dmk.sendCommand({ sessionId, command: new GetAppAndVersionCommand() })
    if (!isSuccessCommandResult(app) || app.data.name !== 'Ethereum') {
      throw new Error('Unable to verify the Ledger Ethereum app')
    }
    const incognito = await confirm(request.incognitoPath.slice(2))
    return { primary, incognito }
  })
}

export async function signLedgerEvmRequest(
  request: LedgerEvmSigningRequest,
  options: LedgerEvmDeviceOptions
): Promise<LedgerEvmSigningResponse> {
  const path = validateLedgerEvmSigningPath(request.derivationPath).slice(2)
  if (!isAddress(request.expectedAddress)) throw new Error('Invalid Ledger EVM account address')
  return withLedgerSession(options, async ({ dmk, sessionId }) => {
    const signer = new SignerEthBuilder({ dmk, sessionId }).build()
    const account = await runLedgerAction(
      signer.getAddress(path),
      options.onInteraction,
      'evm_verify_address',
      options.signal
    )
    if (account.address.toLowerCase() !== request.expectedAddress.toLowerCase()) {
      throw new Error('Connected Ledger does not match the approved EVM account')
    }
    let reviewedPayload = false
    const onSignInteraction = (interaction: string) => {
      if (reviewsLedgerPayload(interaction)) reviewedPayload = true
      options.onInteraction?.(interaction)
    }
    let signature: { readonly r: string; readonly s: string; readonly v: number }
    if (request.kind === 'transaction') {
      if (!/^0x(?:[0-9a-fA-F]{2})+$/.test(request.unsignedTransactionHex)) {
        throw new Error('Invalid Ledger EVM unsigned transaction')
      }
      try {
        signature = await runLedgerAction(
          signer.signTransaction(path, hexToBytes(request.unsignedTransactionHex as Hex)),
          onSignInteraction,
          'evm_sign_transaction',
          options.signal
        )
      } catch (error) {
        await rejectUnreviewedBlindSigning(error, reviewedPayload, dmk, sessionId)
        throw error
      }
    } else if (request.kind === 'personal-sign') {
      if (!/^0x(?:[0-9a-fA-F]{2})*$/.test(request.messageHex)) {
        throw new Error('Invalid Ledger EVM message')
      }
      try {
        signature = await runLedgerAction(
          signer.signMessage(path, hexToBytes(request.messageHex as Hex)),
          onSignInteraction,
          'evm_sign_message',
          options.signal
        )
      } catch (error) {
        await rejectUnreviewedBlindSigning(error, reviewedPayload, dmk, sessionId)
        throw error
      }
    } else {
      const signatureHex = await resolveLedgerTypedDataSignature({
        typedData: request.typedData,
        address: request.expectedAddress,
        get reviewedPayload() {
          return reviewedPayload
        },
        guardBlindSigning: () => guardLedgerEthereumBlindSigning(dmk, sessionId),
        signClear: () =>
          runLedgerAction(
            signer.signTypedData(
              path,
              request.typedData as unknown as Parameters<typeof signer.signTypedData>[1]
            ),
            onSignInteraction,
            'evm_sign_typed_data',
            options.signal
          ),
        signHashes: () =>
          requestLedgerEip712HashSignature(dmk, sessionId, path, request.typedData, options)
      })
      return Object.freeze({ signatureHex })
    }
    return Object.freeze({
      signatureHex: formatLedgerEvmSignature(signature, request.kind)
    })
  })
}
