export const ACTIVITIES_API_ORIGINS = {
  test: 'https://apinoir.refburrow.top',
  production: 'https://api.zknoir.com'
} as const

export type ActivitiesApiEnv = keyof typeof ACTIVITIES_API_ORIGINS

export const CHRISTMAS_API_ENV: ActivitiesApiEnv = 'production'
export const SHIELD_WIN_API_ENV: ActivitiesApiEnv = 'production'

export function shieldScratchApiBase(): string {
  return `${ACTIVITIES_API_ORIGINS[CHRISTMAS_API_ENV]}/v1/shield-scratch`
}

export function shieldWinApiBase(): string {
  return `${ACTIVITIES_API_ORIGINS[SHIELD_WIN_API_ENV]}/v1/shield-win`
}
