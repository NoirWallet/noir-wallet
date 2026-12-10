import { NEAR_MAINNET_NATIVE_ASSET_ID } from '@/core/chains/near/near-portfolio-assets'

/** ZEC Intents asset ID from the multichain token list. */
export const ZEC_ZCASH_ASSET = 'nep141:zec.omft.near'

/** Native NEAR (wrapped) intents asset — the canonical default swap-to token. */
export const WNEAR_NEAR_ASSET = 'nep141:wrap.near'

/** Wallet asset quoted through WNEAR_NEAR_ASSET when the catalog token has no contract. */
export const NEAR_NATIVE_WALLET_ASSET_ID = NEAR_MAINNET_NATIVE_ASSET_ID
