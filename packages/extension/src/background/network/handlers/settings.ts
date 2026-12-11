import type { RuntimeRouteSpec } from '@/background/runtime/bind'

export const settingsRoutes: readonly RuntimeRouteSpec[] = [
  {
    type: 'network/settings',
    auth: 'none',
    action: 'mode',
    chain: '',
    handler: 'network/settings|mode|',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'network/settings',
    auth: 'none',
    action: 'switch-mode',
    chain: '',
    handler: 'network/settings|switch-mode|',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'network/settings',
    auth: 'none',
    action: 'endpoints',
    chain: '',
    handler: 'network/settings|endpoints|',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'network/settings',
    auth: 'none',
    action: 'apply',
    chain: '',
    handler: 'network/settings|apply|',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'network/settings',
    auth: 'none',
    action: 'save-custom',
    chain: '',
    handler: 'network/settings|save-custom|',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'network/settings',
    auth: 'none',
    action: 'remove-custom',
    chain: '',
    handler: 'network/settings|remove-custom|',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'network/settings',
    auth: 'none',
    action: 'select-chain',
    chain: '',
    handler: 'network/settings|select-chain|',
    parsed: true,
    keepPayloadAction: false
  }
]
