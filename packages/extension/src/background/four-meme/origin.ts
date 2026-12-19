export const FOUR_MEME_PRODUCT_ID = 1
export const FOUR_MEME_CHAIN_ID = 'eip155:56'
export const FOUR_MEME_BSC_ZEC = '0x1ba42e5193dfa8b03d15dd1b86a3113bbbef8eeb'
export const FOUR_MEME_BSC_ZEC_DECIMALS = 18

const FOUR_MEME_ORIGINS = Object.freeze([
  'https://four.meme',
  'https://www.four.meme',
  'http://localhost:5003',
  'http://127.0.0.1:5003'
])

/** Product ID 1 is bound to registered four.meme origins. dApps cannot choose a Product ID. */
export function isFourMemeOrigin(origin: string): boolean {
  return FOUR_MEME_ORIGINS.includes(origin)
}
