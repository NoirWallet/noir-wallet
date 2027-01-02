import { NoirApiClient } from '@/services/api/noir-api-client'

export class GasStationClient extends NoirApiClient {
  protected override isPublicRequest(method: string, path: string): boolean {
    return method === 'GET' && path === '/v1/gas-station/chains'
  }

  protected override validatePath(path: string): void {
    super.validatePath(path)
    if (!/^\/v1\/(gas-station|account\/bindings)(\/[^?#]*)?$/.test(path)) {
      throw new TypeError('Invalid Gas Station API path')
    }
  }
}
