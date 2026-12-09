export function privateFundingMinimumShortfall(input: {
  readonly minimumRaw: string | null
  readonly amountOutRaw: string | null | undefined
  readonly symbol: string
}): string | null {
  if (!input.minimumRaw || !input.amountOutRaw || !/^\d+$/.test(input.minimumRaw)) return null
  if (BigInt(input.amountOutRaw) >= BigInt(input.minimumRaw)) return null
  return `Increase the amount to receive enough ${input.symbol}`
}
