import type { ProductRelease, ProductReleaseNotes } from './types.ts'

const RELEASE_NOTES_SCHEMA_VERSION = 1
const RELEASE_NOTES_MAX_CHANGES = 8
const RELEASE_NOTES_TOP_LEVEL_KEYS = new Set(['schemaVersion', 'releases'])
const RELEASE_NOTES_ENTRY_KEYS = new Set(['changes', 'notifyUpdate'])

export function isVersion(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^\d+(?:\.\d+){0,3}$/.test(value) &&
    value.split('.').every(part => Number(part) <= 65535 && String(Number(part)) === part) &&
    /[1-9]/.test(value)
  )
}

function assertRecord(value: unknown, path: string): asserts value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${path} must be an object`)
  }
}

function assertKnownKeys(
  value: Record<string, unknown>,
  allowedKeys: Set<string>,
  path: string
): void {
  const unknownKeys = Object.keys(value).filter(key => !allowedKeys.has(key))
  if (unknownKeys.length > 0) {
    throw new Error(`${path} contains unknown fields: ${unknownKeys.join(', ')}`)
  }
}

function parseChanges(changes: unknown, version: string): string[] {
  if (!Array.isArray(changes) || changes.length < 1) {
    throw new Error(`release notes for ${version}.changes must contain at least one item`)
  }
  if (changes.length > RELEASE_NOTES_MAX_CHANGES) {
    throw new Error(
      `release notes for ${version}.changes must contain at most ${RELEASE_NOTES_MAX_CHANGES} items`
    )
  }

  return changes.map((change, index) => {
    const path = `release notes for ${version}.changes[${index}]`
    if (typeof change !== 'string' || change.trim().length === 0) {
      throw new Error(`${path} must be a non-empty string`)
    }
    if (change.length > 120) {
      throw new Error(`${path} must be at most 120 characters`)
    }
    return change.trim()
  })
}

function parseReleaseNotesEntry(value: unknown, version: string): ProductRelease {
  assertRecord(value, `release notes for ${version}`)
  assertKnownKeys(value, RELEASE_NOTES_ENTRY_KEYS, `release notes for ${version}`)
  const changes = parseChanges(value.changes, version)

  if (value.notifyUpdate !== undefined && typeof value.notifyUpdate !== 'boolean') {
    throw new Error(`release notes for ${version}.notifyUpdate must be a boolean`)
  }

  return { version, changes, notifyUpdate: value.notifyUpdate === true }
}

function parseReleaseNotesManifest(value: unknown): Record<string, unknown> {
  assertRecord(value, 'release notes manifest')
  assertKnownKeys(value, RELEASE_NOTES_TOP_LEVEL_KEYS, 'release notes manifest')
  if (value.schemaVersion !== RELEASE_NOTES_SCHEMA_VERSION) {
    throw new Error(`release notes manifest.schemaVersion must be ${RELEASE_NOTES_SCHEMA_VERSION}`)
  }

  assertRecord(value.releases, 'release notes manifest.releases')
  return value.releases
}

export function parseProductReleaseNotesManifest(
  value: unknown,
  expectedVersion: string
): ProductReleaseNotes {
  if (!isVersion(expectedVersion)) {
    throw new Error(`Invalid extension version: ${expectedVersion}`)
  }

  const releases = parseReleaseNotesManifest(value)
  const entry = releases[expectedVersion]
  if (entry === undefined) {
    throw new Error(`release notes for version ${expectedVersion} were not found`)
  }

  const release = parseReleaseNotesEntry(entry, expectedVersion)
  return { version: release.version, changes: release.changes }
}

export function parseProductReleases(value: unknown): ProductRelease[] {
  const releases = parseReleaseNotesManifest(value)
  const valid: ProductRelease[] = []
  for (const [version, entry] of Object.entries(releases)) {
    if (!isVersion(version)) continue
    try {
      valid.push(parseReleaseNotesEntry(entry, version))
    } catch {
      continue
    }
  }
  if (!valid.length) throw new Error('No valid product releases')
  return valid
}

export function parseCachedRelease(value: unknown): ProductReleaseNotes {
  assertRecord(value, 'cached release notes')
  const { version, changes } = value
  if (!isVersion(version)) throw new Error('Invalid cached version')
  return { version, changes: parseChanges(changes, version) }
}
