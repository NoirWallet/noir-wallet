import { parseProductReleases } from '@/core/extension-update/release-notes'
import { request } from '@/lib/fetch'

export async function fetchProductReleases() {
  const manifest = await request('https://www.zknoir.com/changelog.json', {
    redirect: 'follow',
    timeoutMs: 5_000,
    maxBytes: 64 * 1024
  })
  return parseProductReleases(manifest)
}
