import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import {
  LETTER_LIMITS,
  handleFeedbackRequest,
  lettersCsv,
  roundAt,
  scheduleFrom
} from '../src/feedback-api.ts'
import { FeedbackStore, NOTICES_PER_HOUR, SENDER_LIMITS, senderOf } from '../src/feedback-store.ts'
import { isSlackWebhook, postToSlack, slackMessage } from '../src/slack.ts'
import { checkShieldedAddress, decodeBech32 } from '../src/zcash-address.ts'

const origin = 'https://www.zknoir.com'
const START = Date.parse('2026-12-09T00:00:00Z')
const DAY = 86_400_000
const HOUR = 3_600_000
const schedule = scheduleFrom('2026-12-09T00:00:00Z', '14', '2')
const EXPORT_TOKEN = 'e'.repeat(40)

// Bech32 and Bech32m encoding, to make well-formed test addresses (nobody holds their keys)
const CHARSET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l'
function polymod(values) {
  const generators = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3]
  let checksum = 1
  for (const value of values) {
    const top = checksum >>> 25
    checksum = ((checksum & 0x1ffffff) << 5) ^ value
    generators.forEach((generator, bit) => {
      if ((top >>> bit) & 1) checksum ^= generator
    })
  }
  return checksum
}
function encode(prefix, bytes, encoding) {
  const words = []
  let buffer = 0
  let bits = 0
  for (const byte of bytes) {
    buffer = (buffer << 8) | byte
    bits += 8
    while (bits >= 5) {
      bits -= 5
      words.push((buffer >> bits) & 31)
    }
    buffer &= (1 << bits) - 1
  }
  if (bits) words.push((buffer << (5 - bits)) & 31)
  const codes = [...prefix].map(char => char.charCodeAt(0))
  const expanded = [...codes.map(code => code >> 5), 0, ...codes.map(code => code & 31)]
  const constant = encoding === 'bech32' ? 1 : 0x2bc830a3
  const mod = polymod([...expanded, ...words, 0, 0, 0, 0, 0, 0]) ^ constant
  const checksum = Array.from({ length: 6 }, (_, index) => (mod >>> (5 * (5 - index))) & 31)
  return `${prefix}1${[...words, ...checksum].map(word => CHARSET[word]).join('')}`
}
const bytes = (length, seed) => Array.from({ length }, (_, index) => (index * 37 + seed) & 0xff)
const SAPLING = encode('zs', bytes(43, 1), 'bech32')
const UNIFIED = encode('u', bytes(61, 7), 'bech32m')

function createStore(t) {
  const database = new DatabaseSync(':memory:')
  t.after(() => database.close())
  const sql = {
    exec(query, ...bindings) {
      const statement = database.prepare(query)
      const isQuery = statement.columns().length > 0
      const rows = isQuery ? statement.all(...bindings) : []
      if (!isQuery) statement.run(...bindings)
      return {
        toArray() {
          return rows
        },
        one() {
          assert.equal(rows.length, 1)
          return rows[0]
        }
      }
    }
  }
  return { database, store: new FeedbackStore(sql), reopen: () => new FeedbackStore(sql) }
}

function settings(overrides = {}) {
  return {
    allowedOrigins: [origin],
    schedule,
    exportToken: EXPORT_TOKEN,
    turnstile: null,
    now: () => START + DAY,
    ...overrides
  }
}

const LETTER = {
  persona: 'zcash',
  prompts: ['lost'],
  letter: 'I got lost when I tried to find the shielded balance on the home screen.',
  link: 'https://github.com/NoirWallet/noir-wallet/pull/1',
  address: UNIFIED,
  contact: '@alice'
}

function post(body = LETTER, headers = {}) {
  return new Request(`${origin}/api/feedback`, {
    method: 'POST',
    headers: {
      origin,
      'content-type': 'application/json',
      'cf-connecting-ip': '198.51.100.7',
      ...headers
    },
    body: typeof body === 'string' ? body : JSON.stringify(body)
  })
}

function get(path, headers = {}) {
  return new Request(`${origin}${path}`, { headers })
}

