import type { PlannedNotification } from './alert-state'
import { getMonitorTargets } from './registry'
import { probeErrorReason } from './types'

const SLACK_TIMEOUT_MS = 5_000
const SECTION_CONTENT_LIMIT = 2_950
const STATUS_PAGE_URL = 'https://rpc.zknoir.com/'
const RPC_URLS = new Map(
  getMonitorTargets().map(target => [`${target.chainId}:${target.id}`, target.url])
)

export type SlackFetchFunction = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>

interface SlackPayload {
  text: string
  blocks: Array<{
    type: 'section'
    text: { type: 'mrkdwn'; text: string }
  }>
}

export function formatSlackNotification(
  notification: PlannedNotification,
  generatedAt: number,
  reminderUserIds?: string
): SlackPayload {
  const { chainId, kind, counts, failed, total } = notification
  const mentions = kind === 'reminder' ? formatMentions(reminderUserIds) : ''
  const level = kind === 'recovery' ? 'INFO' : notification.level
  const utcTime = new Date(generatedAt).toISOString()
  const lines = [
    `${utcTime} ${level} ${chainId} ${kind}: ${failed}/${total} nodes failing`,
    `RPC: ${counts.rpc} | Bonsai: ${counts.bonsai} | Mempool: ${counts.mempool}`
  ]
  const providers = new Map<string, string[]>()
  for (const item of notification.items) {
    const method = [item.check, item.pool, item.fullHistory ? 'history' : undefined]
      .filter(Boolean)
      .join('/')
    const provider = RPC_URLS.get(`${chainId}:${item.targetId}`) ?? item.targetLabel
    const errors = providers.get(provider) ?? []
    const reason = probeErrorReason(item.lastError)
    errors.push(reason ? `${method} (${reason})` : method)
    providers.set(provider, errors)
  }
  for (const [provider, errors] of providers) lines.push(`${provider}: ${errors.join(', ')}`)
  const sections: string[] = []
  let section = ''
  for (const line of lines) {
    const escaped = escapeMrkdwn(line).slice(0, SECTION_CONTENT_LIMIT)
    if (section.length + escaped.length + 1 > SECTION_CONTENT_LIMIT) {
      sections.push(section)
      section = ''
    }
    section = section ? `${section}\n${escaped}` : escaped
  }
  if (section) sections.push(section)

  return {
    text: mentions + [...lines, `Zcash RPC status: ${STATUS_PAGE_URL}`].join('\n'),
    blocks: [
      ...sections.map(text => ({
        type: 'section' as const,
        text: { type: 'mrkdwn' as const, text: `\`\`\`\n${text}\n\`\`\`` }
      })),
      {
        type: 'section',
        text: { type: 'mrkdwn', text: `${mentions}<${STATUS_PAGE_URL}|Zcash RPC status>` }
      }
    ]
  }
}

export async function sendSlackNotification(
  webhookUrl: string,
  notification: PlannedNotification,
  generatedAt: number,
  {
    reminderUserIds,
    fetchFunction = fetch
  }: {
    reminderUserIds?: string
    fetchFunction?: SlackFetchFunction
  } = {}
): Promise<void> {
  const validatedUrl = validateSlackWebhookUrl(webhookUrl)
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), SLACK_TIMEOUT_MS)

  try {
    const response = await fetchFunction(validatedUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(formatSlackNotification(notification, generatedAt, reminderUserIds)),
      redirect: 'manual',
      signal: controller.signal
    })

    if (!response.ok) {
      throw new Error(`Slack webhook returned HTTP ${response.status}`)
    }
  } catch (error) {
    if (controller.signal.aborted) {
      throw new Error(`Slack webhook timed out after ${SLACK_TIMEOUT_MS}ms`)
    }
    throw error
  } finally {
    clearTimeout(timeout)
  }
}

function formatMentions(value?: string): string {
  if (typeof value !== 'string') return ''
  const ids = new Set(value.split(/[,\s]+/).filter(id => /^[UW][A-Z0-9]{8,15}$/.test(id)))
  return Array.from(ids, id => `<@${id}> `).join('')
}

function validateSlackWebhookUrl(value: string): string {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new Error('SLACK_WEBHOOK_URL must be a valid URL')
  }

  if (url.protocol !== 'https:' || url.hostname !== 'hooks.slack.com') {
    throw new Error('SLACK_WEBHOOK_URL must be an HTTPS hooks.slack.com URL')
  }
  if (!url.pathname.startsWith('/services/')) {
    throw new Error('SLACK_WEBHOOK_URL must be a Slack Incoming Webhook URL')
  }
  return url.toString()
}

function escapeMrkdwn(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
}
