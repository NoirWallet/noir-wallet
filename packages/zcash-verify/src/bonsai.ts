import { initSync, verify_message_with_bonsai } from '../wasm/zcash_verify.js'
import bytes from '../wasm/zcash_verify_bg.wasm?binary'

let loading: Promise<typeof verify_message_with_bonsai> | undefined

export function loadBonsai() {
  loading ??= WebAssembly.compile(bytes)
    .then(module => {
      initSync({ module })
      return verify_message_with_bonsai
    })
    .catch(error => {
      loading = undefined
      throw error
    })
  return loading
}
