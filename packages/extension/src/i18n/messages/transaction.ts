import type { MessageCatalog } from '../translator'

export const transactionMessages = {
  shieldAddresses: ['Shield addresses', 'Shield 주소', 'Shield 地址'],
  chooseShieldedAddress: [
    'Choose the default shielded receiving address',
    '기본 보호 수신 주소를 선택하세요',
    '選擇預設的隱私收款地址'
  ],
  useShieldedAddress: ['Use this shielded address', '이 보호 주소 사용', '使用此隱私地址'],
  copyShieldedAddress: ['Copy shielded address', '보호 주소 복사', '複製隱私地址'],
  current: ['Current', '현재 사용 중', '使用中'],
  legacyAddresses: ['Legacy Zcash addresses', '기존 Zcash 주소', '舊版 Zcash 地址'],
  hideLegacy: ['Hide Legacy address', '기존 주소 숨기기', '隱藏舊版地址'],
  showLegacy: ['Show Legacy address', '기존 주소 표시', '顯示舊版地址'],
  aboutBroadcast: [
    'About Zcash private broadcast',
    'Zcash 비공개 전송 안내',
    '關於 Zcash 隱私廣播'
  ],
  broadcastRelay: [
    'ZeroIndexer can relay transactions containing Orchard and check their status with extra network privacy. If the endpoint fails, Noir falls back to the regular Zcash node.',
    'ZeroIndexer는 Orchard가 포함된 거래를 중계하고 상태를 확인할 때 네트워크 개인정보를 추가로 보호합니다. 이 서비스에 연결할 수 없으면 Noir는 일반 Zcash 노드를 사용합니다.',
    'ZeroIndexer 可轉送含有 Orchard 的交易並查詢交易狀態，提供額外的網路隱私保護。若該端點失效，Noir 會改用一般 Zcash 節點。'
  ],
  broadcastNode: [
    'Auto selects a node for you. You can also choose a trusted node.',
    '자동 모드에서는 노드가 자동으로 선택됩니다. 신뢰하는 노드를 직접 선택할 수도 있습니다.',
    '自動模式會為您選擇節點，您也可以自行選擇信任的節點。'
  ],
  reviewSpeedUp: [
    'Review a new transaction to the same recipient',
    '같은 수신자에게 보낼 새 거래를 검토하세요',
    '檢閱發送給同一收款人的新交易'
  ],
  newTransaction: [
    'This sends a new transaction.',
    '새 거래가 전송됩니다.',
    '這會發送一筆新交易。'
  ],
  reducedAmount: [
    'Amount reduced from {amount} to cover the fee. This sends a new transaction.',
    '수수료를 충당하기 위해 기존 수량 {amount}에서 전송 수량을 줄였습니다. 새 거래가 전송됩니다.',
    '為支付手續費，發送數量已從原本的 {amount} 調低。這會發送一筆新交易。'
  ],
  selectBitcoin: ['Select Bitcoin Account', 'Bitcoin 계정 선택', '選擇 Bitcoin 帳戶'],
  bitcoinAddressTypes: [
    'Each address type has its own balance and transaction history.',
    '주소 유형마다 잔액과 거래 내역이 별도로 관리됩니다.',
    '每種地址類型各有獨立的餘額和交易紀錄。'
  ],
  keystoneUnsupported: [
    'Not supported by Keystone',
    'Keystone에서 지원하지 않음',
    'Keystone 不支援'
  ],
  unavailableNetwork: [
    'Unavailable on this network',
    '이 네트워크에서 사용할 수 없음',
    '此網路無法使用'
  ],
  sendTo: ['Send to {name}', '{name}에게 전송', '發送給 {name}'],
  unavailableRecipient: [
    'Unavailable: {name}. {reason}',
    '사용 불가: {name}. {reason}',
    '無法使用：{name}。{reason}'
  ],
  signApproval: [
    'Sign token approval on Ledger',
    'Ledger에서 토큰 사용 승인에 서명하세요',
    '在 Ledger 上簽署代幣授權'
  ],
  approvalSubmitted: [
    'Token approval submitted',
    '토큰 사용 승인 요청 제출 완료',
    '已提交代幣授權'
  ],
  waitingApproval: ['Waiting for token approval', '토큰 사용 승인 대기 중', '等待代幣授權'],
  continueSend: ['Continue Send', '전송 계속', '繼續發送'],
  transactionId: ['Transaction ID', '거래 ID', '交易 ID'],
  priorityPerGas: ['Priority fee per gas', '가스당 우선 수수료', '每單位 Gas 優先手續費'],
  replacePending: [
    'This replaces the pending transaction. The network fee is spent if it confirms.',
    '대기 중인 거래를 이 거래로 대체합니다. 대체 거래가 확정되면 네트워크 수수료가 부과됩니다.',
    '這會取代等待中的交易。替代交易一旦確認，就會扣除網路手續費。'
  ],
  confirmCancel: ['Confirm cancel', '취소 확인', '確認取消'],
  confirmSpeedUp: ['Confirm speed up', '속도 높이기 확인', '確認加速'],
  originalValue: ['Original value', '기존 거래 금액', '原交易金額'],
  transactionValue: ['Transaction value', '거래 금액', '交易金額'],
  selectNetworkFee: [
    'Select a network fee to continue.',
    '계속하려면 네트워크 수수료를 선택하세요.',
    '請選擇網路手續費以繼續。'
  ],
  cancellationPending: ['Cancellation pending', '취소 대기 중', '等待取消'],
  speedUpPending: ['Speed up pending', '속도 높이기 대기 중', '等待加速'],
  statusUpdating: ['Transaction status is updating', '거래 상태 업데이트 중', '正在更新交易狀態'],
  cancelTransaction: ['Cancel transaction', '거래 취소', '取消交易'],
  speedUpTransaction: ['Speed up transaction', '거래 속도 높이기', '加速交易'],
  nativeToken: ['native token', '네이티브 토큰', '原生代幣'],
  quantumUnavailable: [
    'Quantum-Safe is unavailable for this account.',
    '이 계정에서는 Quantum-Safe를 사용할 수 없습니다.',
    '此帳戶無法使用 Quantum-Safe。'
  ],
  migrationExpired: [
    'The quote expired. Review a new quote.',
    '견적이 만료되었습니다. 새 견적을 검토하세요.',
    '報價已過期。請檢閱新報價。'
  ],
  invalidZec: [
    'Enter a positive ZEC amount with up to 8 decimal places.',
    '0보다 큰 ZEC 수량을 소수점 이하 8자리까지 입력하세요.',
    '請輸入大於 0 的 ZEC 數量，最多 8 位小數。'
  ],
  pendingFunds: [
    'Wait for pending funds or lower the amount.',
    '대기 중인 자금이 확정될 때까지 기다리거나 수량을 줄이세요.',
    '請等待資金確認，或減少數量。'
  ],
  amountChanged: [
    'The amount changed. Confirm the updated amount before continuing.',
    '수량이 변경되었습니다. 계속하기 전에 변경된 수량을 확인하세요.',
    '數量已變更。請確認更新後的數量再繼續。'
  ],
  upgradeQuantum: ['Upgrade to Quantum-Safe', 'Quantum-Safe로 업그레이드', '升級至 Quantum-Safe'],
  migrated: ['Funds Migrated', '자금 이전 완료', '資金已轉移'],
  migrationIncomplete: ['Migration didn’t complete', '자금 이전 미완료', '資金轉移未完成'],
  checkingMigration: ['Checking migration status', '이전 상태 확인 중', '正在查詢轉移狀態'],
  migratingShielded: ['Migrating Shielded ZEC', '보호된 ZEC 이전 중', '正在轉移隱私 ZEC'],
  migratingLegacy: ['Migrating Legacy ZEC', '기존 주소의 ZEC 이전 중', '正在轉移舊版地址的 ZEC'],
  checkActivity: [
    'Check the transaction in Activity before trying again.',
    '다시 시도하기 전에 활동에서 거래를 확인하세요.',
    '重試前，請先在交易紀錄中查看此筆交易。'
  ],
  stillShielded: [
    'Your funds are still on the shielded address. Nothing was moved.',
    '자금은 여전히 보호 주소에 있습니다. 이전된 자금은 없습니다.',
    '您的資金仍在隱私地址中，未轉移任何資金。'
  ],
  stillLegacy: [
    'Your funds are still on the legacy address. Nothing was moved.',
    '자금은 여전히 기존 주소에 있습니다. 이전된 자금은 없습니다.',
    '您的資金仍在舊版地址中，未轉移任何資金。'
  ],
  reason: ['Reason', '사유', '原因'],
  transactionFailed: ['Transaction failed', '거래 실패', '交易失敗'],
  attempt: ['Attempt', '시도 횟수', '嘗試次數'],
  attemptCount: ['{attempt} of {max}', '{attempt}/{max}회', '第 {attempt} 次，共 {max} 次'],
  txId: ['Tx ID', '거래 ID', '交易 ID'],
  unshieldForMigration: [
    'Unshield ZEC from your shielded balance to your quantum-safe public address. This adds signature protection and gives up privacy.',
    '보호된 잔액에서 ZEC를 Quantum-Safe 공개 주소로 이전합니다. 서명 보호는 강화되지만 거래 정보는 더 이상 비공개로 유지되지 않습니다.',
    '將隱私餘額中的 ZEC 轉至您的 Quantum-Safe 公開地址。這會強化簽章保護，但您將失去隱私保護。'
  ],
  upgradeForMigration: [
    'Your legacy transparent ZEC is not protected by post-quantum signatures. Migrate your funds to a quantum-safe address for enhanced security.',
    '기존 공개 주소의 ZEC는 양자 내성 서명으로 보호되지 않습니다. 보안을 강화하려면 자금을 Quantum-Safe 주소로 이전하세요.',
    '舊版透明地址中的 ZEC 不受後量子簽章保護。請將資金轉移至 Quantum-Safe 地址以提升安全性。'
  ],
  privacyWarning: ['Privacy Warning', '개인정보 보호 경고', '隱私警告'],
  migrationPublic: [
    'Your migrated amount, transparent balance, and subsequent transparent transactions will be publicly visible on the blockchain.',
    '이전 수량, 공개 잔액 및 이후의 공개 거래는 블록체인에서 누구나 볼 수 있습니다.',
    '轉移數量、透明地址餘額及後續透明交易都會在區塊鏈上公開。'
  ],
  noLongerShielded: [
    'Your migrated funds will no longer be shielded.',
    '이전된 자금에는 더 이상 개인정보 보호가 적용되지 않습니다.',
    '轉移後的資金將不再享有隱私保護。'
  ],
  acknowledgeUnshield: [
    'I understand this amount will be public.',
    '이 수량이 공개됨을 이해합니다.',
    '我瞭解此金額將會公開。'
  ],
  acknowledgeMigration: [
    'I understand this amount becomes visible on-chain, and this transfer cannot be undone.',
    '이 수량이 블록체인에 공개되며 이 전송을 되돌릴 수 없음을 이해합니다.',
    '我瞭解此數量將在鏈上公開，且這筆轉帳無法撤銷。'
  ],
  retryMigration: ['Retry Migration', '이전 다시 시도', '重試轉移'],
  migrateFunds: ['Migrate Funds', '자금 이전', '轉移資金'],
  hashCopied: ['Copied transaction hash', '거래 해시 복사 완료', '已複製交易雜湊'],
  copyHash: ['Copy transaction hash', '거래 해시 복사', '複製交易雜湊'],
  buildMigration: ['Building the migration transaction', '이전 거래 생성 중', '正在建立轉移交易'],
  signShielded: [
    'Signing with your shielded key',
    '보호 주소 키로 서명 중',
    '正在使用隱私地址金鑰簽署'
  ],
  signLegacy: [
    'Signing with your legacy key',
    '기존 주소 키로 서명 중',
    '正在使用舊版地址金鑰簽署'
  ],
  broadcastZcash: ['Broadcasting to Zcash', 'Zcash 네트워크에 전파 중', '正在廣播至 Zcash'],
  waitConfirmation: ['Waiting for confirmation', '확정 대기 중', '等待確認'],
  shieldAsset: ['Shield {symbol}', '{symbol} Shield 입금', '將 {symbol} 轉入 Shield'],
  shieldAssetUnavailable: [
    "This asset can't be shielded from this account.",
    '이 계정에서는 이 자산을 Shield에 입금할 수 없습니다.',
    '此帳戶無法將這項資產轉入 Shield。'
  ],
  shieldDepositFailed: ['Shield deposit failed', 'Shield 입금 실패', '轉入 Shield 失敗'],
  loadingBalance: ['Loading balance', '잔액 불러오는 중', '正在載入餘額'],
  exceedsAfterReserve: [
    'Amount exceeds your balance after the 0.01 SOL fee reserve',
    '수수료 0.01 SOL을 제외한 잔액을 초과했습니다',
    '數量超過預留 0.01 SOL 手續費後的可用餘額'
  ],
  exceedsBalance: ['Amount exceeds your balance', '잔액을 초과했습니다', '數量超過餘額'],
  depositExpired: [
    'This quote has expired. Go back and review again.',
    '견적이 만료되었습니다. 돌아가서 다시 검토하세요.',
    '報價已過期。請返回重新檢閱。'
  ],
  notSent: ['Transfer was not sent', '전송되지 않았습니다', '轉帳未送出'],
  sentToShield: [
    'Sent {amount} {symbol} to Shield. It usually arrives within a minute; follow it in Activity.',
    'Shield로 {amount} {symbol} 전송을 완료했습니다. 보통 1분 안에 입금되며 활동에서 진행 상황을 확인할 수 있습니다.',
    '已發送 {amount} {symbol} 至 Shield，通常會在一分鐘內到帳。可在交易紀錄中查看進度。'
  ],
  shieldReceives: ['Shield receives', 'Shield 수령 수량', 'Shield 收到的數量'],
  depositRefund: [
    'The wallet pays this one-time NEAR Confidential Intents deposit address. If the deposit fails, it is refunded to {address}.',
    '지갑에서 이 일회용 NEAR Confidential Intents 입금 주소로 전송합니다. 입금에 실패하면 {address} 주소로 환불됩니다.',
    '錢包會將資金發送至此一次性 NEAR Confidential Intents 存入地址。若存入失敗，資金將退回至 {address}。'
  ],
  available: [
    'Available: {amount} {symbol}',
    '사용 가능: {amount} {symbol}',
    '可用：{amount} {symbol}'
  ],
  publicToShield: [
    'From Public on {network} to Shield.',
    '{network}의 공개 계정에서 Shield로 전송합니다.',
    '從 {network} 的公開帳戶轉入 Shield。'
  ],
  noSolanaRefund: [
    'This account has no Solana address to refund to.',
    '이 계정에는 환불받을 Solana 주소가 없습니다.',
    '此帳戶沒有可接收退款的 Solana 地址。'
  ],
  review: ['Review', '검토', '檢閱'],
  progress: ['Transaction progress', '거래 진행 상황', '交易進度'],
  walletTabFailed: [
    'Could not open the wallet tab.',
    '지갑 탭을 열지 못했습니다.',
    '無法開啟錢包分頁。'
  ],
  continueHardware: [
    'Continue with your hardware wallet.',
    '하드웨어 지갑으로 계속하세요.',
    '請使用硬體錢包繼續操作。'
  ],
  openWalletTab: ['Open wallet tab', '지갑 탭 열기', '開啟錢包分頁'],
  aboutAvailable: ['About available balance', '사용 가능 잔액 안내', '關於可用餘額'],
  aboutPending: ['About pending balance', '대기 중인 잔액 안내', '關於待確認餘額'],
  availableHelp: [
    'Funds you can use now, before the network fee for this transaction.',
    '이번 거래의 네트워크 수수료를 차감하기 전 현재 사용할 수 있는 잔액입니다.',
    '目前可使用的資金，尚未扣除此筆交易的網路手續費。'
  ],
  pendingHelp: [
    'Funds waiting for enough confirmations before you can use them.',
    '확인 횟수가 충족된 후 사용할 수 있는 자금입니다.',
    '這些資金需達到足夠的確認次數後才能使用。'
  ],
  reviewSolana: [
    'Review the Solana recipient and exact network fee before signing.',
    '서명하기 전에 Solana 수신자와 정확한 네트워크 수수료를 확인하세요.',
    '簽署前請確認 Solana 收款人及確切的網路手續費。'
  ],
  reviewNear: [
    'Review the NEAR recipient and maximum network fee before signing.',
    '서명하기 전에 NEAR 수신자와 최대 네트워크 수수료를 확인하세요.',
    '簽署前請確認 NEAR 收款人及最高網路手續費。'
  ],
  reviewMismatch: [
    'The {network} review does not match the requested transfer.',
    '{network} 검토 내역이 요청한 전송과 일치하지 않습니다.',
    '{network} 檢閱內容與申請的轉帳不符。'
  ],
  nearAccountExample: [
    '{example} or implicit account',
    '{example} 또는 암시적 계정',
    '{example} 或隱式帳戶'
  ],
  invalidNearAccount: [
    'Enter a valid NEAR account ID.',
    '올바른 NEAR 계정 ID를 입력하세요.',
    '請輸入有效的 NEAR 帳戶 ID。'
  ],
  inputs: ['Inputs', '입력 개수', '輸入筆數'],
  tokenContractRecipient: [
    'This is the {symbol} token contract, not a wallet. Tokens sent here are usually lost.',
    '지갑이 아닌 {symbol} 토큰 컨트랙트 주소입니다. 이 주소로 보낸 토큰은 대부분 되찾을 수 없습니다.',
    '這是 {symbol} 代幣合約，不是錢包。傳送到此地址的代幣通常無法取回。'
  ],
  nonZeroEvmAddress: [
    'Enter a valid non-zero EVM address.',
    '영 주소가 아닌 유효한 EVM 주소를 입력하세요.',
    '請輸入有效的非零 EVM 地址。'
  ],
  confidentialUnsupported: [
    'Confidential transfers are unavailable for this asset.',
    '이 자산은 Confidential 전송을 지원하지 않습니다.',
    '此資產無法使用 Confidential 轉帳。'
  ],
  confidentialCheckFailed: [
    'Unable to check Confidential availability.',
    'Confidential 사용 가능 여부를 확인할 수 없습니다.',
    '無法確認 Confidential 是否可用。'
  ],
  clusterResumed: [
    'Cluster transfer resumed',
    'Cluster 전송을 재개했습니다',
    '已繼續 Cluster 轉帳'
  ],
  shieldResumed: ['Shield transfer resumed', 'Shield 전송을 재개했습니다', '已繼續 Shield 轉帳'],
  confidentialResumed: [
    'Confidential funding resumed',
    'Confidential 입금을 재개했습니다',
    '已繼續轉入 Confidential'
  ],
  expected: ['Expected', '예상 수령 수량', '預計收到'],
  transfers: ['Transfers', '이체 횟수', '轉帳筆數'],
  transferSequence: ['Transfer {number}', '이체 {number}', '第 {number} 筆轉帳'],
  earliestBroadcast: [
    'Earliest broadcast {time}',
    '가장 빠른 전파 시각: {time}',
    '最早廣播時間：{time}'
  ],
  priceAsOf: ['Price as of {time}', '{time} 기준 가격', '價格更新於 {time}'],
  priceHistory: ['{range} price history', '{range} 가격 추이', '{range} 歷史價格'],
  priceRange: ['Price history range', '가격 조회 기간', '歷史價格範圍'],
  changeValue: ['{change} over 24 hours', '24시간 변동률 {change}', '24 小時漲跌幅 {change}'],
  staleChangeValue: [
    '{change} over 24 hours, last available data',
    '마지막으로 확인된 24시간 변동률 {change}',
    '最近可取得的 24 小時漲跌幅 {change}'
  ],
  change: ['24h change', '24시간 변동률', '24 小時漲跌幅'],
  staleChange: [
    'Last available 24h change',
    '마지막으로 확인된 24시간 변동률',
    '最近可取得的 24 小時漲跌幅'
  ]
} as const satisfies MessageCatalog
