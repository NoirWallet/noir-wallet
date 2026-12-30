import { isHardwareDeviceSelectionCancelled } from '../../lib/hardware-signing-error'
import { isLedgerTransportUnavailable } from './ledger-sign-link'

export type LedgerApprovalRead =
  | { readonly status: 'disconnected' }
  | { readonly status: 'needs-permission' }
  | { readonly status: 'locked' }
  | { readonly status: 'wrong-app'; readonly expectedApp: string }
  | { readonly status: 'app-missing'; readonly expectedApp: string }
  | { readonly status: 'busy' }
  | { readonly status: 'multiple-devices' }
  | { readonly status: 'ready' }

export type LedgerOpenAppAttempt = {
  readonly read: LedgerApprovalRead
  readonly refused: boolean
}

export type LedgerApprovalSheet = 'connect' | 'locked' | 'blind-signing' | 'blocked' | null

export type LedgerSignOutcome =
  | { readonly kind: 'signed' }
  | { readonly kind: 'blind-signing-off' }
  | { readonly kind: 'invalid-data' }
  | { readonly kind: 'rejected-on-device' }
  | { readonly kind: 'locked' }
  | { readonly kind: 'transport-lost' }
  | { readonly kind: 'busy' }
  | { readonly kind: 'app-missing'; readonly expectedApp: string }
  | { readonly kind: 'wrong-app'; readonly expectedApp: string }
  | { readonly kind: 'account-mismatch' }
  | { readonly kind: 'failed'; readonly message: string }

export type LedgerApprovalBlock =
  | { readonly kind: 'wrong-app'; readonly expectedApp: string }
  | { readonly kind: 'app-missing'; readonly expectedApp: string }
  | { readonly kind: 'busy' }
  | { readonly kind: 'multiple-devices' }
  | { readonly kind: 'account-mismatch' }
  | { readonly kind: 'invalid-data' }
  | { readonly kind: 'failed'; readonly message: string }

type ConnectRead = Exclude<LedgerApprovalRead, { readonly status: 'ready' }>

export type LedgerApprovalState =
  | { readonly phase: 'idle'; readonly read: ConnectRead; readonly sheet: null }
  | { readonly phase: 'connect'; readonly read: ConnectRead; readonly sheet: 'connect' }
  | { readonly phase: 'locked'; readonly sheet: 'locked' }
  | { readonly phase: 'blind-signing'; readonly sheet: 'blind-signing' }
  | {
      readonly phase: 'blocked'
      readonly sheet: 'blocked'
      readonly block: LedgerApprovalBlock
      readonly hold?: true
    }
  | { readonly phase: 'ready'; readonly sheet: null }
  | { readonly phase: 'rechecking'; readonly sheet: null }
  | { readonly phase: 'signing'; readonly sheet: null }

export type LedgerApprovalEvent =
  | { readonly type: 'press' }
  | { readonly type: 'hid-disconnect' }
  | { readonly type: 'sign-again' }
  | { readonly type: 'approve-cancelled' }
  | {
      readonly type: 'read'
      readonly cause: 'mount' | 'poll' | 'post-plug' | 'continue' | 'retry' | 'confirm'
      readonly read: LedgerApprovalRead
    }
  | {
      readonly type: 'sign'
      readonly outcome: LedgerSignOutcome
    }

export type LedgerApprovalView = {
  readonly sheet: LedgerApprovalSheet
  readonly primary: 'connect' | 'confirm'
  readonly label: string
  readonly loading: boolean
  readonly signing: boolean
  readonly block: LedgerApprovalBlock | null
}

const PAYLOAD_REVIEW_EXCLUSIONS = new Set(['none', 'unlock-device', 'confirm-open-app'])

export function ledgerInteractionReviewsPayload(interaction: string | undefined): boolean {
  return (
    typeof interaction === 'string' &&
    interaction.length > 0 &&
    !PAYLOAD_REVIEW_EXCLUSIONS.has(interaction)
  )
}

export function ledgerApprovalAppName(schema: string, network: 'mainnet' | 'testnet'): string {
  if (schema.startsWith('solana.')) return 'Solana'
  if (schema.startsWith('near.')) return 'NEAR'
  if (schema.startsWith('bitcoin.')) return network === 'testnet' ? 'Bitcoin Test' : 'Bitcoin'
  if (schema.startsWith('zcash.')) return 'Zcash'
  return 'Ethereum'
}

