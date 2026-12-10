// Vite replaces these identifiers at build time. Node evaluates the source directly.
const globals = globalThis as {
  __CONFIDENTIAL_ONE_CLICK_API_URL__?: string
  __RHEA_SWAP_ACCESS_TOKEN__?: string
}
globals.__CONFIDENTIAL_ONE_CLICK_API_URL__ = ''
globals.__RHEA_SWAP_ACCESS_TOKEN__ = ''
