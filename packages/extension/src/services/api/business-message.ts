const businessNotices = [
  /^insufficient (?:available |gas station )?(?:balance|funds|liquidity)\.?$/i,
  /^(?:recipient|address|account) (?:is )?not (?:bound|registered|supported)\.?$/i,
  /^(?:withdrawal|deposit|gas|daily) limit exceeded\.?$/i,
  /^(?:payment |withdrawal |deposit )?amount (?:is )?too (?:low|high|small|large)\.?$/i,
  /^no (?:available )?(?:route|liquidity)(?: found)?\.?$/i
]

export function readBusinessMessage(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 120) return
  const text = value.trim()
  return businessNotices.some(pattern => pattern.test(text)) ? text : undefined
}
