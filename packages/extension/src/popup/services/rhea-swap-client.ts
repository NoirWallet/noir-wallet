import { createRheaSwapClient } from '@/services/swap/rhea-swap/client'

export const rheaSwapClient = createRheaSwapClient(message => chrome.runtime.sendMessage(message))
