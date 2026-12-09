export type ShieldSwapZecSourceKind = 'intents' | 'native-shielded' | 'native-transparent'

export function parseShieldSwapZecSourceParam(
  value: string | null | undefined
): ShieldSwapZecSourceKind | null {
  if (value === 'intents') return 'intents'
  if (value === 'native' || value === 'native-shielded') return 'native-shielded'
  if (value === 'native-transparent') return 'native-transparent'
  return null
}

export function shieldSwapZecSourceParam(kind: ShieldSwapZecSourceKind): string {
  return kind === 'native-shielded' ? 'native' : kind
}
