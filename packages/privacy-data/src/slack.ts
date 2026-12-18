/**
 * New findings of the hourly PQ Tracker check (packages/web/src/home/privacy/pq-checks.ts), posted
 * to the team's Slack channel through an incoming webhook: the optional SLACK_WEBHOOK_URL secret.
 * Only Slack's own webhook addresses are used.
 */
import type { Finding } from '../../web/src/home/privacy/pq-checks'

const SLACK_HOOKS = 'https://hooks.slack.com/'
export const PQ_TAB_URL = 'https://www.zknoir.com/BN254Monitor?view=pq'

/** Slack reads &, < and > as markup: escaped, a finding can't mention anyone or add links */
function escape(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

function link(url: string | null, label: string): string {
  return url && /^https:\/\/[^\s<>|]+$/.test(url) ? ` <${url}|${label}>` : ''
}

export function checksMessage(findings: readonly Finding[]): { text: string } {
  return {
    text: [
      `*PQ Tracker check* · ${findings.length} to review for the <${PQ_TAB_URL}|post-quantum tab>`,
      ...findings.map(finding => `• ${escape(finding.message)}${link(finding.source, 'Source')}`),
      'Check the primary source, then add or remove a correction in PQ_OVERRIDES ' +
        '(packages/web/src/home/privacy/pq.ts) and tell PQ Tracker at maintainers@altresear.ch.'
    ].join('\n')
  }
}

export function isSlackWebhook(url: string | undefined): url is string {
  return typeof url === 'string' && url.startsWith(SLACK_HOOKS)
}

export async function postToSlack(
  url: string,
  body: { text: string },
  fetcher: typeof fetch = fetch
): Promise<void> {
  const response = await fetcher(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(5_000)
  })
  if (!response.ok) throw new Error(`Slack answered ${response.status}`)
}
