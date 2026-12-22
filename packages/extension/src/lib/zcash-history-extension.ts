export type ZcashHistoryJob = {
  state: 'running' | 'paused' | 'complete' | 'incompatible'
  targetDay: string
  endDay: string
  startHeight: number
  endExclusive: number
  nextHeight: number
}

export type ZcashHistoryStatus = {
  startDay: string
  endDay: string
  minDay: string
  compatible: boolean
  compatibilityReason?: 'needsSync' | 'unverifiedSpendIndex'
  job: ZcashHistoryJob | null
}

export function isHistoryDay(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const time = Date.parse(value)
  return Number.isFinite(time) && new Date(time).toISOString().startsWith(value)
}

export function isHistoryMonth(value: unknown): value is string {
  return typeof value === 'string' && isHistoryDay(`${value}-01`)
}

export function getCommittedHistoryProgress(
  job: ZcashHistoryJob,
  birthdayHeight: number,
  ranges: readonly { startHeight: number; endExclusive: number }[]
): number {
  const remainingEnd = Math.max(job.startHeight, birthdayHeight)
  if (remainingEnd === job.endExclusive && job.nextHeight === job.startHeight)
    return job.startHeight
  const nextHeight = job.startHeight + job.endExclusive - remainingEnd
  if (
    remainingEnd > job.endExclusive ||
    nextHeight < job.nextHeight ||
    !ranges.some(
      range => range.startHeight <= remainingEnd && range.endExclusive >= job.endExclusive
    )
  ) {
    throw new Error('The saved history range is no longer available.')
  }
  return nextHeight
}

export async function fullyScannedHistoryDays(
  first: number,
  end: number,
  ranges: readonly { startHeight: number; endExclusive: number }[],
  boundary: (timestamp: number, edge: 'first' | 'end') => Promise<number>
): Promise<string[]> {
  const days: string[] = []
  if (end <= first || !ranges.length) return days
  const secondsPerDay = 86_400
  async function collect(start: number, stop: number, lower: number, upper: number) {
    if (lower >= upper) return
    if (ranges.some(range => range.startHeight <= lower && range.endExclusive >= upper)) {
      for (let time = start; time < stop; time += secondsPerDay) {
        days.push(new Date(time * 1000).toISOString().slice(0, 10))
      }
      return
    }
    if (
      stop - start <= secondsPerDay ||
      !ranges.some(range => range.startHeight < upper && range.endExclusive > lower)
    )
      return
    const middle = start + Math.floor((stop - start) / (2 * secondsPerDay)) * secondsPerDay
    const [firstAfter, endBefore] = await Promise.all([
      boundary(middle, 'first'),
      boundary(middle, 'end')
    ])
    await collect(start, middle, lower, endBefore)
    await collect(middle, stop, firstAfter, upper)
  }
  const [lower, upper] = await Promise.all([boundary(first, 'first'), boundary(end, 'end')])
  await collect(first, end, lower, upper)
  return days
}

export function isHistoryJob(value: unknown): value is ZcashHistoryJob {
  if (!value || typeof value !== 'object') return false
  const positiveHeight = (height: unknown): height is number =>
    typeof height === 'number' && Number.isSafeInteger(height) && height > 0 && height <= 0xffffffff
  return (
    'state' in value &&
    (value.state === 'running' ||
      value.state === 'complete' ||
      value.state === 'incompatible' ||
      value.state === 'paused') &&
    'targetDay' in value &&
    isHistoryDay(value.targetDay) &&
    'endDay' in value &&
    isHistoryDay(value.endDay) &&
    value.endDay >= value.targetDay &&
    'startHeight' in value &&
    positiveHeight(value.startHeight) &&
    'endExclusive' in value &&
    positiveHeight(value.endExclusive) &&
    value.endExclusive > value.startHeight &&
    'nextHeight' in value &&
    positiveHeight(value.nextHeight) &&
    value.nextHeight >= value.startHeight &&
    value.nextHeight <= value.endExclusive &&
    (value.state !== 'complete' || value.nextHeight === value.endExclusive)
  )
}
