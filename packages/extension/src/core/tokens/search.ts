export type TokenSearchFields = Readonly<{
  symbol?: string
  name?: string
  contractAddress?: string | null
  assetId?: string
  searchTerms?: readonly string[]
}>

export function filterTokenPickerRows<Row>(
  rows: readonly Row[],
  network: string,
  search: string,
  adapter: Readonly<{
    chainId: (row: Row) => string
    matchesNetwork?: (row: Row, network: string) => boolean
    searchFields: (row: Row) => TokenSearchFields
  }>
): readonly Row[] {
  const candidates =
    network === 'all'
      ? rows
      : rows.filter(
          row => adapter.matchesNetwork?.(row, network) ?? adapter.chainId(row) === network
        )
  if (!search.trim()) return candidates
  return candidates
    .map(row => ({ row, rank: rankTokenSearchFields(adapter.searchFields(row), search) }))
    .filter(({ rank }) => rank < 99)
    .sort((left, right) => left.rank - right.rank)
    .map(({ row }) => row)
}

export function rankTokenSearchFields(token: TokenSearchFields, search: string): number {
  const query = search.trim().toLowerCase()
  if (!query) return 0
  if (token.contractAddress === search.trim()) return 0
  if (query.startsWith('0x')) {
    if (token.contractAddress?.toLowerCase() === query) return 0
    return token.searchTerms?.some(term => term.toLowerCase() === query) ? 0 : 99
  }
  if (token.symbol?.toLowerCase() === query) return 1
  if (token.name?.toLowerCase() === query) return 2
  const terms = [token.assetId, ...(token.searchTerms ?? [])]
    .filter((term): term is string => Boolean(term))
    .map(term => term.toLowerCase())
  if (terms.includes(query)) return 3
  if (
    token.symbol?.toLowerCase().startsWith(query) ||
    token.name?.toLowerCase().startsWith(query)
  ) {
    return 4
  }
  if (terms.some(term => term.startsWith(query))) return 5
  if (token.symbol?.toLowerCase().includes(query) || token.name?.toLowerCase().includes(query)) {
    return 6
  }
  return terms.some(term => term.includes(query)) ? 7 : 99
}

export function mergeTokenSearchRows<Row extends TokenSearchFields>(
  local: readonly Row[],
  hits: readonly Row[],
  query: string
): readonly Row[] {
  if (!hits.length) return local
  const exact = local.filter(token => rankTokenSearchFields(token, query) <= 2)
  return [...new Set([...exact, ...hits, ...local])]
}
