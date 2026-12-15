// A task's addresses prove to the privacy relay that one holder controls all of them. The text
// must match the relay's byte for byte; the page supplies only the relay's challenge, so the
// wallet never signs words a page chose.
const RELAY_CHALLENGE = /^c1\.[A-Za-z0-9_-]{16,64}\.\d{9,12}\.[A-Za-z0-9_-]{20,64}$/

export function parseRelayChallenge(value: unknown): string {
  if (typeof value !== 'string' || value.length > 200 || !RELAY_CHALLENGE.test(value)) {
    throw new Error('Relay challenge is malformed')
  }
  return value
}

export function relayLaneProofMessage(challenge: string, lanes: readonly string[]): string {
  return `Noir relay session\nChallenge: ${challenge}\nLanes: ${lanes.join(',')}`
}
