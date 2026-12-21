/**
 * New letters in the team's Slack channel, through an incoming webhook (the SLACK_WEBHOOK_URL
 * secret). A note gives the round, the letter's number, the whole letter and its link; the reward
 * address and the contact stay out of Slack, in the export.
 */
import { TEST_ROUND, type Persona } from './feedback-api'
import type { Notice } from './feedback-store'

const SLACK_HOOKS = 'https://hooks.slack.com/'

const PERSONAS: Record<Persona, string> = {
  evm: 'EVM user',
  zcash: 'Zcash user',
  both: 'EVM and Zcash user'
}

/** Slack reads &, < and > as markup: escaped, a letter can't mention anyone or add links */
function escape(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

/** Links in a letter stay plain links: strangers' pages and pictures get no preview in the channel */
function post(text: string) {
  return { text, unfurl_links: false, unfurl_media: false }
}

export function slackMessage(notice: Notice): ReturnType<typeof post> {
  if (notice.kind === 'overflow') {
    return post(
      'Lots of letters are coming in this hour, so the rest of them are not posted here one by one. Every letter is in the feedback export.'
    )
  }
  const test = notice.round === TEST_ROUND
  const facts = [
    test ? 'from a branch preview, not counted' : `Round ${notice.round}`,
    `No. ${notice.number}`,
    notice.persona ? PERSONAS[notice.persona] : null,
    notice.contact ? 'with a contact' : null
  ].filter(fact => fact !== null)
  // The longest letter (5,000 characters) fits: Slack may split a post past about 4,000, and cuts
  // one only past 40,000
  const quote = escape(notice.letter)
    .split('\n')
    .map(line => `> ${line}`)
    .join('\n')
  const enclosed = notice.link === null ? '' : `\nEnclosed: ${escape(notice.link)}`
  return post(
    `*${test ? 'Test letter' : 'New letter'}* · ${facts.join(' · ')}\n${quote}${enclosed}`
  )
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
