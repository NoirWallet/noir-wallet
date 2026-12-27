import {
  hasNewerRelease,
  isAutomaticCheckDue,
  nextDownloadedUpdate,
  parseExtensionUpdateState,
  resolveUpdateCheck,
  selectExtensionUpdateNotes
} from '@/core/extension-update/policy'
import { isVersion } from '@/core/extension-update/release-notes'
import {
  EXTENSION_UPDATE_STORAGE_KEY,
  type ExtensionUpdateApplyResult,
  type ExtensionUpdateCheckResult,
  type ExtensionUpdateState,
  type ProductRelease
} from '@/core/extension-update/types'
import { DedupPromise, SerialTaskQueue, withTimeout } from '@/lib/async-utils'
import { logger } from '@/lib/logger'
import { hasExactRuntimeKeys, isRuntimeRecord } from '@/lib/runtime-message-security'
import { getOwnExtensionSenderContext } from '@/lib/runtime-sender'
import { bundledReleases, fetchProductReleases } from '@/services/extension-update/changelog'

const LAST_CHECK_KEY = 'extension_update_last_check'
const updateQueue = new SerialTaskQueue()
const automaticCheck = new DedupPromise<void>()
const releaseRequest = new DedupPromise<ProductRelease[]>()
const storeRequest = new DedupPromise<ExtensionUpdateCheckResult>()
let storeCheckSequence = 0

function installedVersion(): string {
  return chrome.runtime.getManifest().version
}

async function readUpdate(): Promise<ExtensionUpdateState | null> {
  const stored = await chrome.storage.local.get(EXTENSION_UPDATE_STORAGE_KEY)
  const raw = stored[EXTENSION_UPDATE_STORAGE_KEY]
  const state = parseExtensionUpdateState(raw, installedVersion())
  if (raw !== undefined && !state) await chrome.storage.local.remove(EXTENSION_UPDATE_STORAGE_KEY)
  return state
}

function writeUpdate(state: ExtensionUpdateState): Promise<void> {
  return chrome.storage.local.set({ [EXTENSION_UPDATE_STORAGE_KEY]: state })
}

function refreshDownloadedUpdate(releases: ProductRelease[]): Promise<boolean> {
  return updateQueue.run(async () => {
    const state = await readUpdate()
    if (!state) return false
    const releaseNotes = selectExtensionUpdateNotes(releases, installedVersion(), state.version)
    if (
      releaseNotes.length &&
      JSON.stringify(state.releaseNotes) !== JSON.stringify(releaseNotes)
    ) {
      await writeUpdate({ ...state, releaseNotes })
    }
    return true
  })
}

async function recordDownloadedUpdate(version: string): Promise<void> {
  const changed = await updateQueue.run(async () => {
    const state = await readUpdate()
    const next = nextDownloadedUpdate(state, version, installedVersion(), Date.now())
    if (!next) return false
    const notes = selectExtensionUpdateNotes(bundledReleases, installedVersion(), next.version)
    if (notes.length) next.releaseNotes = notes
    await writeUpdate(next)
    return true
  })
  if (changed) await refreshDownloadedUpdate(await releaseRequest.run(fetchProductReleases))
}

function checkStore(knownReleases?: ProductRelease[]): Promise<ExtensionUpdateCheckResult> {
  return storeRequest.run(async () => {
    if (await updateQueue.run(readUpdate)) return { status: 'ready' }
    storeCheckSequence++
    const response = await withTimeout(
      chrome.runtime.requestUpdateCheck(),
      20_000,
      'Extension update'
    )
    if (await updateQueue.run(readUpdate)) return { status: 'ready' }
    const releases =
      response.status === 'no_update' && !knownReleases
        ? await releaseRequest.run(fetchProductReleases)
        : knownReleases
    return resolveUpdateCheck(response.status, releases, installedVersion())
  })
}

function refreshExtensionUpdateNotice(): Promise<void> {
  return automaticCheck.run(async () => {
    const storeWasBusy = storeRequest.isPending
    const sequenceAtStart = storeCheckSequence
    const { [LAST_CHECK_KEY]: lastCheck } = await chrome.storage.local.get(LAST_CHECK_KEY)
    const now = Date.now()
    if (!isAutomaticCheckDue(lastCheck, now)) return
    await chrome.storage.local.set({ [LAST_CHECK_KEY]: now })
    const releases = await releaseRequest.run(fetchProductReleases)
    if (await refreshDownloadedUpdate(releases)) return
    if (storeWasBusy || sequenceAtStart !== storeCheckSequence) return
    if (hasNewerRelease(releases, installedVersion())) await checkStore(releases)
  })
}

function applyUpdate(
  version: string,
  canRestart: () => boolean
): Promise<ExtensionUpdateApplyResult> {
  return updateQueue.run(async () => {
    const state = await readUpdate()
    if (state?.version !== version || !canRestart()) return { status: 'unavailable' }
    chrome.runtime.reload()
    return { status: 'restarting' }
  })
}

export function handleExtensionUpdateMessage(
  message: unknown,
  sender: chrome.runtime.MessageSender,
  sendResponse: (response: unknown) => void,
  canRestart: () => boolean
): boolean {
  if (!isRuntimeRecord(message)) return false
  const { type, version } = message
  if (
    type !== 'REFRESH_EXTENSION_UPDATE' &&
    type !== 'CHECK_EXTENSION_UPDATE' &&
    type !== 'APPLY_EXTENSION_UPDATE'
  )
    return false

  const fail = () =>
    sendResponse(type === 'REFRESH_EXTENSION_UPDATE' ? { success: false } : { status: 'failed' })
  if (
    !__EXTENSION_UPDATES_ENABLED__ ||
    (sender.frameId !== undefined && sender.frameId !== 0) ||
    getOwnExtensionSenderContext(sender, chrome.runtime.id) !== 'extension-page' ||
    !hasExactRuntimeKeys(
      message,
      type === 'APPLY_EXTENSION_UPDATE' ? ['type', 'version'] : ['type']
    )
  ) {
    fail()
  } else if (type === 'REFRESH_EXTENSION_UPDATE') {
    void refreshExtensionUpdateNotice().then(() => sendResponse({ success: true }), fail)
  } else if (type === 'CHECK_EXTENSION_UPDATE') {
    void checkStore().then(sendResponse, fail)
  } else if (isVersion(version)) {
    void applyUpdate(version, canRestart).then(sendResponse, fail)
  } else {
    fail()
  }
  return true
}

export function initializeExtensionUpdates(): void {
  chrome.runtime.onUpdateAvailable.addListener(details => {
    return recordDownloadedUpdate(details.version).catch(() => {
      logger.warn('[Update] Failed to refresh update notice')
    })
  })
  chrome.runtime.onInstalled.addListener(details => {
    if (details.reason !== 'install' && details.reason !== 'update') return
    return updateQueue.run(readUpdate).catch(() => {
      logger.warn('[Update] Failed to clear installed update notice')
    })
  })
  chrome.runtime.onStartup.addListener(() => {
    void refreshExtensionUpdateNotice().catch(() => {
      logger.warn('[Update] Failed to refresh update notice on startup')
    })
  })
}
