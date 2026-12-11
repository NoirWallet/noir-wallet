/** Activity messages parsed by the trusted extension schema before the handler runs. */
export const ACTIVITY_MESSAGE_TYPES = [
  'activity/read||',
  'activity/read/bitcoin||',
  'activity/monitor|start|',
  'activity/monitor|stop|',
  'activity/monitor|zcash-start|',
  'activity/monitor|recheck|',
  'activity/monitor|recheck-fast|',
  'activity/record|history|',
  'activity/record|add|',
  'activity/record|update|',
  'activity/record|mark-notified|',
  'activity/clear||evm'
] as const

export type ActivityMessageType = (typeof ACTIVITY_MESSAGE_TYPES)[number]
