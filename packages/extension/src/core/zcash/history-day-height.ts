import { isValidZcashBirthdayHeight } from '../wallet/birthday-height'

const MEDIAN_TIME_WINDOW = 11
const MAX_SECONDS_AHEAD_OF_MEDIAN = 90 * 60
const FETCH_WINDOW = 12

export type HistoryDayBoundary = 'first' | 'end'

export function medianBlockTime(times: number[]): number {
  if (times.length !== MEDIAN_TIME_WINDOW) throw new Error('Incomplete median block time window')
  return times.sort((left, right) => left - right)[Math.floor(MEDIAN_TIME_WINDOW / 2)]
}

export function precedingMedianTimeWindow(height: number): [number, number] {
  return [height - MEDIAN_TIME_WINDOW, height]
}

export async function findHistoryDayHeight({
  utcSeconds,
  firstHeight,
  latestHeight,
  medianUpperBoundHeight,
  readBlockTimes,
  boundary = 'first'
}: {
  utcSeconds: number
  firstHeight: number
  latestHeight: number
  medianUpperBoundHeight: number
  readBlockTimes: (start: number, endExclusive: number) => Promise<number[]>
  boundary?: HistoryDayBoundary
}): Promise<number> {
  if (
    !Number.isSafeInteger(utcSeconds) ||
    utcSeconds < 0 ||
    utcSeconds > 0xffffffff ||
    utcSeconds % 86_400 !== 0 ||
    !isValidZcashBirthdayHeight(firstHeight) ||
    firstHeight <= MEDIAN_TIME_WINDOW ||
    !isValidZcashBirthdayHeight(medianUpperBoundHeight) ||
    !isValidZcashBirthdayHeight(latestHeight + 1) ||
    latestHeight < firstHeight
  ) {
    throw new Error('Invalid Zcash history date lookup')
  }

  const blockTimes = new Map<number, Promise<number>>()
  const readTimes = (start: number, endExclusive: number) => {
    const requested: Promise<number>[] = []
    for (let height = start; height < endExclusive; ) {
      const cached = blockTimes.get(height)
      if (cached) {
        requested.push(cached)
        height++
        continue
      }
      let end = height + 1
      while (end < endExclusive && !blockTimes.has(end)) end++
      const times = readBlockTimes(height, end)
      for (let offset = 0; height + offset < end; offset++) {
        const time = times.then(result => result[offset])
        blockTimes.set(height + offset, time)
        requested.push(time)
      }
      height = end
    }
    return Promise.all(requested)
  }

  const medianBefore = async (height: number) =>
    medianBlockTime(await readTimes(...precedingMedianTimeWindow(height)))
  const findMedianCrossing = async (start: number, timestamp: number) => {
    let lower = start
    let upper = latestHeight + 1
    while (lower < upper) {
      const middle = lower + Math.floor((upper - lower) / 2)
      if ((await medianBefore(middle)) < timestamp) lower = middle + 1
      else upper = middle
    }
    return lower
  }

  if (boundary === 'end') {
    if ((await medianBefore(latestHeight + 1)) < utcSeconds) {
      throw new Error('Zcash chain tip cannot yet certify this history date')
    }
    const crossing = await findMedianCrossing(firstHeight, utcSeconds)
    for (let end = crossing; end > firstHeight; ) {
      const start = Math.max(firstHeight, end - FETCH_WINDOW)
      const times = await readTimes(start, end)
      for (let index = times.length - 1; index >= 0; index--) {
        if (times[index] < utcSeconds) return start + index + 1
      }
      end = start
    }
    return firstHeight
  }

  const findFirstAtOrAfter = async (start: number, endExclusive: number) => {
    for (let height = start; height < endExclusive; height += FETCH_WINDOW) {
      const times = await readTimes(height, Math.min(height + FETCH_WINDOW, endExclusive))
      const match = times.findIndex(time => time >= utcSeconds)
      if (match >= 0) return height + match
    }
    return endExclusive
  }
  if ((await readTimes(firstHeight, firstHeight + 1))[0] >= utcSeconds) return firstHeight
  const boundedStart = Math.min(latestHeight + 1, Math.max(firstHeight + 1, medianUpperBoundHeight))
  const firstUnbounded = await findFirstAtOrAfter(firstHeight + 1, boundedStart)
  if (firstUnbounded < boundedStart) return firstUnbounded
  const crossing = await findMedianCrossing(boundedStart, utcSeconds - MAX_SECONDS_AHEAD_OF_MEDIAN)
  return findFirstAtOrAfter(crossing, latestHeight + 1)
}
