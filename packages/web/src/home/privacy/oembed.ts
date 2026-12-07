/**
 * Reads an official post from X's public oEmbed answer (publish.twitter.com/oembed), so the
 * dashboard can show the post as its own card without loading X's script on the page.
 */
import type { Post } from './types'

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December'
]

const ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  mdash: '—',
  ndash: '–',
  hellip: '…',
  rsquo: '’',
  lsquo: '‘',
  rdquo: '”',
  ldquo: '“'
}

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, name: string) => {
    if (name.startsWith('#x') || name.startsWith('#X')) {
      return String.fromCodePoint(Number.parseInt(name.slice(2), 16))
    }
    if (name.startsWith('#')) return String.fromCodePoint(Number.parseInt(name.slice(1), 10))
    return ENTITIES[name.toLowerCase()] ?? match
  })
}

/** 'December 6, 2026' → '2026-12-06' */
function isoDay(text: string): string | null {
  const match = /^([A-Z][a-z]+) (\d{1,2}), (\d{4})$/.exec(text.trim())
  const month = match ? MONTHS.indexOf(match[1]) : -1
  if (!match || month < 0) return null
  return `${match[3]}-${String(month + 1).padStart(2, '0')}-${match[2].padStart(2, '0')}`
}

export function postFromOembed(url: string, value: unknown): Post | null {
  if (typeof value !== 'object' || value === null) return null
  const { html, author_name: author, author_url: authorUrl } = value as Record<string, unknown>
  if (typeof html !== 'string' || typeof author !== 'string' || typeof authorUrl !== 'string') {
    return null
  }
  const handle = /^https?:\/\/(?:www\.)?(?:twitter|x)\.com\/([A-Za-z0-9_]{1,15})(?:[/?#]|$)/.exec(
    authorUrl
  )?.[1]
  const paragraph = /<p\b[^>]*>([\s\S]*?)<\/p>/i.exec(html)?.[1]
  const day = /<a\b[^>]*>([A-Z][a-z]+ \d{1,2}, \d{4})<\/a>\s*<\/blockquote>/i.exec(html)?.[1]
  const date = day ? isoDay(day) : null
  if (!handle || paragraph === undefined || !date) return null
  const text = decodeEntities(
    paragraph
      .replace(/<br\s*\/?>/gi, '\n')
      // Attached pictures are links to pic.x.com; the card shows text only
      .replace(/<a\b[^>]*>\s*pic\.(?:twitter|x)\.com\/[^<]*<\/a>/gi, '')
      .replace(/<[^>]+>/g, '')
  )
    .replace(/[ \t]+\n/g, '\n')
    .trim()
  return text ? { url, author, handle, date, text } : null
}
