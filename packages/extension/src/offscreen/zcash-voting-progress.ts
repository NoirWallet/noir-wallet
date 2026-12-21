import { parseVotingProgress } from '@/lib/voting'

export function forwardZcashVotingProgress(message: unknown): boolean {
  const progress = parseVotingProgress(message)
  if (!progress) return false

  chrome.runtime.sendMessage(progress).catch(() => {})
  return true
}
