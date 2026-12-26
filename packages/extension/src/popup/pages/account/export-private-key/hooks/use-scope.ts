import { useSearchParams } from 'react-router-dom'
import { readExportPrivateKeyRoute } from '../route'

export function useScope() {
  const [searchParams] = useSearchParams()
  return readExportPrivateKeyRoute(searchParams)
}