test('a letter is kept with its round and number, and the answer tells neither the count nor the number', async t => {
  const { store } = createStore(t)
  const first = await handleFeedbackRequest(post(), store, settings())
  assert.equal(first.status, 200)
  assert.deepEqual(await first.json(), { ok: true, round: 1 })
  const second = await handleFeedbackRequest(
    post(
      { ...LETTER, letter: `${LETTER.letter} And the fee screen too.` },
      { 'cf-connecting-ip': '203.0.113.9' }
    ),
    store,
    settings()
  )
  assert.deepEqual(await second.json(), { ok: true, round: 1 })
  const letters = await store.letters(null)
  assert.deepEqual(
    letters.map(letter => [letter.round, letter.number]),
    [
      [1, 1],
      [1, 2]
    ]
  )
  assert.deepEqual(
    { ...letters[0], sender: undefined },
    { ...LETTER, round: 1, number: 1, createdAt: START + DAY, sender: undefined }
  )
  assert.match(letters[0].sender, /^[0-9a-f]{10}$/)
  assert.notEqual(letters[0].sender, letters[1].sender)
})

test('the same letter sent again is kept once, with what the writer added to it', async t => {
  const { store } = createStore(t)
  const kept = async (changes, ip = '198.51.100.7') => {
    const response = await handleFeedbackRequest(
      post({ ...LETTER, ...changes }, { 'cf-connecting-ip': ip }),
      store,
      settings()
    )
    assert.deepEqual(await response.json(), { ok: true, round: 1 })
    const letters = await store.letters(null)
    assert.equal(letters.length, 1)
    return [letters[0].number, letters[0].persona, letters[0].link, letters[0].contact]
  }
  const bare = { persona: null, link: '', contact: '' }
  assert.deepEqual(await kept(bare), [1, null, null, null])
  assert.deepEqual(await kept({ ...bare, link: LETTER.link }), [1, null, LETTER.link, null])
  assert.deepEqual(await kept({}, '203.0.113.9'), [1, 'zcash', LETTER.link, '@alice'])
  // A retry without them takes nothing away
  assert.deepEqual(await kept(bare), [1, 'zcash', LETTER.link, '@alice'])
})

test('letters count toward the round that is open, and are refused outside the rounds', async t => {
  assert.deepEqual(roundAt(schedule, START - 1), { status: 'not-open' })
  assert.deepEqual(roundAt(schedule, START), { status: 'open', round: 1 })
  assert.deepEqual(roundAt(schedule, START + 14 * DAY - 1), { status: 'open', round: 1 })
  assert.deepEqual(roundAt(schedule, START + 14 * DAY), { status: 'open', round: 2 })
  assert.deepEqual(roundAt(schedule, START + 28 * DAY), { status: 'closed' })

  const { store } = createStore(t)
  const early = await handleFeedbackRequest(post(), store, settings({ now: () => START - 1 }))
  assert.equal(early.status, 409)
  assert.deepEqual(await early.json(), { error: 'NOT_OPEN' })
  const late = await handleFeedbackRequest(post(), store, settings({ now: () => START + 28 * DAY }))
  assert.equal(late.status, 409)
  assert.deepEqual(await late.json(), { error: 'CLOSED' })
  const second = await handleFeedbackRequest(
    post(),
    store,
    settings({ now: () => START + 15 * DAY })
  )
  assert.deepEqual(await second.json(), { ok: true, round: 2 })
  assert.deepEqual(
    (await store.letters(2)).map(letter => letter.number),
    [1]
  )
  assert.throws(() => scheduleFrom('soon', '14', '2'))
  assert.throws(() => scheduleFrom('2026-12-09T00:00:00Z', '0', '2'))
})

