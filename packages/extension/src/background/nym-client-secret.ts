// Nym client keys sit in the extension's IndexedDB. This passphrase locks them and lives only in
// session storage, so keys left on disk cannot be opened once the browser closes.
const NYM_CLIENT_SECRET_KEY = 'nymClientStoragePassphrase'
const SECRET_PATTERN = /^[A-Za-z0-9_-]{43}$/

export interface NymClientSecret {
  readonly secret: string
  /** True when this browser session had no passphrase yet: stored clients predate it. */
  readonly created: boolean
}

function base64Url(bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

async function readOrCreate(): Promise<NymClientSecret> {
  const stored: unknown = (await chrome.storage.session.get(NYM_CLIENT_SECRET_KEY))[
    NYM_CLIENT_SECRET_KEY
  ]
  if (typeof stored === 'string' && SECRET_PATTERN.test(stored)) {
    return { secret: stored, created: false }
  }
  const secret = base64Url(crypto.getRandomValues(new Uint8Array(32)))
  await chrome.storage.session.set({ [NYM_CLIENT_SECRET_KEY]: secret })
  return { secret, created: true }
}

let pending: Promise<NymClientSecret> | null = null

/** Concurrent callers share one read, so a session never ends up with two passphrases. */
export function loadNymClientSecret(): Promise<NymClientSecret> {
  pending ??= readOrCreate().finally(() => {
    pending = null
  })
  return pending
}