export type LedgerApprovalHandoff =
  | { readonly kind: 'external' }
  | { readonly kind: 'retarget'; readonly requestId: string }
  | { readonly kind: 'pending' }

export function ledgerApprovalHandoff(input: {
  readonly approved: boolean
  readonly requestId: string | null
}): LedgerApprovalHandoff {
  if (!input.approved) return { kind: 'external' }
  if (input.requestId) return { kind: 'retarget', requestId: input.requestId }
  return { kind: 'pending' }
}

export function ledgerConnectSheetCopy(): {
  readonly title: 'ledgerApproval.connectTitle'
  readonly intro: 'ledgerApproval.connectIntro'
  readonly tips: readonly [
    'ledgerApproval.connectUsb',
    'ledgerApproval.connectRetryCable',
    'ledgerApproval.connectRestart'
  ]
  readonly handoff: 'ledgerApproval.cantConnect'
} {
  return {
    title: 'ledgerApproval.connectTitle',
    intro: 'ledgerApproval.connectIntro',
    tips: [
      'ledgerApproval.connectUsb',
      'ledgerApproval.connectRetryCable',
      'ledgerApproval.connectRestart'
    ],
    handoff: 'ledgerApproval.cantConnect'
  }
}

export function ledgerApprovalChooserRequested(input: {
  readonly phase: LedgerApprovalState['phase']
  readonly needsPermission: boolean
}): boolean {
  return input.phase === 'connect' && input.needsPermission
}

export function initialLedgerApprovalState(): LedgerApprovalState {
  return { phase: 'idle', read: { status: 'disconnected' }, sheet: null }
}

export type LedgerAppAutoOpenEpisode = {
  readonly expectedApp: string | null
  readonly attempted: boolean
}

export type LedgerAppAutoOpenEvent =
  | { readonly type: 'state'; readonly state: LedgerApprovalState }
  | { readonly type: 'attempted' }
  | { readonly type: 'retry' }
  | { readonly type: 'usb-replug' }

export function initialLedgerAppAutoOpenEpisode(): LedgerAppAutoOpenEpisode {
  return { expectedApp: null, attempted: false }
}

function wrongAppExpectedApp(state: LedgerApprovalState): string | null {
  if (state.phase === 'blocked' && state.block.kind === 'wrong-app') return state.block.expectedApp
  return null
}

export function reduceLedgerAppAutoOpen(
  episode: LedgerAppAutoOpenEpisode,
  event: LedgerAppAutoOpenEvent
): { readonly episode: LedgerAppAutoOpenEpisode; readonly shouldOpen: boolean } {
  switch (event.type) {
    case 'state': {
      const expectedApp = wrongAppExpectedApp(event.state)
      if (expectedApp === null) {
        return { episode: initialLedgerAppAutoOpenEpisode(), shouldOpen: false }
      }
      if (episode.expectedApp !== expectedApp || !episode.attempted) {
        return { episode: { expectedApp, attempted: false }, shouldOpen: true }
      }
      return { episode: { expectedApp, attempted: true }, shouldOpen: false }
    }
    case 'attempted':
      return {
        episode: { expectedApp: episode.expectedApp, attempted: true },
        shouldOpen: false
      }
    case 'retry':
    case 'usb-replug':
      return {
        episode: { expectedApp: episode.expectedApp, attempted: false },
        shouldOpen: false
      }
    default: {
      const unreachable: never = event
      return unreachable
    }
  }
}

export function ledgerApprovalView(
  state: LedgerApprovalState,
  reviewLabel: string
): LedgerApprovalView {
  const confirming =
    state.phase === 'ready' || state.phase === 'rechecking' || state.phase === 'signing'
  return {
    sheet: state.sheet,
    primary: confirming ? 'confirm' : 'connect',
    label: confirming ? reviewLabel : 'Connect Ledger',
    loading: state.phase === 'rechecking' || state.phase === 'signing',
    signing: state.phase === 'signing',
    block: state.phase === 'blocked' ? state.block : null
  }
}

