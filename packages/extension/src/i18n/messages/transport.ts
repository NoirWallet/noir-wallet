import type { MessageCatalog } from '../translator'

export const transportMessages = {
  network: ['the private network', '비공개 네트워크', '隱私網路'],
  broadcastLabel: ['Broadcast over {provider}', '{provider} 경유 전송', '透過 {provider} 廣播'],
  provider: ['Network provider', '네트워크 제공자', '網路服務提供者'],
  chooseProvider: ['Choose a provider', '제공자 선택', '選擇服務提供者'],
  useProvider: ['Use {provider}', '{provider} 사용', '使用 {provider}'],
  unavailable: [
    'Selected provider unavailable.',
    '선택한 제공자를 사용할 수 없습니다.',
    '所選的服務提供者無法使用。'
  ],
  estimate: ['Estimates and quotes', '수수료 추정 및 견적', '費用估算與報價'],
  broadcast: ['Broadcast and status', '거래 전송 및 상태 조회', '交易廣播與狀態查詢'],
  history: ['Activity history', '활동 내역', '活動紀錄'],
  help: [
    'About broadcasting over {provider}',
    '{provider} 경유 전송 안내',
    '關於透過 {provider} 廣播'
  ],
  privacy: [
    'Routing through {provider} hides your IP address from services that receive your requests. Requests may take longer.',
    '{provider} 경유 시 요청을 받는 서비스에 내 IP 주소가 노출되지 않습니다. 요청 처리에 시간이 더 걸릴 수 있습니다.',
    '透過 {provider} 傳送請求時，接收請求的服務看不到你的 IP 位址。處理時間可能會較長。'
  ],
  routing: [
    'Turning this on enables all three groups. Requests in groups you turn off go directly to the service, revealing your IP address.',
    '이 기능을 켜면 세 그룹이 모두 활성화됩니다. 끈 그룹의 요청은 서비스로 직접 전송되어 내 IP 주소가 노출됩니다.',
    '開啟此功能時會啟用全部三個群組。關閉某個群組後，該群組的請求會直接傳送至服務，對方就能看到你的 IP 位址。'
  ],
  failurePolicy: [
    'If the connection fails, routed requests are not sent directly. Wallet sync, balances and prices use direct connections.',
    '연결에 실패해도 해당 요청을 직접 전송하지 않습니다. 지갑 동기화, 잔액 및 가격 조회는 직접 연결을 사용합니다.',
    '連線失敗時，請求不會改為直接傳送。錢包同步、餘額與價格查詢則使用直接連線。'
  ],
  loadFailed: [
    'Could not load private network settings.',
    '비공개 네트워크 설정을 불러오지 못했습니다.',
    '無法載入隱私網路設定。'
  ],
  saveFailed: [
    'Could not save private network settings. Try again.',
    '비공개 네트워크 설정을 저장하지 못했습니다. 다시 시도해 주세요.',
    '無法儲存隱私網路設定。請重試。'
  ],
  aboutTitle: ['What is {provider}?', '{provider} 네트워크란?', '{provider} 是什麼？'],
  about: [
    '{provider} is a decentralized privacy network operated by independent nodes around the world.',
    '{provider} 네트워크는 전 세계의 독립적인 노드들이 운영하는 탈중앙화 프라이버시 네트워크입니다.',
    '{provider} 是由世界各地的獨立節點共同運作的去中心化隱私網路。'
  ],
  aboutRouting: [
    'It encrypts and routes your requests through multiple nodes, making it harder to link your network activity to you. RPC providers see the IP address of a {provider} exit node instead of yours.',
    '요청을 암호화해 여러 노드를 거쳐 전달하므로 네트워크 활동을 나와 연결 짓기 어려워집니다. RPC 제공자에게는 내 IP 주소 대신 {provider} 출구 노드의 IP 주소가 보입니다.',
    '它會加密你的請求，並經由多個節點轉送，讓你的網路活動更難與你產生關聯。RPC 服務提供者看到的是 {provider} 出口節點的 IP 位址，而不是你的。'
  ],
  introTitle: ['Want more privacy?', '개인정보를 더 보호할까요?', '想加強隱私保護嗎？'],
  introDescription: [
    'Route selected requests through {provider} to hide your IP address from RPC providers and reduce the risk of network tracking.',
    '선택한 요청이 {provider} 네트워크를 거치면 RPC 제공자에게 내 IP 주소가 노출되지 않고, 네트워크 추적 위험도 줄어듭니다.',
    '透過 {provider} 傳送所選請求，讓 RPC 服務提供者看不到你的 IP 位址，並降低網路追蹤的風險。'
  ],
  introNote: [
    'Requests routed through {provider} may take longer.',
    '{provider} 네트워크를 거치는 요청은 시간이 더 걸릴 수 있습니다.',
    '透過 {provider} 傳送的請求可能需要較長時間。'
  ],
  later: ['Later', '나중에', '稍後'],
  setNow: ['Set now', '지금 설정', '立即設定'],
  connecting: ['{provider} Connecting', '{provider} 연결 중', '{provider} 連線中'],
  failed: [
    'Could not connect through {provider}. Try again or turn off “Broadcast over {provider}” in Settings.',
    '{provider} 연결에 실패했습니다. 다시 시도하거나 설정에서 ‘{provider} 경유 전송’을 꺼 주세요.',
    '{provider} 連線失敗。請重試，或在設定中關閉「透過 {provider} 廣播」。'
  ],
  nodeUnreachable: [
    '{network} node unreachable via {provider}.',
    '{provider} 경유로 {network} 노드에 연결할 수 없습니다.',
    '無法透過 {provider} 連線至 {network} 節點。'
  ],
  switchNode: ['Switch node', '노드 전환', '切換節點'],
  serviceUnreachable: [
    '{provider} is connected, but could not reach this service. Try again or turn off “Broadcast over {provider}” in Settings.',
    '{provider}에는 연결되었지만 이 서비스에 연결할 수 없습니다. 다시 시도하거나 설정에서 ‘{provider} 경유 전송’을 꺼 주세요.',
    '{provider} 已連線，但無法連線至此服務。請重試，或在設定中關閉「透過 {provider} 廣播」。'
  ],
  notice: ['Notice for {provider}', '{provider} 알림', '{provider} 通知'],
  dismiss: ['Dismiss notice for {provider}', '{provider} 알림 닫기', '關閉 {provider} 通知']
} as const satisfies MessageCatalog
