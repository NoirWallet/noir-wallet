import {
  browserStorage,
  readStored,
  removeStored,
  writeStored,
  type KeyValueStorage
} from '../../lib/storage'
import { campaignFromUnknown, type ScratchCampaign } from './api'

const STORAGE_KEY = 'shield-scratch.campaign.v1'

export type CampaignStorage = KeyValueStorage

export function readCachedCampaign(
  storage: CampaignStorage | null = browserStorage()
): ScratchCampaign | null {
  return readStored(STORAGE_KEY, campaignFromUnknown, storage)
}

export function writeCachedCampaign(
  campaign: ScratchCampaign,
  storage: CampaignStorage | null = browserStorage()
): void {
  writeStored(STORAGE_KEY, campaign, storage)
}

export function clearCachedCampaign(storage: CampaignStorage | null = browserStorage()): void {
  removeStored(STORAGE_KEY, storage)
}