export function classifyLedgerSignFailure(input: {
  readonly statusWord?: number
  readonly reviewedPayload: boolean
  readonly blindSigningBit?: 0 | 1 | 'failed'
  readonly errorName?: string
  readonly transportLost?: boolean
  readonly locked?: boolean
  readonly busy?: boolean
  readonly appMissing?: boolean
  readonly wrongApp?: boolean
  readonly accountMismatch?: boolean
  readonly expectedApp: string
  readonly message?: string
}): LedgerSignOutcome {
  const blindSigningOff =
    input.errorName === 'LedgerBlindSigningDisabledError' ||
    (input.statusWord === 0x6a80 && !input.reviewedPayload && input.blindSigningBit === 0)
  if (blindSigningOff) return { kind: 'blind-signing-off' }
  if (
    input.errorName === 'LedgerEthereumDataRejectedError' ||
    (input.statusWord === 0x6a80 &&
      (input.blindSigningBit === 1 || input.blindSigningBit === 'failed'))
  ) {
    return { kind: 'invalid-data' }
  }
  if (
    input.reviewedPayload &&
    (input.statusWord === 0x6985 || input.statusWord === 5501 || input.statusWord === 0x5501)
  ) {
    return { kind: 'rejected-on-device' }
  }
  if (input.transportLost) return { kind: 'transport-lost' }
  if (input.locked) return { kind: 'locked' }
  if (input.busy) return { kind: 'busy' }
  if (input.appMissing) return { kind: 'app-missing', expectedApp: input.expectedApp }
  if (input.wrongApp) return { kind: 'wrong-app', expectedApp: input.expectedApp }
  if (input.accountMismatch) return { kind: 'account-mismatch' }
  if (input.statusWord === 0x6985 || input.statusWord === 5501 || input.statusWord === 0x5501) {
    return { kind: 'rejected-on-device' }
  }
  const message = input.message?.trim()
  return { kind: 'failed', message: message ? message : 'Ledger signing failed' }
}

function blockFromRead(read: LedgerApprovalRead): LedgerApprovalBlock | null {
  switch (read.status) {
    case 'wrong-app':
      return { kind: 'wrong-app', expectedApp: read.expectedApp }
    case 'app-missing':
      return { kind: 'app-missing', expectedApp: read.expectedApp }
    case 'busy':
      return { kind: 'busy' }
    case 'multiple-devices':
      return { kind: 'multiple-devices' }
    default:
      return null
  }
}

function connectRead(read: LedgerApprovalRead): ConnectRead {
  return read.status === 'ready' ? { status: 'disconnected' } : read
}

function openForRead(read: LedgerApprovalRead): LedgerApprovalState {
  if (read.status === 'ready') return { phase: 'rechecking', sheet: null }
  if (read.status === 'disconnected' || read.status === 'needs-permission') {
    return { phase: 'connect', read, sheet: 'connect' }
  }
  if (read.status === 'locked') return { phase: 'locked', sheet: 'locked' }
  const block = blockFromRead(read)
  if (block) return { phase: 'blocked', sheet: 'blocked', block }
  return { phase: 'idle', read: connectRead(read), sheet: null }
}

function settleRead(read: LedgerApprovalRead): LedgerApprovalState {
  if (read.status === 'ready') return { phase: 'ready', sheet: null }
  return openForRead(read)
}

function applySignOutcome(outcome: LedgerSignOutcome): LedgerApprovalState {
  switch (outcome.kind) {
    case 'signed':
      return { phase: 'signing', sheet: null }
    case 'blind-signing-off':
      return { phase: 'blind-signing', sheet: 'blind-signing' }
    case 'rejected-on-device':
      return { phase: 'ready', sheet: null }
    case 'locked':
      return { phase: 'locked', sheet: 'locked' }
    case 'transport-lost':
      return { phase: 'connect', read: { status: 'disconnected' }, sheet: 'connect' }
    case 'busy':
      return { phase: 'blocked', sheet: 'blocked', block: { kind: 'busy' }, hold: true }
    case 'app-missing':
      return {
        phase: 'blocked',
        sheet: 'blocked',
        block: { kind: 'app-missing', expectedApp: outcome.expectedApp }
      }
    case 'wrong-app':
      return {
        phase: 'blocked',
        sheet: 'blocked',
        block: { kind: 'wrong-app', expectedApp: outcome.expectedApp }
      }
    case 'account-mismatch':
      return { phase: 'blocked', sheet: 'blocked', block: { kind: 'account-mismatch' } }
    case 'invalid-data':
      return { phase: 'blocked', sheet: 'blocked', block: { kind: 'invalid-data' } }
    case 'failed':
      return {
        phase: 'blocked',
        sheet: 'blocked',
        block: { kind: 'failed', message: outcome.message }
      }
    default: {
      const unreachable: never = outcome
      return unreachable
    }
  }
}

