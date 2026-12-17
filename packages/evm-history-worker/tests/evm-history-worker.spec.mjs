import { test } from 'node:test'
import { expect } from '@playwright/test'

const PROBE_ADDRESS = '0x000000000000000000000000000000000000dEaD'
const HISTORY_KINDS = ['transactions', 'transfers']

function historyOrigin() {
  const url = new URL(
    process.env.EVM_HISTORY_API_ORIGIN?.trim() || 'https://history-proxy.zknoir.com'
  )
  if (url.protocol !== 'https:' || url.href !== `${url.origin}/`) {
    throw new Error('EVM_HISTORY_API_ORIGIN must be a credential-free HTTPS origin')
  }
  return url.origin
}

async function probeHistory(origin, kind, chainIds) {
  const response = await fetch(new URL('/v1/history', origin), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ kind, chainIds, address: PROBE_ADDRESS }),
    signal: AbortSignal.timeout(20_000)
  })
  expect(response.status, `${kind} ${chainIds.join(',')} history probe`).toBe(200)
  const envelope = await response.json()
  expect(envelope).toMatchObject({ version: 1, items: expect.any(Array) })
  expect(envelope.failedChainIds ?? []).toEqual([])
  expect(envelope.items.length).toBeLessThanOrEqual(kind === 'transactions' ? 200 : 2000)
  for (const item of envelope.items) {
    expect(chainIds).toContain(item.chainId)
  }
}

test(
  'live EVM history Worker',
  {
    skip: process.env.LIVE_EVM_HISTORY_PROXY !== '1',
    timeout: 180_000
  },
  async context => {
    const origin = historyOrigin()
    const health = await fetch(`${origin}/health`, { signal: AbortSignal.timeout(20_000) })
    expect(health.status).toBe(200)
    await expect(health.json()).resolves.toEqual({ ok: true })
    const response = await fetch(new URL('/v1/history/capabilities', origin), {
      signal: AbortSignal.timeout(20_000)
    })
    expect(response.status).toBe(200)
    const capabilities = await response.json()
    expect(capabilities).toMatchObject({ version: 1, chainIds: expect.any(Array) })
    const { chainIds } = capabilities
    expect(chainIds.length).toBeGreaterThan(0)
    expect(chainIds.length).toBeLessThanOrEqual(16)
    expect(new Set(chainIds).size).toBe(chainIds.length)
    for (const chainId of chainIds) expect(chainId).toMatch(/^eip155:[1-9][0-9]*$/)
    await context.test('probes native and token history on each advertised chain', async () => {
      const probes = chainIds.flatMap(chainId => HISTORY_KINDS.map(kind => ({ chainId, kind })))
      for (let offset = 0; offset < probes.length; offset += 3) {
        await Promise.all(
          probes
            .slice(offset, offset + 3)
            .map(({ chainId, kind }) => probeHistory(origin, kind, [chainId]))
        )
      }
    })

    if (chainIds.length > 1) {
      await context.test('probes multi-chain native and token history', async () => {
        for (const kind of HISTORY_KINDS) {
          await probeHistory(origin, kind, chainIds)
        }
      })
    }
  }
)
