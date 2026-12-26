import { useEffect, useState } from 'react'
import {
  incognitoSetupRequested,
  stripIncognitoSetupQuery
} from '@/services/wallet/incognito-setup'
import { useLocation, useNavigate } from '@/popup/provider/Router'

export function useIncognitoSetupResume(enabled: boolean): boolean {
  const location = useLocation()
  const { replace } = useNavigate()
  const [resume, setResume] = useState(false)

  useEffect(() => {
    if (!enabled || !incognitoSetupRequested(location.search)) return
    setResume(true)
    replace(stripIncognitoSetupQuery(location.pathname, location.search))
  }, [enabled, location.pathname, location.search, replace])

  return resume
}
