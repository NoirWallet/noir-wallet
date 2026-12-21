export interface TransportProvider {
  readonly id: string
  readonly name: string
  readonly page: string
  readonly introImage?: string
  readonly connectSrc?: readonly string[]
}

const registry: readonly TransportProvider[] = [
  {
    id: 'nym',
    name: 'Nym',
    page: 'src/infrastructure/transport/providers/nym/index.html',
    introImage: 'https://assets.zknoir.com/images/nym-ad-bg.svg',
    connectSrc: ['wss:']
  }
]

export const providers = registry.filter(
  provider => process.env[`${provider.id.toUpperCase()}_PRIVATE_BROADCAST`] !== '0'
)

const pages = new Set<string>()
const ids = new Set<string>()
for (const { id, page } of providers) {
  if (!/^[a-z][a-z0-9-]*$/.test(id) || ids.has(id) || pages.has(page)) {
    throw new Error(`Invalid or duplicate transport provider: ${id}`)
  }
  ids.add(id)
  pages.add(page)
}
