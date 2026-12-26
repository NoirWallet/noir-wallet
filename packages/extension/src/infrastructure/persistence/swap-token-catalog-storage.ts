export const SWAP_TOKEN_CATALOG_CACHE_STORAGE_KEY =
  __SERVICE_CONFIG__.environment === 'staging'
    ? 'swap_token_catalog_cache_staging_v1'
    : 'swap_token_catalog_cache_v1'
