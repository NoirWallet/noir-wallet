import { DurableObject } from 'cloudflare:workers'
import { handleSignupRequest } from './api'
import {
  FEEDBACK_PATH,
  handleFeedbackRequest,
  scheduleFrom,
  type FeedbackSettings,
  type LetterEntry
} from './feedback-api'
import { FeedbackStore } from './feedback-store'
import { isSlackWebhook, postToSlack } from './slack'
import { SignupStore } from './signup-store'
import { readMailSettings, type MailSecrets } from './signup-mail'
import { ensureMailAlarm, runSignupMailAlarm, scheduleNextMail } from './mail-delivery'
import { sendGmail } from './gmail-smtp'

interface Env extends MailSecrets {
  FROST_VOTES: DurableObjectNamespace<FrostVotes>
  FEEDBACK_LETTERS: DurableObjectNamespace<FeedbackLetters>
  ALLOWED_ORIGINS: string
  MAIL_MODE?: string
  /** The feedback program's rounds (feedback-api.ts); the site's feedbackProgram.ts matches them */
  FEEDBACK_FIRST_ROUND_START?: string
  FEEDBACK_ROUND_DAYS?: string
  FEEDBACK_ROUND_COUNT?: string
  /** The bearer token for /api/feedback/export, at least 32 characters; the export is off without it */
  FEEDBACK_EXPORT_TOKEN?: string
  /** The branch previews' host suffix (.noir-wallet.pages.dev): their pages may send letters too */
  FEEDBACK_PREVIEW_SUFFIX?: string
  /** Cloudflare Turnstile on the feedback form, on when both are set */
  TURNSTILE_SITE_KEY?: string
  TURNSTILE_SECRET?: string
  /** The team channel's Slack incoming webhook; new letters are posted there when it is set */
  SLACK_WEBHOOK_URL?: string
}

// Preserve the deployed class and binding names while using a separate object for signups.
export class FrostVotes extends DurableObject<Env> {
  private readonly signups: SignupStore

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    this.signups = new SignupStore(ctx.storage.sql, callback =>
      ctx.storage.transactionSync(callback)
    )
    ctx.blockConcurrencyWhile(async () => {
      await this.scheduleMail()
    })
  }

  async register(email: string, createdAt: number): Promise<void> {
    if (this.env.MAIL_MODE === 'disabled') {
      this.signups.register(email, createdAt)
      return
    }
    readMailSettings(this.env)
    // Schedule first so an interrupted request cannot leave a committed job without an alarm.
    await ensureMailAlarm(this.ctx.storage, Date.now() + 1000)
    this.signups.registerWithMail(email, createdAt, crypto.randomUUID())
  }

  async ready(): Promise<void> {
    this.signups.ready()
    if (this.env.MAIL_MODE !== 'disabled') readMailSettings(this.env)
  }

  async alarm(): Promise<void> {
    if (this.env.MAIL_MODE === 'disabled') return
    await runSignupMailAlarm(
      this.signups,
      this.ctx.storage,
      () => readMailSettings(this.env),
      sendGmail
    )
  }

  private async scheduleMail(): Promise<void> {
    if (this.env.MAIL_MODE === 'disabled') return
    await scheduleNextMail(this.signups, this.ctx.storage)
  }
}

/** The feedback program's letters (feedback-api.ts), one object for all of them */
export class FeedbackLetters extends DurableObject<Env> {
  private readonly letters: FeedbackStore

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    this.letters = new FeedbackStore(ctx.storage.sql, callback =>
      ctx.storage.transactionSync(callback)
    )
  }

  async submit(entry: LetterEntry, round: number, ip: string, now: number) {
    const result = await this.letters.submit(entry, round, ip, now)
    if (!result.ok) return result
    // Slack hears about it after the writer's answer, and a Slack failure never fails the letter
    const webhook = this.env.SLACK_WEBHOOK_URL?.trim()
    if (result.notice && isSlackWebhook(webhook)) {
      this.ctx.waitUntil(
        postToSlack(webhook, result.notice).catch((error: unknown) => {
          console.error('Slack notice failed', error instanceof Error ? error.message : error)
        })
      )
    }
    return { ok: true as const }
  }

  list(round: number | null) {
    return this.letters.letters(round)
  }
}

function allowedOrigins(env: Env): string[] {
  return env.ALLOWED_ORIGINS.split(',').map(value => value.trim())
}

function feedbackSettings(env: Env): FeedbackSettings {
  const token = env.FEEDBACK_EXPORT_TOKEN?.trim() ?? ''
  const siteKey = env.TURNSTILE_SITE_KEY?.trim() ?? ''
  const secret = env.TURNSTILE_SECRET?.trim() ?? ''
  // A suffix must start with a dot, so it can only match whole subdomains
  const preview = env.FEEDBACK_PREVIEW_SUFFIX?.trim() ?? ''
  return {
    allowedOrigins: allowedOrigins(env),
    previewSuffix: preview.startsWith('.') && preview.length > 1 ? preview : null,
    schedule: scheduleFrom(
      env.FEEDBACK_FIRST_ROUND_START,
      env.FEEDBACK_ROUND_DAYS,
      env.FEEDBACK_ROUND_COUNT
    ),
    exportToken: token.length >= 32 ? token : null,
    turnstile: siteKey && secret ? { siteKey, secret } : null
  }
}

export default {
  fetch(request, env): Promise<Response> {
    const { pathname } = new URL(request.url)
    if (pathname === FEEDBACK_PATH || pathname.startsWith(`${FEEDBACK_PATH}/`)) {
      let settings: FeedbackSettings
      try {
        settings = feedbackSettings(env)
      } catch {
        return Promise.resolve(Response.json({ error: 'FEEDBACK_UNAVAILABLE' }, { status: 503 }))
      }
      const stub = env.FEEDBACK_LETTERS.get(env.FEEDBACK_LETTERS.idFromName('feedback-letters-v1'))
      return handleFeedbackRequest(
        request,
        {
          submit: (entry, round, ip, now) => stub.submit(entry, round, ip, now),
          letters: round => stub.list(round)
        },
        settings
      )
    }
    const id = env.FROST_VOTES.idFromName('frost-early-signup-v1')
    const signups = env.FROST_VOTES.get(id)
    return handleSignupRequest(request, signups, allowedOrigins(env))
  }
} satisfies ExportedHandler<Env>
