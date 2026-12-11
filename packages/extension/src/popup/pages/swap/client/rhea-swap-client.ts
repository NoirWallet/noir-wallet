import { request } from '@/lib/runtime-request'
import { createRheaSwapClient } from '@/popup/pages/swap/client/rhea'

export const rheaSwapClient = createRheaSwapClient(message => request(message))
