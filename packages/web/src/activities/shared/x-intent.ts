export function buildXIntentUrl(input: { readonly text: string; readonly url?: string }): string {
  const params = new URLSearchParams()
  params.set('text', input.text)
  if (input.url) params.set('url', input.url)
  return `https://x.com/intent/tweet?${params.toString()}`
}

export function openXIntent(text: string): void {
  window.open(buildXIntentUrl({ text }), '_blank', 'noopener,noreferrer')
}
