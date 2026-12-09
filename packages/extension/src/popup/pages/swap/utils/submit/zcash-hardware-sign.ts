import { isSidePanelSurface } from '@/lib/extension-display-mode'
import { openHardwareSignAndWait, openHardwareSignTab } from '@/lib/hardware-tab'
import type { HardwareSignRequest } from '@/lib/hardware-tab'
import type { HardwareSignResult } from '@/lib/hardware-sign-result'

export async function handoffZcashHardwareSwapSign(
  request: Omit<HardwareSignRequest, 'createdAt' | 'reportToOrigin'>
): Promise<{ readonly closed: true } | HardwareSignResult> {
  if (!isSidePanelSurface(window.location.search)) {
    await openHardwareSignTab(request)
    window.close()
    return { closed: true }
  }
  return openHardwareSignAndWait(request)
}