test('letters are checked before they are kept', async t => {
  const { store } = createStore(t)
  const cases = [
    [{ ...LETTER, letter: 'Too short to help.' }, 'INVALID_LETTER'],
    [{ ...LETTER, letter: 'x'.repeat(5001) }, 'INVALID_LETTER'],
    [{ ...LETTER, letter: `${LETTER.letter}\u0007` }, 'INVALID_LETTER'],
    [{ ...LETTER, letter: undefined }, 'INVALID_LETTER'],
    [{ ...LETTER, address: '' }, 'INVALID_ADDRESS'],
    [{ ...LETTER, address: 't1Rv4exT7bqhZqi2j7xz8bUHDMxwosrjADU' }, 'INVALID_ADDRESS'],
    [{ ...LETTER, address: `${SAPLING.slice(0, -1)}q` }, 'INVALID_ADDRESS'],
    [{ ...LETTER, link: 'javascript:alert(1)' }, 'INVALID_LINK'],
    [{ ...LETTER, link: 'docs.google.com/document/d/1' }, 'INVALID_LINK'],
    [{ ...LETTER, link: `https://example.com/${'a'.repeat(500)}` }, 'INVALID_LINK'],
    [{ ...LETTER, contact: 'x'.repeat(201) }, 'INVALID_CONTACT'],
    [{ ...LETTER, contact: 'line\nbreak' }, 'INVALID_CONTACT'],
    [{ ...LETTER, persona: 'solana' }, 'INVALID_REQUEST'],
    [{ ...LETTER, prompts: ['lost', 'lost'] }, 'INVALID_REQUEST'],
    [{ ...LETTER, prompts: 'lost' }, 'INVALID_REQUEST'],
    [{ ...LETTER, extra: true }, 'INVALID_REQUEST'],
    [[LETTER], 'INVALID_REQUEST'],
    ['{"letter":', 'INVALID_REQUEST']
  ]
  for (const [body, error] of cases) {
    const response = await handleFeedbackRequest(post(body), store, settings())
    assert.equal(response.status, 400, error)
    assert.deepEqual(await response.json(), { error })
  }
  assert.equal((await store.letters(null)).length, 0)
})

test('optional parts may be left out, and the letter keeps its line breaks', async t => {
  const { store } = createStore(t)
  const response = await handleFeedbackRequest(
    post({
      letter: '  I wish Noir could\r\nshow my shielded and transparent balances apart.  ',
      address: ` ${SAPLING.toUpperCase().slice(0, 40)}\n${SAPLING.toUpperCase().slice(40)} `,
      persona: null,
      link: '',
      contact: '   '
    }),
    store,
    settings()
  )
  assert.equal(response.status, 200)
  const [letter] = await store.letters(null)
  assert.deepEqual(
    { ...letter, sender: undefined },
    {
      persona: null,
      prompts: [],
      letter: 'I wish Noir could\nshow my shielded and transparent balances apart.',
      link: null,
      address: SAPLING,
      contact: null,
      round: 1,
      number: 1,
      createdAt: START + DAY,
      sender: undefined
    }
  )
})

test('a filled-in hidden field marks a script, and nothing is kept', async t => {
  const { store } = createStore(t)
  const response = await handleFeedbackRequest(
    post({ ...LETTER, subject: 'Buy now' }),
    store,
    settings()
  )
  assert.equal(response.status, 400)
  assert.deepEqual(await response.json(), { error: 'INVALID_REQUEST' })
  assert.equal((await store.letters(null)).length, 0)
})

test('only this site can send letters', async t => {
  const { store } = createStore(t)
  const foreign = await handleFeedbackRequest(
    post(LETTER, { origin: 'https://evil.example' }),
    store,
    settings()
  )
  assert.equal(foreign.status, 403)
  assert.equal(foreign.headers.get('access-control-allow-origin'), null)
  const request = post()
  const bare = new Request(request, { headers: { 'content-type': 'application/json' } })
  assert.equal((await handleFeedbackRequest(bare, store, settings())).status, 403)
  const preflight = await handleFeedbackRequest(
    new Request(`${origin}/api/feedback`, { method: 'OPTIONS', headers: { origin } }),
    store,
    settings()
  )
  assert.equal(preflight.status, 204)
  assert.equal(preflight.headers.get('access-control-allow-origin'), origin)
  assert.equal((await store.letters(null)).length, 0)
})

test('each path answers its own method', async t => {
  const { store } = createStore(t)
  const wrong = await handleFeedbackRequest(get('/api/feedback', { origin }), store, settings())
  assert.equal(wrong.status, 405)
  assert.equal(wrong.headers.get('allow'), 'POST, OPTIONS')
  const unknown = await handleFeedbackRequest(get('/api/feedback/count'), store, settings())
  assert.equal(unknown.status, 404)
  const text = await handleFeedbackRequest(
    post('hello', { 'content-type': 'text/plain' }),
    store,
    settings()
  )
  assert.equal(text.status, 415)
  const huge = await handleFeedbackRequest(
    post({ ...LETTER, letter: 'x'.repeat(70 * 1024) }),
    store,
    settings()
  )
  assert.equal(huge.status, 413)
})

