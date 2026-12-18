export type LedgerApprovalRead =
  | { readonly status: 'disconnected' }
  | { readonly status: 'needs-permission' }
  | { readonly status: 'locked' }
  | { readonly status: 'wrong-app'; readonly expectedApp: string }
  | { readonly status: 'app-missing'; readonly expectedApp: string }
  | { readonly status: 'busy' }
  | { readonly status: 'multiple-devices' }
  | { readonly status: 'ready' }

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
  | { readonly phase: 'post-plug'; readonly sheet: null }
  | { readonly phase: 'locked'; readonly sheet: 'locked' }
  | { readonly phase: 'blind-signing'; readonly sheet: 'blind-signing' }
  | { readonly phase: 'blocked'; readonly sheet: 'blocked'; readonly block: LedgerApprovalBlock }
  | { readonly phase: 'ready'; readonly sheet: null }
  | { readonly phase: 'rechecking'; readonly sheet: null }
  | { readonly phase: 'signing'; readonly sheet: null }

export type LedgerApprovalEvent =
  | { readonly type: 'press' }
  | { readonly type: 'hid-connect' }
  | { readonly type: 'hid-disconnect' }
  | { readonly type: 'sign-again' }
  | { readonly type: 'approve-cancelled' }
  | {
      readonly type: 'read'
      readonly cause: 'mount' | 'poll' | 'post-plug' | 'continue' | 'retry' | 'confirm'
      readonly read: LedgerApprovalRead
      /** Ignored. Calldata on a signing summary does not select a sheet. */
      readonly summary?: unknown
    }
  | {
      readonly type: 'sign'
      readonly outcome: LedgerSignOutcome
      /** Ignored. Calldata on a signing summary does not select a sheet. */
      readonly summary?: unknown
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
  readonly summary?: unknown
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
      return { phase: 'blocked', sheet: 'blocked', block: { kind: 'busy' } }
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

// A sign can report busy, the wrong app, or a missing app. Those results are
// device sheets, and the next USB read replaces them.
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
  if (state.phase === 'blocked') return !SIGN_OUTCOME_BLOCKS.has(state.block.kind)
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
    case 'hid-connect':
      if (state.phase === 'connect') return { phase: 'post-plug', sheet: null }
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
