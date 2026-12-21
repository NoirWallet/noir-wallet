import { expect, test } from '@playwright/test'
import type { PlannedNotification } from '../src/alert-state'
import { formatSlackNotification, sendSlackNotification } from '../src/slack'

const NOTIFICATION: PlannedNotification = {
  kind: 'opened',
  level: 'WARN',
  chainId: 'zcash-mainnet',
  failed: 4,
  total: 9,
  counts: { rpc: 4, bonsai: 0, mempool: 0 },
  items: [
    {
      chainId: 'zcash-mainnet',
      chain: 'zcash',
      network: 'mainnet',
      targetId: 'deltarpc-web-1',
      targetLabel: 'DeltaRPC Singapore Proxy 1',
      check: 'GetSubtreeRoots',
      consecutiveFailures: 2,
      consecutiveSuccesses: 0,
      incidentOpen: true,
      lastError: 'Timed out after 20000ms',
      lastHeight: 3_100_000
    }
  ]
}

test('formats a plain Slack alert with required RPC context', () => {
  const payload = formatSlackNotification(
    {
      ...NOTIFICATION,
      counts: { rpc: 4, bonsai: 1, mempool: 0 },
      items: [
        ...NOTIFICATION.items,
        {
          ...NOTIFICATION.items[0],
          check: 'GetAddressUtxos',
          lastError: 'gRPC status 14: private server message'
        }
      ]
    },
    Date.UTC(2026, 8, 4, 1, 2, 3)
  )
  const encoded = JSON.stringify(payload)

  expect(encoded).not.toContain('@channel')
  expect(payload.text).toBe(
    '2026-09-04T01:02:03.000Z WARN zcash-mainnet opened: 4/9 nodes failing\nRPC: 4 | Bonsai: 1 | Mempool: 0\nhttps://zcashwebrpc1.deltarpc.com: GetSubtreeRoots (Timed out after 20000ms), GetAddressUtxos (gRPC status 14)\nZcash RPC status: https://rpc.zknoir.com/'
  )
  expect(payload.blocks).toHaveLength(2)
  expect(payload.blocks[1].text.text).toBe('<https://rpc.zknoir.com/|Zcash RPC status>')
})

test('posts the alert without exposing the webhook', async () => {
  let requestBody = ''
  await sendSlackNotification(
    'https://hooks.slack.com/services/T000/B000/secret',
    NOTIFICATION,
    2_000,
    async (_input, init) => {
      requestBody = String(init?.body)
      return new Response('ok', { status: 200 })
    }
  )

  expect(requestBody).toContain('https://zcashwebrpc1.deltarpc.com')
  expect(requestBody).not.toContain('T000/B000/secret')
  expect(JSON.parse(requestBody)).not.toHaveProperty('attachments')
})

test('throws when Slack does not accept the notification', async () => {
  await expect(
    sendSlackNotification(
      'https://hooks.slack.com/services/T000/B000/secret',
      NOTIFICATION,
      0,
      async () => new Response('rate limited', { status: 429 })
    )
  ).rejects.toThrow('Slack webhook returned HTTP 429')
})