test('one sender can send a few letters an hour and a day', async t => {
  const { store } = createStore(t)
  const send = (index, at) =>
    handleFeedbackRequest(
      post({ ...LETTER, letter: `${LETTER.letter} Note ${index}.` }),
      store,
      settings({ now: () => at })
    )
  let at = START + DAY
  for (let index = 0; index < SENDER_LIMITS.hour; index++) {
    assert.equal((await send(index, at)).status, 200)
  }
  const limited = await send(99, at)
  assert.equal(limited.status, 429)
  assert.equal(limited.headers.get('retry-after'), '3600')
  assert.deepEqual(await limited.json(), { error: 'RATE_LIMITED' })
  // Someone else is not held up
  const other = await handleFeedbackRequest(
    post(LETTER, { 'cf-connecting-ip': '203.0.113.9' }),
    store,
    settings({ now: () => at })
  )
  assert.equal(other.status, 200)
  let index = SENDER_LIMITS.hour
  while (index < SENDER_LIMITS.day) {
    at += HOUR + 1
    for (let count = 0; count < SENDER_LIMITS.hour && index < SENDER_LIMITS.day; count++, index++) {
      assert.equal((await send(index, at)).status, 200)
    }
  }
  at += HOUR + 1
  assert.equal((await send(100, at)).status, 429)
  assert.equal((await send(101, at + DAY)).status, 200)
})

test('an IPv6 connection is one sender, whichever of its addresses it uses', async t => {
  for (const [ip, sender] of [
    ['198.51.100.7', '198.51.100.7'],
    ['::ffff:198.51.100.7', '198.51.100.7'],
    ['2001:db8:1:2:3:4:5:6', '2001:db8:1:2::/64'],
    ['2001:0DB8:0001:0002::9', '2001:db8:1:2::/64'],
    ['2001:db8::a:b:c:d:e', '2001:db8:0:a::/64'],
    ['2001:db8::1', '2001:db8:0:0::/64']
  ]) {
    assert.equal(senderOf(ip), sender, ip)
  }
  const { store } = createStore(t)
  const send = async (index, ip) => {
    const body = { ...LETTER, letter: `${LETTER.letter} Note ${index}.` }
    return handleFeedbackRequest(post(body, { 'cf-connecting-ip': ip }), store, settings())
  }
  for (let index = 0; index < SENDER_LIMITS.hour; index++) {
    assert.equal((await send(index, `2001:db8:1:2::${index + 1}`)).status, 200)
  }
  assert.equal((await send(98, '2001:db8:1:2:ffff::1')).status, 429)
  assert.equal((await send(99, '2001:db8:1:3::1')).status, 200)
  const senders = new Set((await store.letters(null)).map(letter => letter.sender))
  assert.equal(senders.size, 2)
})

test('the config tells the form whether to show Turnstile, and nothing about the letters', async t => {
  const { store } = createStore(t)
  const off = await handleFeedbackRequest(get('/api/feedback/config'), store, settings())
  assert.equal(off.status, 200)
  assert.deepEqual(await off.json(), { turnstile: null })
  assert.equal(off.headers.get('cache-control'), 'no-store')
  const on = await handleFeedbackRequest(
    get('/api/feedback/config', { origin }),
    store,
    settings({ turnstile: { siteKey: '0x4AAA-site', secret: 'secret' } })
  )
  assert.deepEqual(await on.json(), { turnstile: '0x4AAA-site' })
  assert.equal(on.headers.get('access-control-allow-origin'), origin)
  const foreign = await handleFeedbackRequest(
    get('/api/feedback/config', { origin: 'https://evil.example' }),
    store,
    settings()
  )
  assert.equal(foreign.status, 403)
})

test('with Turnstile on, a letter needs a token that Cloudflare accepts', async t => {
  const { store } = createStore(t)
  const checks = []
  const turnstile = { siteKey: 'site', secret: 'secret' }
  const verifyTurnstile = async (secret, token, ip) => {
    checks.push([secret, token, ip])
    if (token === 'down') throw new Error('unreachable')
    return token === 'good'
  }
  const send = body =>
    handleFeedbackRequest(post(body), store, settings({ turnstile, verifyTurnstile }))
  assert.equal((await send(LETTER)).status, 403)
  const rejected = await send({ ...LETTER, turnstileToken: 'bad' })
  assert.equal(rejected.status, 403)
  assert.deepEqual(await rejected.json(), { error: 'TURNSTILE_FAILED' })
  const down = await send({ ...LETTER, turnstileToken: 'down' })
  assert.equal(down.status, 503)
  assert.equal((await send({ ...LETTER, turnstileToken: 'good' })).status, 200)
  assert.deepEqual(checks.at(-1), ['secret', 'good', '198.51.100.7'])
  assert.equal((await store.letters(null)).length, 1)
})

