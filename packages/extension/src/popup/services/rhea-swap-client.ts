import { createRheaSwapClient } from '@/services/swap/rhea-swap/pop-client'

export const rheaSwapClient = createRheaSwapClient(message => chrome.runtime.sendMessage(message))
