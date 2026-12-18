import type { ReactNode } from 'react'

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export function highlightPhraseOrdinals(sentence: string, ordinals: readonly string[]): ReactNode {
  const needles = [...new Set(ordinals.filter(item => item.length > 0))].sort(
    (left, right) => right.length - left.length
  )
  if (needles.length === 0) return sentence
  const pattern = new RegExp(`(${needles.map(escapeRegExp).join('|')})`, 'g')
  return sentence.split(pattern).map((part, index) => {
    if (part.length === 0) return null
    return needles.includes(part) ? (
      <span key={index} className="text-primary">
        {part}
      </span>
    ) : (
      <span key={index}>{part}</span>
    )
  })
}