test('the export needs the token, and gives the team a spreadsheet-safe CSV', async t => {
  const { store } = createStore(t)
  await handleFeedbackRequest(post(), store, settings())
  await handleFeedbackRequest(
    post(
      { ...LETTER, letter: '=HYPERLINK("http://evil.example") and a "quoted" word, sent twice' },
      { 'cf-connecting-ip': '203.0.113.9' }
    ),
    store,
    settings({ now: () => START + 15 * DAY })
  )

  const off = await handleFeedbackRequest(
    get('/api/feedback/export'),
    store,
    settings({ exportToken: null })
  )
  assert.equal(off.status, 404)
  const missing = await handleFeedbackRequest(get('/api/feedback/export'), store, settings())
  assert.equal(missing.status, 401)
  assert.equal(missing.headers.get('www-authenticate'), 'Bearer')
  const wrong = await handleFeedbackRequest(
    get('/api/feedback/export', { authorization: `Bearer ${EXPORT_TOKEN.slice(1)}x` }),
    store,
    settings()
  )
  assert.equal(wrong.status, 401)

  const auth = { authorization: `Bearer ${EXPORT_TOKEN}` }
  const csv = await handleFeedbackRequest(get('/api/feedback/export', auth), store, settings())
  assert.equal(csv.status, 200)
  assert.equal(csv.headers.get('content-type'), 'text/csv; charset=utf-8')
  assert.match(csv.headers.get('content-disposition'), /filename="noir-letters\.csv"/)
  // The byte order mark is there for Excel (Response.text() would drop it)
  const raw = new Uint8Array(await csv.arrayBuffer())
  assert.deepEqual([...raw.slice(0, 3)], [0xef, 0xbb, 0xbf])
  const text = new TextDecoder('utf-8', { ignoreBOM: true }).decode(raw)
  assert.ok(text.startsWith('\ufeff"round","number","sent_at",'))
  const lines = text.slice(1).split('\r\n')
  assert.equal(lines.length, 4)
  assert.ok(lines[1].startsWith('"1","1","2026-12-10T00:00:00.000Z","zcash","lost",'))
  assert.ok(
    lines[2].includes(`"'=HYPERLINK(""http://evil.example"") and a ""quoted"" word, sent twice"`)
  )
  assert.equal(lines[3], '')

  const second = await handleFeedbackRequest(
    get('/api/feedback/export?round=2&format=json', auth),
    store,
    settings()
  )
  const { letters } = await second.json()
  assert.deepEqual(
    letters.map(letter => [letter.round, letter.number, letter.sentAt]),
    [[2, 1, '2026-12-24T00:00:00.000Z']]
  )
  for (const query of ['round=3', 'round=one', 'format=xlsx']) {
    const bad = await handleFeedbackRequest(
      get(`/api/feedback/export?${query}`, auth),
      store,
      settings()
    )
    assert.equal(bad.status, 400, query)
  }
})

test('a storage failure asks the writer to try again', async () => {
  const broken = {
    submit() {
      throw new Error('storage is down')
    },
    letters() {
      return []
    }
  }
  const response = await handleFeedbackRequest(post(), broken, settings())
  assert.equal(response.status, 503)
  assert.equal(response.headers.get('retry-after'), '5')
  assert.deepEqual(await response.json(), { error: 'FEEDBACK_UNAVAILABLE' })
})

test('senders keep the same hash across restarts, from a salt made once', async t => {
  const { store, reopen, database } = createStore(t)
  await handleFeedbackRequest(post(), store, settings())
  await handleFeedbackRequest(
    post({ ...LETTER, letter: `${LETTER.letter} Again.` }),
    reopen(),
    settings()
  )
  const senders = (await store.letters(null)).map(letter => letter.sender)
  assert.equal(senders[0], senders[1])
  assert.equal(database.prepare('SELECT COUNT(*) AS salts FROM feedback_settings').get().salts, 1)
})