const SIGN_OUTCOME_BLOCKS: ReadonlySet<LedgerApprovalBlock['kind']> = new Set([
  'account-mismatch',
  'invalid-data',
  'failed'
])

function usbReadReplaces(state: LedgerApprovalState): boolean {
  if (
    state.phase === 'signing' ||
    state.phase === 'rechecking' ||
    state.phase === 'blind-signing'
  ) {
    return false
  }
  if (state.phase === 'blocked') {
    if (state.hold) return false
    return !SIGN_OUTCOME_BLOCKS.has(state.block.kind)
  }
  return true
}

export function reduceLedgerApproval(
  state: LedgerApprovalState,
  event: LedgerApprovalEvent
): LedgerApprovalState {
  switch (event.type) {
    case 'press':
      if (state.phase === 'ready') return { phase: 'rechecking', sheet: null }
      if (state.phase === 'idle') return openForRead(state.read)
      return state
    case 'hid-disconnect':
      if (
        state.phase === 'locked' ||
        state.phase === 'blind-signing' ||
        state.phase === 'connect'
      ) {
        return state
      }
      if (state.phase === 'signing') {
        return { phase: 'connect', read: { status: 'disconnected' }, sheet: 'connect' }
      }
      return { phase: 'idle', read: { status: 'disconnected' }, sheet: null }
    case 'sign-again':
      if (state.phase === 'blind-signing') return { phase: 'signing', sheet: null }
      return state
    case 'approve-cancelled':
      if (state.phase === 'signing' || state.phase === 'rechecking') {
        return { phase: 'ready', sheet: null }
      }
      return state
    case 'read':
      if (event.cause === 'mount' || event.cause === 'poll' || event.cause === 'post-plug') {
        if (!usbReadReplaces(state)) return state
        return settleRead(event.read)
      }
      if (event.cause === 'confirm') {
        if (state.phase !== 'rechecking') return state
        if (event.read.status === 'ready') return { phase: 'signing', sheet: null }
        return openForRead(event.read)
      }
      return settleRead(event.read)
    case 'sign':
      return applySignOutcome(event.outcome)
    default: {
      const unreachable: never = event
      return unreachable
    }
  }
}

const ACCOUNT_MISMATCH = [
  'Connected Ledger does not match the approved EVM account',
  'Connected Ledger does not match the approved Bitcoin account',
  'Connected Ledger Bitcoin address does not match',
  'Ledger Bitcoin public account mismatch',
  'Ledger Solana public key does not match the registered account',
  'Ledger NEAR public key does not match the registered account'
]

export function collectLedgerApprovalErrorFields(error: unknown): {
  readonly text: string
  readonly codes: Set<string>
} {
  const parts: string[] = []
  const codes = new Set<string>()
  const seen = new Set<object>()
  const addCode = (code: string | number): void => {
    const raw = String(code).toLowerCase()
    codes.add(raw)
    if (raw.startsWith('0x')) codes.add(raw.slice(2))
  }
  const visit = (value: unknown): void => {
    if (typeof value === 'string') {
      parts.push(value)
      return
    }
    if (typeof value === 'number' && Number.isFinite(value)) {
      addCode(value)
      return
    }
    if (!value || typeof value !== 'object' || seen.has(value)) return
    seen.add(value)
    const record = value as Record<string, unknown>
    for (const key of ['name', '_tag', 'message']) {
      if (typeof record[key] === 'string') parts.push(record[key])
    }
    for (const key of ['errorCode', 'statusCode', 'code']) {
      const code = record[key]
      if (typeof code === 'string' || typeof code === 'number') addCode(code)
    }
    for (const key of ['cause', 'originalError', 'err']) visit(record[key])
  }
  visit(error)
  return { text: parts.join('\n'), codes }
}

