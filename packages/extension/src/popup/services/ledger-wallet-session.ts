import type { LedgerClusterTransfer } from '@/core/keyring/protocol/ledger-signing'

export type LedgerHostBinding =
  | { readonly kind: 'tab'; readonly tabId: number }
  | { readonly kind: 'document'; readonly documentId: string }

export type LedgerDrawerStepStatus = 'waiting' | 'signing' | 'confirmed' | 'failed'

export type LedgerDrawerStep = {
  readonly id: string
  readonly title: string
  readonly network: string
  readonly status: LedgerDrawerStepStatus
  readonly hash?: string
  readonly clusterTransfer?: Pick<LedgerClusterTransfer, 'sequence' | 'total'>
}

export type LedgerWalletSession = {
  readonly open: boolean
  readonly steps: readonly LedgerDrawerStep[]
  readonly activeId: string | null
}

export type LedgerPlannedDrawerStep = {
  readonly title: string
  readonly network: string
  readonly clusterTransfer?: Pick<LedgerClusterTransfer, 'sequence' | 'total'>
}

export type LedgerWalletSessionAction =
  | {
      readonly type: 'append'
      readonly id: string
      readonly title: string
      readonly network: string
      readonly clusterTransfer?: Pick<LedgerClusterTransfer, 'sequence' | 'total'>
    }
  | {
      readonly type: 'plan'
      readonly steps: readonly LedgerDrawerStep[]
    }
  | {
      readonly type: 'bind'
      readonly fromId: string
      readonly id: string
      readonly title: string
      readonly network: string
      readonly clusterTransfer?: Pick<LedgerClusterTransfer, 'sequence' | 'total'>
    }
  | {
      readonly type: 'insert'
      readonly beforeId: string
      readonly id: string
      readonly title: string
      readonly network: string
      readonly clusterTransfer?: Pick<LedgerClusterTransfer, 'sequence' | 'total'>
    }
  | { readonly type: 'signing'; readonly id: string }
  | { readonly type: 'confirmed'; readonly id: string; readonly hash?: string }
  | { readonly type: 'failed'; readonly id: string }
  | { readonly type: 'retry'; readonly id: string }
  | { readonly type: 'close' }

export function initialLedgerWalletSession(): LedgerWalletSession {
  return { open: false, steps: [], activeId: null }
}

function stepById(session: LedgerWalletSession, id: string): LedgerDrawerStep | undefined {
  return session.steps.find(step => step.id === id)
}

function replaceStep(
  session: LedgerWalletSession,
  next: LedgerDrawerStep
): readonly LedgerDrawerStep[] {
  return session.steps.map(step => (step.id === next.id ? next : step))
}

function drawerStep(input: {
  readonly id: string
  readonly title: string
  readonly network: string
  readonly clusterTransfer?: Pick<LedgerClusterTransfer, 'sequence' | 'total'>
}): LedgerDrawerStep {
  return {
    id: input.id,
    title: input.title,
    network: input.network,
    status: 'waiting',
    ...(input.clusterTransfer === undefined
      ? {}
      : {
          clusterTransfer: {
            sequence: input.clusterTransfer.sequence,
            total: input.clusterTransfer.total
          }
        })
  }
}

function plannedStepId(step: LedgerPlannedDrawerStep, index: number): string {
  return step.clusterTransfer === undefined
    ? `plan:${index}`
    : `cluster-plan:${step.clusterTransfer.sequence}`
}

function isPlannedDrawerStepId(id: string): boolean {
  return id.startsWith('plan:') || id.startsWith('cluster-plan:')
}

function illegal(action: LedgerWalletSessionAction['type'], detail: string): never {
  throw new Error(`Illegal Ledger session ${action}: ${detail}`)
}