test('CSV cells that look like formulas are shown as text', () => {
  const csv = lettersCsv([
    {
      round: 1,
      number: 1,
      createdAt: START,
      persona: null,
      prompts: ['slow', 'broke'],
      letter: '-1 star',
      link: null,
      address: '@me',
      contact: '+123',
      sender: 'abc'
    }
  ])
  assert.equal(
    csv.split('\r\n')[1],
    `"1","1","2026-12-09T00:00:00.000Z","","slow broke","'-1 star","","'@me","'+123","abc"`
  )
})

test('shielded addresses pass and everything else is turned away with the reason', () => {
  assert.equal(SAPLING.length, 78)
  assert.deepEqual(checkShieldedAddress(SAPLING), { ok: true, address: SAPLING })
  assert.deepEqual(checkShieldedAddress(UNIFIED), { ok: true, address: UNIFIED })
  assert.deepEqual(checkShieldedAddress(UNIFIED.toUpperCase()), { ok: true, address: UNIFIED })
  assert.deepEqual(checkShieldedAddress(` ${UNIFIED.slice(0, 50)}\n${UNIFIED.slice(50)} `), {
    ok: true,
    address: UNIFIED
  })
  const invalid = { ok: false, problem: 'invalid' }
  assert.deepEqual(
    checkShieldedAddress(`${UNIFIED.slice(0, 10)}${UNIFIED.slice(10).toUpperCase()}`),
    invalid
  )
  assert.deepEqual(checkShieldedAddress(`${SAPLING.slice(0, 20)}x${SAPLING.slice(21)}`), invalid)
  assert.deepEqual(checkShieldedAddress(encode('zs', bytes(42, 1), 'bech32')), invalid)
  assert.deepEqual(checkShieldedAddress(encode('u', bytes(61, 7), 'bech32')), invalid)
  assert.deepEqual(checkShieldedAddress(encode('u', bytes(40, 7), 'bech32m')), invalid)
  assert.deepEqual(
    checkShieldedAddress(
      'zcBqWB8VDjVER7uLKb4oHp2v54v2a1jKd9o4FY7mdgQ3gDfG8MiZLvdQga8RbBtL8sBVQrhCsmjQi9nSG6e3aNzQhbgfVY'
    ),
    invalid
  )
  assert.deepEqual(checkShieldedAddress(''), { ok: false, problem: 'empty' })
  for (const transparent of [
    't1Rv4exT7bqhZqi2j7xz8bUHDMxwosrjADU',
    't3Vz22vK5z2LcKEdg16Yv4FFneEL1zg9ojd',
    encode('tex', bytes(20, 3), 'bech32m')
  ]) {
    assert.deepEqual(checkShieldedAddress(transparent), { ok: false, problem: 'transparent' })
  }
  assert.deepEqual(checkShieldedAddress(encode('tu', bytes(48, 5), 'bech32m')), {
    ok: false,
    problem: 'quantumSafe'
  })
  for (const testnet of [
    encode('utest', bytes(61, 7), 'bech32m'),
    encode('ztestsapling', bytes(43, 1), 'bech32'),
    encode('tutest', bytes(48, 5), 'bech32m'),
    't2HifwjUj9uyxr9bknR8LFuQbc98c3iacNq'
  ]) {
    assert.deepEqual(checkShieldedAddress(testnet), { ok: false, problem: 'testnet' })
  }
})

test('the Bech32 and Bech32m checks agree with the BIP 173 and BIP 350 test vectors', () => {
  for (const text of [
    'A12UEL5L',
    'a12uel5l',
    'abcdef1qpzry9x8gf2tvdw0s3jn54khce6mua7lmqqqxw',
    'split1checkupstagehandshakeupstreamerranterredcaperred2y9e3w'
  ]) {
    assert.notEqual(decodeBech32(text, 'bech32', 90), null, text)
    assert.equal(decodeBech32(text, 'bech32m', 90), null, text)
  }
  for (const text of [
    'A1LQFN3A',
    'a1lqfn3a',
    'abcdef1l7aum6echk45nj3s0wdvt2fg8x9yrzpqzd3ryx',
    'split1checkupstagehandshakeupstreamerranterredcaperredlc445v'
  ]) {
    assert.notEqual(decodeBech32(text, 'bech32m', 90), null, text)
    assert.equal(decodeBech32(text, 'bech32', 90), null, text)
  }
  assert.deepEqual(decodeBech32('a12uel5l', 'bech32', 90), { prefix: 'a', words: [] })
  assert.equal(encode('a', [], 'bech32'), 'a12uel5l')
  assert.equal(encode('a', [], 'bech32m'), 'a1lqfn3a')
})

