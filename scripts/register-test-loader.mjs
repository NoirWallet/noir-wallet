import { register } from 'node:module'

register('./typescript-test-loader.mjs', import.meta.url)

const { SERVICE_ENVIRONMENTS } =
  await import('../packages/extension/src/config/service-environments.ts')
globalThis.__SERVICE_CONFIG__ = { environment: 'production', ...SERVICE_ENVIRONMENTS.production }
