import { register } from 'node:module'

register('./typescript-test-loader.mjs', import.meta.url)
await import('../packages/extension/tests/core/services/install-build-defines.ts')