function nearMessageStatus(text: string, word: '6985' | '6901'): boolean {
  return new RegExp(`0x${word}\\b`, 'i').test(text)
}

function ledgerApprovalDeviceLocked(text: string, codes: ReadonlySet<string>): boolean {
  return (
    codes.has('5515') ||
    codes.has('6982') ||
    /SecurityStatusNotSatisfiedError|LockedDeviceError|DeviceLockedError/i.test(text) ||
    /Device locked/i.test(text)
  )
}

export function isLedgerDeviceLocked(error: unknown): boolean {
  const { text, codes } = collectLedgerApprovalErrorFields(error)
  return ledgerApprovalDeviceLocked(text, codes)
}

function ledgerApprovalOpenAppRefused(text: string, codes: ReadonlySet<string>): boolean {
  return (
    codes.has('5501') ||
    /\bActionRefusedError\b/.test(text) ||
    /Action refused on device/i.test(text)
  )
}

export function ledgerApprovalReadFromError(
  error: unknown,
  expectedApp: string
): LedgerApprovalRead {
  if (isHardwareDeviceSelectionCancelled(error)) return { status: 'needs-permission' }
  const { text, codes } = collectLedgerApprovalErrorFields(error)
  if (ledgerApprovalDeviceLocked(text, codes)) {
    return { status: 'locked' }
  }
  if (codes.has('6901') || /\bDeviceBusyError\b/.test(text)) return { status: 'busy' }
  if (codes.has('6807') || /OpenAppCommandError|Unknown application name/i.test(text)) {
    return { status: 'app-missing', expectedApp }
  }
  if (ledgerApprovalOpenAppRefused(text, codes)) {
    return { status: 'wrong-app', expectedApp }
  }
  if (isLedgerTransportUnavailable(error)) return { status: 'disconnected' }
  return { status: 'disconnected' }
}

export function ledgerApprovalOpenAppAttempt(
  error: unknown,
  expectedApp: string
): LedgerOpenAppAttempt {
  const read = ledgerApprovalReadFromError(error, expectedApp)
  const { text, codes } = collectLedgerApprovalErrorFields(error)
  return {
    read,
    refused: read.status === 'wrong-app' && ledgerApprovalOpenAppRefused(text, codes)
  }
}

export function ledgerApprovalSignOutcome(
  error: unknown,
  input: { readonly reviewedPayload: boolean; readonly expectedApp: string }
): LedgerSignOutcome {
  const name = error instanceof Error ? error.name : undefined
  if (name === 'LedgerBlindSigningDisabledError' || name === 'LedgerEthereumDataRejectedError') {
    return classifyLedgerSignFailure({
      errorName: name,
      statusWord: 0x6a80,
      reviewedPayload: false,
      blindSigningBit: name === 'LedgerBlindSigningDisabledError' ? 0 : 'failed',
      expectedApp: input.expectedApp
    })
  }
  const { text, codes } = collectLedgerApprovalErrorFields(error)
  const incorrectData = codes.has('6a80') || /\b6a80\b/i.test(text)
  const statusWord =
    codes.has('6985') || nearMessageStatus(text, '6985')
      ? 0x6985
      : codes.has('5501')
        ? 5501
        : incorrectData
          ? 0x6a80
          : undefined
  return classifyLedgerSignFailure({
    statusWord,
    reviewedPayload: input.reviewedPayload,
    blindSigningBit: incorrectData ? 'failed' : undefined,
    transportLost: isLedgerTransportUnavailable(error),
    locked: ledgerApprovalDeviceLocked(text, codes),
    busy:
      codes.has('6901') ||
      nearMessageStatus(text, '6901') ||
      /\bDeviceBusyError\b/.test(text) ||
      /\bAlreadySendingApduError\b/.test(text),
    appMissing: codes.has('6807') || /OpenAppCommandError|Unknown application name/i.test(text),
    wrongApp:
      /Unable to verify the Ledger .+ app/i.test(text) ||
      /Open the .+ App on your Ledger/.test(text),
    accountMismatch: ACCOUNT_MISMATCH.some(item => text.includes(item)),
    expectedApp: input.expectedApp,
    message: error instanceof Error ? error.message : 'Ledger signing failed'
  })
}
