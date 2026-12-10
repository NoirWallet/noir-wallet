import { createRheaSwapClient } from '@/services/swap/providers/rhea/popup'

export const rheaSwapClient = createRheaSwapClient(message => chrome.runtime.sendMessage(message))