test('each new letter gets a Slack note without its address or contact; a resend gets none', async t => {
  const { store } = createStore(t)
  const first = await store.submit(LETTER, 1, '198.51.100.7', START + DAY)
  assert.deepEqual(first, {
    ok: true,
    notice: {
      kind: 'letter',
      round: 1,
      number: 1,
      persona: 'zcash',
      letter: LETTER.letter,
      link: LETTER.link,
      contact: true
    }
  })
  assert.deepEqual(await store.submit(LETTER, 1, '198.51.100.7', START + DAY), {
    ok: true,
    notice: null
  })
})

test('past the hourly limit Slack gets one note saying so, then nothing until the next hour', async t => {
  const { store } = createStore(t)
  const at = START + DAY
  const send = (index, now) =>
    store.submit(
      { ...LETTER, letter: `${LETTER.letter} Note ${index}.` },
      1,
      `203.0.113.${index}`,
      now
    )
  for (let index = 0; index < NOTICES_PER_HOUR; index++) {
    assert.equal((await send(index, at)).notice.kind, 'letter')
  }
  assert.deepEqual((await send(100, at)).notice, { kind: 'overflow' })
  assert.equal((await send(101, at)).notice, null)
  assert.equal((await send(102, at + HOUR)).notice.kind, 'letter')
  // Every letter is still kept
  assert.equal((await store.letters(1)).length, NOTICES_PER_HOUR + 3)
})

test('Slack notes carry the whole letter and its link, and escape markup, so a letter cannot mention anyone', () => {
  const notice = {
    kind: 'letter',
    round: 1,
    number: 12,
    persona: 'zcash',
    letter: 'I got lost when <!channel> & <https://evil.example|here>\nSecond line.',
    link: 'https://docs.google.com/document/d/1?a=1&b=2',
    contact: true
  }
  assert.deepEqual(slackMessage(notice), {
    text: '*New letter* · Round 1 · No. 12 · Zcash user · with a contact\n> I got lost when &lt;!channel&gt; &amp; &lt;https://evil.example|here&gt;\n> Second line.\nEnclosed: https://docs.google.com/document/d/1?a=1&amp;b=2',
    // No previews of strangers' pages and pictures in the channel
    unfurl_links: false,
    unfurl_media: false
  })
  const plain = { ...notice, persona: null, link: null, contact: false }
  const longest = 'x'.repeat(LETTER_LIMITS.letterMax)
  assert.equal(
    slackMessage({ ...plain, letter: longest }).text,
    `*New letter* · Round 1 · No. 12\n> ${longest}`
  )
  // Even one that is all markup stays below the 40,000 characters at which Slack cuts a message
  const markup = '&\n'.repeat(LETTER_LIMITS.letterMax / 2)
  assert.ok(slackMessage({ ...plain, letter: markup }).text.length < 40_000)
  assert.ok(slackMessage({ ...plain, letter: markup.replaceAll('\n', '&') }).text.length < 40_000)
  assert.match(slackMessage({ kind: 'overflow' }).text, /export/)
  assert.ok(isSlackWebhook('https://hooks.slack.com/services/T0/B0/x'))
  assert.equal(isSlackWebhook('https://evil.example/hooks.slack.com/'), false)
  assert.equal(isSlackWebhook(undefined), false)
})

test('a Slack post is JSON, and a refusal is a failure', async () => {
  const calls = []
  await postToSlack(
    'https://hooks.slack.com/services/T0/B0/x',
    { kind: 'overflow' },
    async (url, init) => {
      calls.push([url, init.method, init.headers['content-type'], JSON.parse(init.body)])
      return new Response('ok', { status: 200 })
    }
  )
  assert.deepEqual(calls[0].slice(0, 3), [
    'https://hooks.slack.com/services/T0/B0/x',
    'POST',
    'application/json'
  ])
  assert.equal(calls[0][3].text, slackMessage({ kind: 'overflow' }).text)
  await assert.rejects(
    postToSlack(
      'https://hooks.slack.com/services/T0/B0/x',
      { kind: 'overflow' },
      async () => new Response('no', { status: 404 })
    ),
    /404/
  )
})

