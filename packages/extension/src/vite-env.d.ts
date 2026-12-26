/// <reference types="vite/client" />

declare const __APP_VERSION__: string
declare const __BUILD_TIME__: string
declare const __BUILD_CHANNEL__: import('../scripts/lib/extension-build-config').BuildChannel
declare const __PR_APP_ORIGIN__: string | null
declare const __PR_WORKBENCH_ORIGIN__: string | null
declare const __BUILD_DEFAULT_NETWORK__: 'mainnet' | 'testnet'
declare const __DEBUG_LOGS__: boolean
declare const __TRANSPORT_PROVIDERS__:
  | readonly import('../scripts/lib/transport-providers').TransportProvider[]
  | undefined
declare const __EXTENSION_UPDATES_ENABLED__: boolean
declare const __MULTICHAIN_CONFORMANCE_RPC_ENABLED__: boolean
declare const __EVM_HISTORY_API_ORIGIN__: string
declare const __RHEA_SWAP_ACCESS_TOKEN__: string
declare const __SERVICE_CONFIG__: import('./config/service-environments').ServiceConfig
// BSC nodes for task trades, first preferred.
declare const __BSC_TASK_RPC_URLS__: readonly string[]
declare const __RHEA_SEND_ACCESS_TOKEN__: string
declare const __ENABLED_CHAIN_FEATURE_FLAGS__: readonly `chain.${string}`[]

interface ImportMetaEnv {
  /** Optional build-time cap on the WASM Rayon thread pool (perf/low-power builds). */
  readonly VITE_WASM_THREADS?: string
  readonly NOIR_APP_VERSION: string
  readonly NOIR_PROVIDER_ICON_DATA_URL: string
  readonly NOIR_WALLET_RDNS: string
  readonly NOIR_ENABLED_CHAIN_FEATURE_FLAGS: readonly `chain.${string}`[]
}

declare module '*.svg' {
  const content: string
  export default content
}

declare module '*.svg?react' {
  import { FC, SVGProps } from 'react'
  const content: FC<SVGProps<SVGElement>>
  export default content
}

declare module '*.webp' {
  const content: string
  export default content
}
