import { isVersion, parseCachedRelease } from './release-notes'
import type {
  ExtensionUpdateCheckResult,
  ExtensionUpdateState,
  ProductRelease,
  ProductReleaseNotes
} from './types'

const AUTOMATIC_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000

export function isAutomaticCheckDue(lastCheck: unknown, now: number): boolean {
  return (
    typeof lastCheck !== 'number' ||
    !Number.isFinite(lastCheck) ||
    lastCheck > now ||
    now - lastCheck >= AUTOMATIC_CHECK_INTERVAL_MS
  )
}

export function compareVersions(left: string, right: string): number {
  const leftParts = left.split('.').map(Number)
  const rightParts = right.split('.').map(Number)
  const length = Math.max(leftParts.length, rightParts.length)

  for (let index = 0; index < length; index += 1) {
    const difference = (leftParts[index] ?? 0) - (rightParts[index] ?? 0)
    if (difference !== 0) return difference
  }

  return 0
}

export function hasNewerRelease(releases: ProductRelease[], installedVersion: string): boolean {
  return releases.some(release => compareVersions(release.version, installedVersion) > 0)
}

export function resolveUpdateCheck(
  storeStatus: string,
  releases: ProductRelease[] | undefined,
  installedVersion: string
): ExtensionUpdateCheckResult {
  if (storeStatus === 'throttled') return { status: 'throttled' }
  if (storeStatus === 'update_available') return { status: 'preparing' }
  if (storeStatus !== 'no_update' || !releases) return { status: 'failed' }
  return { status: hasNewerRelease(releases, installedVersion) ? 'waiting' : 'current' }
}

export function nextDownloadedUpdate(
  current: ExtensionUpdateState | null,
  version: unknown,
  installedVersion: string,
  detectedAt: unknown
): ExtensionUpdateState | null {
  if (!isVersion(version) || compareVersions(version, current?.version ?? installedVersion) <= 0) {
    return null
  }
  if (typeof detectedAt !== 'number' || !Number.isFinite(detectedAt) || detectedAt <= 0) return null
  return { status: 'available', version, detectedAt }
}

export function selectExtensionUpdateNotes(
  releases: ProductRelease[],
  currentVersion: string,
  availableVersion: string
): ProductReleaseNotes[] {
  return releases
    .filter(
      ({ version, notifyUpdate }) =>
        compareVersions(version, currentVersion) > 0 &&
        (version === availableVersion ||
          (notifyUpdate && compareVersions(version, availableVersion) < 0))
    )
    .sort((left, right) => compareVersions(right.version, left.version))
    .map(({ version, changes }) => ({ version, changes }))
}

export function parseExtensionUpdateState(
  value: unknown,
  installedVersion: string
): ExtensionUpdateState | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const { version, detectedAt, status, releaseNotes } = value as Record<string, unknown>
  if (status !== 'available' && status !== 'detected') return null
  const state = nextDownloadedUpdate(null, version, installedVersion, detectedAt)
  if (!state) return null
  if (Array.isArray(releaseNotes) && releaseNotes.length) {
    try {
      const notes = releaseNotes.map(parseCachedRelease)
      if (
        notes.every(
          (note, index) =>
            compareVersions(note.version, installedVersion) > 0 &&
            (index === 0
              ? compareVersions(note.version, state.version) <= 0
              : compareVersions(note.version, notes[index - 1].version) < 0)
        )
      ) {
        state.releaseNotes = notes
      }
    } catch {
      return state
    }
  }
  return state
}