export function reduceLedgerWalletSession(
  session: LedgerWalletSession,
  action: LedgerWalletSessionAction
): LedgerWalletSession {
  if (action.type === 'close') {
    return initialLedgerWalletSession()
  }

  if (action.type === 'append') {
    if (action.id.length === 0) illegal('append', 'step id is empty')
    if (stepById(session, action.id)) illegal('append', 'step already exists')
    return {
      open: true,
      steps: [...session.steps, drawerStep(action)],
      activeId: session.activeId
    }
  }

  if (action.type === 'plan') {
    if (session.steps.length > 0) illegal('plan', 'session already has steps')
    if (action.steps.length === 0) illegal('plan', 'planned steps are empty')
    const ids = new Set<string>()
    const steps = action.steps.map(step => {
      if (step.id.length === 0) illegal('plan', 'step id is empty')
      if (ids.has(step.id)) illegal('plan', 'step already exists')
      ids.add(step.id)
      return drawerStep(step)
    })
    return { open: true, steps, activeId: null }
  }

  if (!session.open) {
    if (action.type === 'failed') return session
    illegal(action.type, 'session is closed')
  }

  if (action.type === 'bind') {
    if (action.id.length === 0) illegal('bind', 'step id is empty')
    const current = stepById(session, action.fromId)
    if (!current) illegal('bind', 'step is missing')
    if (current.status !== 'waiting') illegal('bind', 'step is not waiting')
    if (action.fromId !== action.id && stepById(session, action.id)) {
      illegal('bind', 'step already exists')
    }
    return {
      open: true,
      steps: session.steps.map(step => (step.id === action.fromId ? drawerStep(action) : step)),
      activeId: session.activeId
    }
  }

  if (action.type === 'insert') {
    if (action.id.length === 0) illegal('insert', 'step id is empty')
    if (stepById(session, action.id)) illegal('insert', 'step already exists')
    const index = session.steps.findIndex(step => step.id === action.beforeId)
    if (index < 0) illegal('insert', 'step is missing')
    return {
      open: true,
      steps: [...session.steps.slice(0, index), drawerStep(action), ...session.steps.slice(index)],
      activeId: session.activeId
    }
  }

  const current = stepById(session, action.id)
  if (!current) illegal(action.type, 'step is missing')

  if (action.type === 'signing') {
    if (current.status !== 'waiting') illegal('signing', 'step is not waiting')
    if (session.activeId !== null) illegal('signing', 'another step is active')
    return {
      open: true,
      steps: replaceStep(session, { ...current, status: 'signing' }),
      activeId: current.id
    }
  }

  if (action.type === 'confirmed') {
    if (current.status !== 'signing') illegal('confirmed', 'step is not signing')
    if (session.activeId !== current.id) illegal('confirmed', 'step is not active')
    const next: LedgerDrawerStep =
      action.hash === undefined
        ? { ...current, status: 'confirmed' }
        : { ...current, status: 'confirmed', hash: action.hash }
    return {
      open: true,
      steps: replaceStep(session, next),
      activeId: null
    }
  }

  if (action.type === 'retry') {
    if (current.status !== 'failed') illegal('retry', 'step is not failed')
    return {
      open: true,
      steps: replaceStep(session, { ...current, status: 'waiting' }),
      activeId: session.activeId
    }
  }

  if (current.status !== 'waiting' && current.status !== 'signing') {
    illegal('failed', 'step is already settled')
  }
  return {
    open: true,
    steps: replaceStep(session, { ...current, status: 'failed' }),
    activeId: session.activeId === current.id ? null : session.activeId
  }
}

export function ledgerDrawerStepInFlight(session: LedgerWalletSession): boolean {
  return session.steps.some(step => step.status === 'waiting' || step.status === 'signing')
}

export function ledgerClusterSigningLocked(session: LedgerWalletSession): boolean {
  if (
    session.steps.some(
      step => step.status === 'waiting' || step.status === 'signing' || step.status === 'failed'
    )
  ) {
    return false
  }
  const last = session.steps[session.steps.length - 1]
  if (!last || last.status !== 'confirmed' || last.clusterTransfer === undefined) return false
  return last.clusterTransfer.sequence === last.clusterTransfer.total
}

export type LedgerDurableTransferRequest = {
  readonly family: 'evm' | 'bitcoin'
  readonly transactionId: string
  readonly title: string
  readonly network: string
}

export type LedgerZcashPcztRequest = {
  readonly kind: 'send' | 'shield' | 'unshield' | 'swap'
  readonly walletId: string
  readonly accountId: string
  readonly to?: string
  readonly amount: string
  readonly maxTransfer?: boolean
  readonly memo?: string
  readonly displayTo?: string
  readonly quoteBinding?: unknown
  readonly monitorParams?: unknown
  readonly marginalFeeZats?: number
  readonly feeQuoteId?: string
  readonly feeTier?: unknown
  readonly fundingSource?: unknown
}

