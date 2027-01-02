import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { expect } from '@playwright/test'
import { lightwalletd } from '../../../../src/infrastructure/chains/zcash/lightwalletd-client.ts'
import { getNetworkConfig } from '../../../../src/infrastructure/chains/runtime-network.ts'
import { setActiveChainEndpointSettings } from '../../../../src/infrastructure/chains/active-chain-endpoint-settings.ts'
import { getZcashChainId } from '../../../../src/core/chains/registry'

function encodeVarint(value) {
  const bytes = []
  do {
    const byte = value % 128
    value = Math.floor(value / 128)
    bytes.push(value ? byte | 0x80 : byte)
  } while (value)
  return bytes
}

function grpcWebResponse(message) {
  const trailer = new TextEncoder().encode('grpc-status: 0\r\n')
  const body = new Uint8Array(message.length + trailer.length + 10)
  new DataView(body.buffer).setUint32(1, message.length)
  body.set(message, 5)
  body[message.length + 5] = 0x80
  new DataView(body.buffer).setUint32(message.length + 6, trailer.length)
  body.set(trailer, message.length + 10)
  return new Response(body, {
    headers: { 'content-type': 'application/grpc-web+proto' }
  })
}

function blockRpc(latestHeight, blockTime = height => height * 10) {
  const requestedHeights = []
  const fetchFunction = async (url, options) => {
    if (String(url).endsWith('/GetLatestBlock')) {
      return grpcWebResponse(Uint8Array.from([0x08, ...encodeVarint(latestHeight)]))
    }
    const request = new Uint8Array(options.body)
    let height = 0
    let multiplier = 1
    for (const byte of request.subarray(6)) {
      height += (byte & 0x7f) * multiplier
      if ((byte & 0x80) === 0) break
      multiplier *= 128
    }
    requestedHeights.push(height)
    return grpcWebResponse(
      Uint8Array.from([0x10, ...encodeVarint(height), 0x28, ...encodeVarint(blockTime(height))])
    )
  }
  return { fetchFunction, requestedHeights }
}

test.describe('worker-free birthday lookup', () => {
  test('adapts to changing block intervals and only accepts RPC-verified early birthdays', async () => {
    const timestamp = Date.UTC(2026, 9, 1) / 1000
    const boundary = 3_000_000
    for (const [spacing, recentSpacing, maxRequests] of [
      [75, 75, 3],
      [25, 25, 4],
      [150, 150, 4],
      [75, 25, 6]
    ]) {
      const blockTime = height => {
        const distance = height - boundary
        return (
          timestamp +
          Math.min(distance, 40_000) * spacing +
          Math.max(0, distance - 40_000) * recentSpacing
        )
      }
      const rpc = blockRpc(boundary + 50_000, blockTime)
      let requests = 0
      const client = lightwalletd(getNetworkConfig('mainnet'), {
        fetcher: async (url, options) => {
          requests++
          return rpc.fetchFunction(url, options)
        }
      })
      const height = await client.getBlockHeightByTime(timestamp)
      assert.ok(rpc.requestedHeights.includes(height))
      assert.ok(
        requests <= maxRequests,
        `Unexpected ${requests} requests for ${spacing}/${recentSpacing}s blocks`
      )
      const lead = timestamp - blockTime(height)
      assert.ok(lead >= 7200 && lead <= 43200)
    }
  })

  test('falls back to a verified boundary when probe times do not advance', async () => {
    const timestamp = Date.UTC(2026, 9, 1) / 1000
    const boundary = 3_000_000
    const rpc = blockRpc(
      boundary + 50_000,
      height => timestamp + Math.min(height - boundary, 10_000) * 75
    )
    const client = lightwalletd(getNetworkConfig('mainnet'), { fetcher: rpc.fetchFunction })
    assert.equal(await client.getBlockHeightByTime(timestamp), boundary)
    assert.ok(rpc.requestedHeights.includes(boundary))
  })

  test('preserves Sapling and tip boundaries on both networks', async () => {
    for (const [network, activationHeight] of [
      ['mainnet', 419_200],
      ['testnet', 280_000]
    ]) {
      const latestHeight = activationHeight + 10
      const rpc = blockRpc(latestHeight)
      const client = lightwalletd(getNetworkConfig(network), { fetcher: rpc.fetchFunction })
      assert.equal(await client.getBlockHeightByTime(activationHeight * 10), 0)
      assert.equal(await client.getBlockHeightByTime(latestHeight * 10), latestHeight)
      assert.equal(
        await client.getBlockHeightByTime(activationHeight * 10 + 55),
        activationHeight + 6
      )
      assert.ok(rpc.requestedHeights.includes(activationHeight))
      assert.ok(rpc.requestedHeights.includes(latestHeight))
    }
  })

  test('limits the whole lookup to one budget', async () => {
    let requests = 0
    const rpc = blockRpc(419_210)
    const fetcher = async (url, options) => {
      requests += 1
      await delay(25, undefined, { signal: options.signal })
      return rpc.fetchFunction(url, options)
    }
    const client = lightwalletd(getNetworkConfig('mainnet'), { fetcher })
    await assert.rejects(client.getBlockHeightByTime(4_192_055, 65), { name: 'TimeoutError' })
    assert.ok(requests >= 2)
  })

  test('aborts an in-flight block request', async () => {
    const controller = new AbortController()
    const rpc = blockRpc(419_210)
    let reachedBlockRequest = false
    const fetcher = async (url, options) => {
      if (String(url).endsWith('/GetLatestBlock')) return rpc.fetchFunction(url, options)
      reachedBlockRequest = true
      controller.abort()
      options.signal.throwIfAborted()
      return rpc.fetchFunction(url, options)
    }
    const client = lightwalletd(getNetworkConfig('mainnet'), { fetcher, signal: controller.signal })
    await assert.rejects(client.getBlockHeightByTime(4_192_055), { name: 'AbortError' })
    assert.strictEqual(reachedBlockRequest, true)
  })
})

test('keeps date lookup on the selected custom RPC for either global network', async () => {
  for (const [network, activationHeight] of [
    ['mainnet', 419200],
    ['testnet', 280000]
  ]) {
    const url = 'https://selected-rpc.example'
    setActiveChainEndpointSettings({
      schemaVersion: 1,
      customEvmNetworks: [],
      overrides: [
        {
          chainId: getZcashChainId(network),
          rpc: { protocol: 'zcash-lightwalletd', label: 'Selected', url }
        }
      ]
    })
    try {
      const rpc = blockRpc(activationHeight + 10)
      const urls = []
      const client = lightwalletd(getNetworkConfig(network), {
        fetcher: async (requestUrl, options) => {
          urls.push(String(requestUrl))
          return rpc.fetchFunction(requestUrl, options)
        }
      })
      await client.getBlockHeightByTime(activationHeight * 10 + 55)
      expect(urls.length).toBeGreaterThan(0)
      expect(urls.every(requestUrl => requestUrl.startsWith(url + '/'))).toBe(true)
    } finally {
      setActiveChainEndpointSettings()
    }
  }
})
