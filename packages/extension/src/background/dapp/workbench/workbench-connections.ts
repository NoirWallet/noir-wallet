import type { Network } from '@/types'
import { SerialTaskQueue } from '@/lib/async-utils'
import { withUndeletedWalletAccountMetadata } from '@/lib/wallet-metadata-storage'

const CONNECTION_PREFIX = 'workbench_site_connection:'

// Every store instance shares one queue, so a disconnect cannot interleave with a new grant.
const connectionWrites = new SerialTaskQueue()

/** The account a workbench site is connected to. */
export interface WorkbenchConnectionScope {
  readonly network: Network
  readonly keyDomainId: string
  readonly accountId: string
}

export interface WorkbenchSiteConnection extends WorkbenchConnectionScope {
  readonly origin: string
}

export interface WorkbenchConnectionStore {
  has(origin: string, scope: WorkbenchConnectionScope): Promise<boolean>
  put(origin: string, scope: WorkbenchConnectionScope): Promise<void>
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isSiteOrigin(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 2048) return false
  try {
    const url = new URL(value)
    return (url.protocol === 'https:' || url.protocol === 'http:') && url.origin === value
  } catch {
    return false
  }
}

function isBoundedString(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 512 &&
    value.trim() === value &&
    !/[\u0000-\u001f\u007f-\u009f]/.test(value)
  )
}

function parseConnection(value: unknown): WorkbenchSiteConnection {
  if (
    !isRecord(value) ||
    Object.keys(value).length !== 5 ||
    value.schemaVersion !== 1 ||
    !isSiteOrigin(value.origin) ||
    (value.network !== 'mainnet' && value.network !== 'testnet') ||
    !isBoundedString(value.keyDomainId) ||
    !isBoundedString(value.accountId)
  ) {
    throw new Error('Stored workbench connection is invalid')
  }
  return Object.freeze({
    origin: value.origin,
    network: value.network,
    keyDomainId: value.keyDomainId,
    accountId: value.accountId
  })
}

function pickScope(scope: WorkbenchConnectionScope): WorkbenchConnectionScope {
  return { network: scope.network, keyDomainId: scope.keyDomainId, accountId: scope.accountId }
}

function connectionKey(connection: WorkbenchSiteConnection): string {
  return `${CONNECTION_PREFIX}${[
    connection.origin,
    connection.network,
    connection.keyDomainId,
    connection.accountId
  ]
    .map(encodeURIComponent)
    .join(':')}`
}

// Stored connections that parse and sit under their own key; anything else matches nothing.
function storedConnections(values: Record<string, unknown>): [string, WorkbenchSiteConnection][] {
  return Object.entries(values).flatMap(([key, value]) => {
    if (!key.startsWith(CONNECTION_PREFIX)) return []
    try {
      const connection = parseConnection(value)
      return key === connectionKey(connection) ? [[key, connection]] : []
    } catch {
      return []
    }
  })
}

/**
 * Which accounts each workbench site may use, kept per origin, network, wallet and account in
 * local storage. Disconnecting the site, removing the account and changing network mode clear
 * them.
 */
export class ChromeWorkbenchConnectionStore implements WorkbenchConnectionStore {
  async has(origin: string, scope: WorkbenchConnectionScope): Promise<boolean> {
    let connection: WorkbenchSiteConnection
    try {
      connection = parseConnection({ schemaVersion: 1, origin, ...pickScope(scope) })
    } catch {
      return false
    }
    const key = connectionKey(connection)
    const value = (await chrome.storage.local.get(key))[key]
    if (value === undefined) return false
    try {
      return connectionKey(parseConnection(value)) === key
    } catch {
      return false
    }
  }

  put(origin: string, scope: WorkbenchConnectionScope): Promise<void> {
    const connection = parseConnection({ schemaVersion: 1, origin, ...pickScope(scope) })
    // A removed account keeps its deletion marker until cleanup finishes; it gets no new grant.
    return withUndeletedWalletAccountMetadata(
      connection.keyDomainId,
      connection.accountId,
      connection.network,
      () =>
        connectionWrites.run(() =>
          chrome.storage.local.set({
            [connectionKey(connection)]: { schemaVersion: 1, ...connection }
          })
        )
    )
  }

  async list(network: Network): Promise<readonly WorkbenchSiteConnection[]> {
    return Object.freeze(
      storedConnections(await chrome.storage.local.get(null))
        .map(([, connection]) => connection)
        .filter(connection => connection.network === network)
    )
  }

  /** Disconnecting a site from the wallet ends its workbench connection in every account. */
  deleteByOrigin(origin: string): Promise<void> {
    return this.remove(connection => connection.origin === origin)
  }

  /** Removes the connections of one account, or of every account of a wallet. */
  deleteByAccount(keyDomainId: string, accountId?: string): Promise<void> {
    return this.remove(
      connection =>
        connection.keyDomainId === keyDomainId &&
        (accountId === undefined || connection.accountId === accountId)
    )
  }

  clear(): Promise<void> {
    return connectionWrites.run(async () => {
      const keys = Object.keys(await chrome.storage.local.get(null)).filter(key =>
        key.startsWith(CONNECTION_PREFIX)
      )
      if (keys.length > 0) await chrome.storage.local.remove(keys)
    })
  }

  private remove(matches: (connection: WorkbenchSiteConnection) => boolean): Promise<void> {
    return connectionWrites.run(async () => {
      const keys = storedConnections(await chrome.storage.local.get(null))
        .filter(([, connection]) => matches(connection))
        .map(([key]) => key)
      if (keys.length > 0) await chrome.storage.local.remove(keys)
    })
  }
}
