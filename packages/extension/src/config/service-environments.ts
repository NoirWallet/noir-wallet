export interface ServiceConfig {
  readonly environment: ServiceEnvironment
  readonly noirApiUrl: string
  readonly rheaApiUrl: string
  readonly rheaMcaManager: string
  readonly rheaZecWrapper: string
}

export const SERVICE_ENVIRONMENTS = {
  production: {
    noirApiUrl: 'https://api.zknoir.com',
    rheaApiUrl: 'https://api.rhea.finance',
    rheaMcaManager: 'multica.near',
    rheaZecWrapper: 'wzec.tokenwrap.near'
  },
  staging: {
    noirApiUrl: 'https://apinoir.refburrow.top',
    rheaApiUrl: 'https://privateindexer.refburrow.top',
    rheaMcaManager: 'ma.private-mainnet.ref-dev-team.near',
    rheaZecWrapper: 'wzec.wtoken.stg.ref-dev-team.near'
  }
} as const satisfies Record<string, Omit<ServiceConfig, 'environment'>>

export type ServiceEnvironment = keyof typeof SERVICE_ENVIRONMENTS
