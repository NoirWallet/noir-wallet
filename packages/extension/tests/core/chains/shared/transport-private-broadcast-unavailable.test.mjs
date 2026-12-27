import assert from 'node:assert/strict'
import { test } from 'node:test'

const { readTransportRouting } = await import('../../../../src/infrastructure/transport/preferences.ts')
const { lookupTransaction } = await import('../../../../src/infrastructure/chains/zcash/zcash-node-rpc.ts')
const { setTransportPrivateFetchRelay } =
  await import('../../../../src/infrastructure/transport/private-fetch-relay.ts')

const NODE = 'https://node.example'
const TXID = 'ab'.repeat(32)

test('a build without the private tunnel ignores a stored routing preference', async t => {
  const originalChrome = globalThis.chrome
  const originalFetch = globalThis.fetch
  t.after(() => {
    globalThis.chrome = originalChrome
    globalThis.fetch = originalFetch
  })
  globalThis.chrome = {
    storage: {
      local: {
        async get(key) {
          return {
            [key]: JSON.stringify({
              state: { privateTransportEnabled: true, privateTransportGroups: ['broadcast'] },
              version: 0
            })
          }
        }
      }
    }
  }
  const directCalls = []
  globalThis.fetch = async input => {
    directCalls.push(String(input))
    return Response.json({ result: { txid: TXID, confirmations: 2 } })
  }
  setTransportPrivateFetchRelay(async () => {
    throw new Error('relay must not be used')
  })

  const routing = await readTransportRouting()
  assert.equal(routing.enabled, false)
  assert.equal(routing.groups.broadcast, false)
  assert.deepEqual(await lookupTransaction({ nodeRpcUrl: NODE }, TXID), {
    status: 'confirmed',
    confirmations: 2
  })
  assert.deepEqual(directCalls, [NODE])
})