export type LedgerWalletWork =
  | {
      readonly kind: 'coordinator'
      readonly id: string
      readonly requestId: string
      readonly title: string
      readonly network: string
      readonly clusterTransfer?: Pick<LedgerClusterTransfer, 'sequence' | 'total'>
    }
  | {
      readonly kind: 'durable'
      readonly id: string
      readonly family: 'evm' | 'bitcoin'
      readonly transactionId: string
      readonly title: string
      readonly network: string
    }
  | {
      readonly kind: 'zcash'
      readonly id: string
      readonly requestId: string
      readonly title: string
      readonly network: string
    }
  | {
      readonly kind: 'incognito'
      readonly id: string
      readonly requestId: string
      readonly title: string
      readonly network: string
    }

type SessionListener = () => void
type WorkWaiter = {
  readonly resolve: (hash?: string) => void
  readonly reject: (error: Error) => void
}

export type PendingLedgerInlineRequest = {
  readonly requestId: string
  readonly hostDocumentId?: string
  readonly kind?: 'incognito'
}

let session = initialLedgerWalletSession()
let armed = 0
let hostMounted = false
let hostMountError: Error | null = null
const listeners = new Set<SessionListener>()
const workById = new Map<string, LedgerWalletWork>()
const waiters = new Map<string, WorkWaiter>()
const armWaiters: Array<{ resolve: () => void }> = []
const hostWaiters: Array<() => void> = []
const pendingInline: PendingLedgerInlineRequest[] = []

function notify(): void {
  for (const listener of listeners) listener()
}

export function getLedgerWalletSession(): LedgerWalletSession {
  return session
}

export function ledgerWalletSessionArmed(): boolean {
  return armed > 0
}

export function subscribeLedgerWalletSession(listener: SessionListener): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function applyLedgerWalletSession(action: LedgerWalletSessionAction): LedgerWalletSession {
  session = reduceLedgerWalletSession(session, action)
  notify()
  settleArmWaiters()
  return session
}

export function readLedgerWalletWork(id: string): LedgerWalletWork | undefined {
  return workById.get(id)
}

export function listLedgerWalletWork(): readonly LedgerWalletWork[] {
  return [...workById.values()]
}

function ledgerDrawerStepUnbound(step: LedgerDrawerStep): boolean {
  return step.status === 'waiting' && isPlannedDrawerStepId(step.id)
}

function nextUnboundPlannedStep(): LedgerDrawerStep | undefined {
  return session.steps.find(ledgerDrawerStepUnbound)
}

function dropUnboundPlannedSteps(): void {
  if (armed > 0 || workById.size > 0) return
  if (!session.steps.some(ledgerDrawerStepUnbound)) return
  const remaining = session.steps.filter(step => !ledgerDrawerStepUnbound(step))
  session =
    remaining.length === 0
      ? initialLedgerWalletSession()
      : { open: remaining.length > 0, steps: remaining, activeId: session.activeId }
  notify()
}

function settleArmWaiters(): void {
  if (armed > 0 || ledgerDrawerStepInFlight(session)) return
  if (session.open) applyLedgerWalletSession({ type: 'close' })
  while (armWaiters.length > 0) armWaiters.pop()?.resolve()
}

export function markLedgerWalletHostMounted(): void {
  hostMounted = true
  hostMountError = null
  while (hostWaiters.length > 0) hostWaiters.pop()?.()
}

export function failLedgerWalletHostMount(reason = 'Ledger signing could not start'): void {
  hostMounted = false
  hostMountError = new Error(reason)
  while (hostWaiters.length > 0) hostWaiters.pop()?.()
}

export function unmarkLedgerWalletHostMounted(): void {
  hostMounted = false
}

export function waitForLedgerWalletHost(): Promise<void> {
  if (hostMounted) return Promise.resolve()
  if (hostMountError) return Promise.reject(hostMountError)
  return new Promise((resolve, reject) => {
    hostWaiters.push(() => {
      if (hostMountError) reject(hostMountError)
      else resolve()
    })
  })
}

