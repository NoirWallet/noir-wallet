const NEAR_ACCOUNT_CREATE_URLS = Object.freeze({
  development: 'https://apinoir.refburrow.top/v1/near/accounts/create',
  beta: 'https://apinoir.refburrow.top/v1/near/accounts/create',
  production: 'https://api.zknoir.com/v1/near/accounts/create'
})

export function nearAccountCreateUrl(channel: string = readNearAccountCreationChannel()): string {
  if (channel === 'production') return NEAR_ACCOUNT_CREATE_URLS.production
  if (channel === 'development' || channel === 'beta') return NEAR_ACCOUNT_CREATE_URLS.development
  throw new Error('NEAR account creation channel is invalid')
}

function readNearAccountCreationChannel(): string {
  if (typeof __BUILD_CHANNEL__ === 'string' && __BUILD_CHANNEL__.length > 0) {
    return __BUILD_CHANNEL__
  }
  throw new Error('NEAR account creation channel is unavailable')
}