test('the site’s own branch previews may send letters too, when the Worker allows them', async t => {
  const { store } = createStore(t)
  const preview = 'https://fix-feedback-rewards-dates.noir-wallet.pages.dev'
  const previews = settings({ previewSuffix: '.noir-wallet.pages.dev' })
  const sent = await handleFeedbackRequest(post(LETTER, { origin: preview }), store, previews)
  assert.equal(sent.status, 200)
  assert.equal(sent.headers.get('access-control-allow-origin'), preview)
  const preflight = await handleFeedbackRequest(
    new Request(`${origin}/api/feedback`, { method: 'OPTIONS', headers: { origin: preview } }),
    store,
    previews
  )
  assert.equal(preflight.status, 204)
  assert.equal(preflight.headers.get('access-control-allow-origin'), preview)
  for (const other of [
    'https://noir-wallet.pages.dev.evil.example',
    'https://evilnoir-wallet.pages.dev',
    'https://noir-wallet.pages.dev',
    'http://fix.noir-wallet.pages.dev',
    'https://fix.noir-wallet.pages.dev:8443'
  ]) {
    const refused = await handleFeedbackRequest(
      post({ ...LETTER, letter: `${LETTER.letter} ${other}` }, { origin: other }),
      store,
      previews
    )
    assert.equal(refused.status, 403, other)
  }
  // Without the setting, a preview is refused like any other site
  const off = await handleFeedbackRequest(
    post({ ...LETTER, letter: `${LETTER.letter} Off.` }, { origin: preview }),
    store,
    settings()
  )
  assert.equal(off.status, 403)
  assert.equal((await store.letters(null)).length, 1)
})

test('letters from a preview are tests: taken any time, kept as round 0, and labeled in Slack', async t => {
  const { store } = createStore(t)
  const preview = 'https://fix-feedback-rewards-dates.noir-wallet.pages.dev'
  const previews = now => settings({ previewSuffix: '.noir-wallet.pages.dev', now: () => now })
  // Before Round 1 opens, and while it is open, a preview letter is a test
  const early = await handleFeedbackRequest(
    post(LETTER, { origin: preview }),
    store,
    previews(START - DAY)
  )
  assert.equal(early.status, 200)
  assert.deepEqual(await early.json(), { ok: true, round: 0 })
  const during = await handleFeedbackRequest(
    post(
      { ...LETTER, letter: `${LETTER.letter} During the round.` },
      { origin: preview, 'cf-connecting-ip': '203.0.113.9' }
    ),
    store,
    previews(START + DAY)
  )
  assert.deepEqual(await during.json(), { ok: true, round: 0 })
  // The site's own letters still follow the rounds
  const site = await handleFeedbackRequest(
    post(
      { ...LETTER, letter: `${LETTER.letter} From the site.` },
      { 'cf-connecting-ip': '192.0.2.4' }
    ),
    store,
    previews(START + DAY)
  )
  assert.deepEqual(await site.json(), { ok: true, round: 1 })
  assert.equal(
    (
      await handleFeedbackRequest(
        post({ ...LETTER, letter: `${LETTER.letter} Too early.` }),
        store,
        previews(START - DAY)
      )
    ).status,
    409
  )
  assert.deepEqual(
    (await store.letters(0)).map(letter => [letter.round, letter.number]),
    [
      [0, 1],
      [0, 2]
    ]
  )
  assert.deepEqual(
    (await store.letters(1)).map(letter => letter.number),
    [1]
  )
  // The export gives the tests on their own with round=0
  const auth = { authorization: `Bearer ${EXPORT_TOKEN}` }
  const tests = await handleFeedbackRequest(
    get('/api/feedback/export?round=0&format=json', auth),
    store,
    previews(START + DAY)
  )
  assert.deepEqual(
    (await tests.json()).letters.map(letter => letter.round),
    [0, 0]
  )
  // Slack calls them test letters
  assert.match(
    slackMessage({
      kind: 'letter',
      round: 0,
      number: 2,
      persona: null,
      letter: 'test',
      link: null,
      contact: false
    }).text,
    /^\*Test letter\* · from a branch preview, not counted · No\. 2\n> test$/
  )
})
