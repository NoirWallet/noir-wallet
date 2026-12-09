export function isInternalSwapProvider(router: string): boolean {
  return /\brhea(?:\b|_|swap|finance)/i.test(router)
}

export function getRheaSwapProviderPresentation(router: string, routerName?: string) {
  const id = router.trim()
  if (isInternalSwapProvider(id)) return { name: 'Swap provider', iconUrls: [] }
  const slug = id.toLowerCase()
  const iconBase = `https://img.rhea.finance/images/dex/logo-${slug}`
  return {
    name: slug === 'near-confidential' ? 'NEAR Confidential Intents' : routerName || id,
    iconUrls: /^[a-z0-9]+(?:[-_][a-z0-9]+)*$/.test(slug)
      ? [`${iconBase}-simple.svg`, `${iconBase}.svg`]
      : []
  }
}