export function rememberLedgerInlineRequest(message: unknown): void {
  if (!message || typeof message !== 'object') return
  const requestId = Reflect.get(message, 'requestId')
  if (typeof requestId !== 'string' || requestId.length === 0) return
  if (pendingInline.some(item => item.requestId === requestId)) return
  const hostDocumentId = Reflect.get(message, 'hostDocumentId')
  const kind = Reflect.get(message, 'type') === 'LEDGER_INLINE_INCOGNITO' ? 'incognito' : undefined
  pendingInline.push({
    requestId,
    ...(typeof hostDocumentId === 'string' ? { hostDocumentId } : {}),
    ...(kind ? { kind } : {})
  })
  notify()
}

export function takeLedgerInlineRequests(
  host: LedgerHostBinding | null
): readonly PendingLedgerInlineRequest[] {
  if (!host) return []
  const taken: PendingLedgerInlineRequest[] = []
  const kept: PendingLedgerInlineRequest[] = []
  for (const item of pendingInline) {
    const matches =
      host.kind === 'document'
        ? item.hostDocumentId === host.documentId
        : item.hostDocumentId === undefined
    if (matches) taken.push(item)
    else kept.push(item)
  }
  pendingInline.length = 0
  pendingInline.push(...kept)
  return taken
}

export function armLedgerSession(): Promise<void> {
  armed += 1
  notify()
  return new Promise(resolve => {
    armWaiters.push({ resolve })
  })
}

export async function withLedgerWalletSession<T>(run: () => Promise<T>): Promise<T> {
  const settled = armLedgerSession()
  try {
    await waitForLedgerWalletHost()
    return await run()
  } finally {
    releaseLedgerSession()
    await settled
  }
}

export function releaseLedgerSession(): void {
  if (armed > 0) armed -= 1
  notify()
  if (armed === 0) dropUnboundPlannedSteps()
  settleArmWaiters()
}

function clusterTransferOf(
  work: LedgerWalletWork
): Pick<LedgerClusterTransfer, 'sequence' | 'total'> | undefined {
  return work.kind === 'coordinator' ? work.clusterTransfer : undefined
}

function fillRemainingClusterPlaceholders(
  clusterTransfer: Pick<LedgerClusterTransfer, 'sequence' | 'total'> | undefined,
  network: string
): void {
  if (!clusterTransfer) return
  for (
    let sequence = clusterTransfer.sequence + 1;
    sequence <= clusterTransfer.total;
    sequence += 1
  ) {
    const present = session.steps.some(
      step =>
        step.clusterTransfer?.sequence === sequence &&
        step.clusterTransfer.total === clusterTransfer.total
    )
    if (present) continue
    applyLedgerWalletSession({
      type: 'append',
      id: `cluster-plan:${sequence}`,
      title: `Transfer ${sequence}/${clusterTransfer.total}`,
      network,
      clusterTransfer: { sequence, total: clusterTransfer.total }
    })
  }
}

export function planLedgerWalletSession(steps: readonly LedgerPlannedDrawerStep[]): void {
  if (session.steps.length > 0 || steps.length === 0) return
  applyLedgerWalletSession({
    type: 'plan',
    steps: steps.map((step, index) =>
      drawerStep({
        id: plannedStepId(step, index),
        title: step.title,
        network: step.network,
        ...(step.clusterTransfer === undefined ? {} : { clusterTransfer: step.clusterTransfer })
      })
    )
  })
}

export function retitleLedgerWalletStep(id: string, title: string): void {
  const current = stepById(session, id)
  if (!current || current.title === title) return
  session = {
    ...session,
    steps: replaceStep(session, { ...current, title })
  }
  notify()
}

function waitingZcashDrawerStepId(): string | undefined {
  for (const item of workById.values()) {
    if (item.kind !== 'zcash') continue
    const step = stepById(session, item.id)
    if (step?.status === 'waiting' && session.activeId !== item.id) return item.id
  }
  return undefined
}

