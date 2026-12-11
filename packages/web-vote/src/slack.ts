/**
 * New letters in the team's Slack channel, through an incoming webhook (the SLACK_WEBHOOK_URL
 * secret). A note gives the round, the letter's number and its opening; the reward address and
 * the contact stay out of Slack, in the export.
 */
import { TEST_ROUND, type Persona } from './feedback-api'
import type { Notice } from './feedback-store'

const SLACK_HOOKS = 'https://hooks.slack.com/'
const EXCERPT_LENGTH = 400

const PERSONAS: Record<Persona, string> = {
  evm: 'EVM user',
  zcash: 'Zcash user',
  both: 'EVM and Zcash user'
}

/** Slack reads &, < and > as markup: escaped, a letter can't mention anyone or add links */
function escape(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

export function slackMessage(notice: Notice): { text: string } {
  if (notice.kind === 'overflow') {
    return {
      text: 'Lots of letters are coming in this hour, so the rest of them are not posted here one by one. Every letter is in the feedback export.'
    }
  }
  const test = notice.round === TEST_ROUND
  const facts = [
    test ? 'from a branch preview, not counted' : `Round ${notice.round}`,
    `No. ${notice.number}`,
    notice.persona ? PERSONAS[notice.persona] : null,
    notice.link ? 'with a link' : null,
    notice.contact ? 'with a contact' : null
  ].filter(fact => fact !== null)
  const letter = [...notice.letter]
  const excerpt =
    letter.length > EXCERPT_LENGTH ? `${letter.slice(0, EXCERPT_LENGTH).join('')}…` : notice.letter
  const quote = escape(excerpt)
    .split('\n')
    .map(line => `> ${line}`)
    .join('\n')
  return { text: `*${test ? 'Test letter' : 'New letter'}* · ${facts.join(' · ')}\n${quote}` }
}

/** Only Slack's own webhook addresses get letters */
export function isSlackWebhook(url: string | undefined): url is string {
  return typeof url === 'string' && url.startsWith(SLACK_HOOKS)
}

export async function postToSlack(
  url: string,
  notice: Notice,
  fetcher: typeof fetch = fetch
): Promise<void> {
  const response = await fetcher(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(slackMessage(notice)),
    signal: AbortSignal.timeout(5_000)
  })
  if (!response.ok) throw new Error(`Slack answered ${response.status}`)
}