function enqueueWork(work: LedgerWalletWork): Promise<string | undefined> {
  const planned = nextUnboundPlannedStep()
  const clusterTransfer = clusterTransferOf(work)
  workById.set(work.id, work)
  const step = {
    id: work.id,
    title: work.title,
    network: work.network,
    ...(clusterTransfer === undefined ? {} : { clusterTransfer })
  }
  if (planned) {
    applyLedgerWalletSession({
      type: 'bind',
      fromId: planned.id,
      ...step
    })
  } else {
    // Shield is enqueued before Authorize arrives during PCZT build. Keep work
    // order, but show the coordinator step first while Shield is still waiting.
    const beforeId = work.kind === 'coordinator' ? waitingZcashDrawerStepId() : undefined
    applyLedgerWalletSession(
      beforeId === undefined ? { type: 'append', ...step } : { type: 'insert', beforeId, ...step }
    )
  }
  fillRemainingClusterPlaceholders(clusterTransfer, work.network)
  return new Promise((resolve, reject) => {
    waiters.set(work.id, { resolve, reject })
  })
}

export function completeLedgerWalletWork(id: string, hash?: string): void {
  const waiter = waiters.get(id)
  waiters.delete(id)
  workById.delete(id)
  waiter?.resolve(hash)
}

export function completeRemoteLedgerWalletWork(id: string, hash?: string): void {
  const work = workById.get(id)
  const step = stepById(session, id)
  if (!work || !step || step.status === 'confirmed' || step.status === 'failed') return
  if (step.status === 'waiting') applyLedgerWalletSession({ type: 'signing', id })
  applyLedgerWalletSession({
    type: 'confirmed',
    id,
    ...(hash === undefined ? {} : { hash })
  })
  completeLedgerWalletWork(id, hash)
}

export function failLedgerWalletWork(id: string, error: Error): void {
  const waiter = waiters.get(id)
  waiters.delete(id)
  workById.delete(id)
  waiter?.reject(error)
}

export function cancelLedgerWalletSession(reason = 'Ledger signing was cancelled'): void {
  for (const [id, waiter] of waiters) {
    waiter.reject(new Error(reason))
    waiters.delete(id)
    workById.delete(id)
  }
  armed = 0
  applyLedgerWalletSession({ type: 'close' })
}

export async function enqueueCoordinatorLedgerWork(input: {
  readonly requestId: string
  readonly title: string
  readonly network: string
  readonly clusterTransfer?: Pick<LedgerClusterTransfer, 'sequence' | 'total'>
}): Promise<string | undefined> {
  return enqueueWork({
    kind: 'coordinator',
    id: input.requestId,
    requestId: input.requestId,
    title: input.title,
    network: input.network,
    ...(input.clusterTransfer === undefined ? {} : { clusterTransfer: input.clusterTransfer })
  })
}

export async function enqueueIncognitoLedgerWork(input: {
  readonly requestId: string
  readonly title: string
  readonly network: string
}): Promise<string | undefined> {
  return enqueueWork({
    kind: 'incognito',
    id: input.requestId,
    requestId: input.requestId,
    title: input.title,
    network: input.network
  })
}

export async function signDurableLedgerTransfer(
  request: LedgerDurableTransferRequest
): Promise<string | undefined> {
  armLedgerSession()
  try {
    await waitForLedgerWalletHost()
    return await enqueueWork({
      kind: 'durable',
      id: request.transactionId,
      family: request.family,
      transactionId: request.transactionId,
      title: request.title,
      network: request.network
    })
  } finally {
    releaseLedgerSession()
  }
}

export async function signZcashLedgerTransfer(input: {
  readonly request: LedgerZcashPcztRequest
  readonly title: string
  readonly network: string
}): Promise<string | undefined> {
  const { storeHardwareSignRequest } = await import('@/lib/hardware-tab')
  const requestId = await storeHardwareSignRequest({
    ...(input.request as Parameters<typeof storeHardwareSignRequest>[0]),
    reportToOrigin: true
  })
  armLedgerSession()
  try {
    await waitForLedgerWalletHost()
    return await enqueueWork({
      kind: 'zcash',
      id: requestId,
      requestId,
      title: input.title,
      network: input.network
    })
  } finally {
    releaseLedgerSession()
  }
}

export function ledgerInlineHostMatches(message: unknown, host: LedgerHostBinding | null): boolean {
  if (!host || !message || typeof message !== 'object') return false
  if (host.kind === 'document') {
    return Reflect.get(message, 'hostDocumentId') === host.documentId
  }
  if (typeof Reflect.get(message, 'hostDocumentId') === 'string') return false
  const hostTabId = Reflect.get(message, 'hostTabId')
  return hostTabId === undefined || hostTabId === host.tabId
}
