import type { MessageCatalog } from '../translator'

export const errorMessages = {
  incorrectPassword: ['Incorrect password', '비밀번호가 올바르지 않습니다', '密碼錯誤'],
  receiveToken: [
    'Could not prepare this receiving address. Select your token and network again.',
    '받는 주소를 준비하지 못했습니다. 토큰과 네트워크를 다시 선택하세요.',
    '無法產生收款地址。請重新選擇代幣和網路。'
  ],
  receiveAccount: [
    'Select a software account with Ethereum enabled.',
    'Ethereum이 활성화된 소프트웨어 계정을 선택하세요.',
    '請選擇已啟用 Ethereum 的軟體錢包帳戶。'
  ],
  receiveNearRefund: [
    'Enter a NEAR account for refunds.',
    '환불받을 NEAR 계정을 입력하세요.',
    '請輸入接收退款的 NEAR 帳戶。'
  ],
  receiveRefund: [
    'No valid refund address is available for this account on the selected network.',
    '선택한 네트워크에서 이 계정에 사용할 수 있는 환불 주소가 없습니다.',
    '此帳戶在所選網路上沒有可用的退款地址。'
  ],
  receiveLocked: [
    'Could not access this account. Unlock your wallet again.',
    '계정에 접근할 수 없습니다. 지갑을 다시 잠금 해제하세요.',
    '無法存取此帳戶，請重新解鎖錢包。'
  ],
  receiveAuth: [
    'Could not connect this account to the provider. Try again.',
    '이 계정을 제공자에 연결하지 못했습니다. 다시 시도하세요.',
    '無法將此帳戶連線至服務提供者，請重試。'
  ],
  receiveSave: [
    'Could not save the receiving address.',
    '받는 주소를 저장하지 못했습니다.',
    '無法儲存收款地址。'
  ],
  activation: [
    'Could not verify the Zcash network upgrade. Try again later.',
    'Zcash 네트워크 업그레이드를 확인하지 못했습니다. 나중에 다시 시도하세요.',
    '無法確認 Zcash 網路升級狀態，請稍後重試。'
  ],
  version: [
    'The transaction version is incompatible with the current Zcash network upgrade.',
    '현재 Zcash 네트워크에서 이 거래 버전을 사용할 수 없습니다.',
    '目前的 Zcash 網路不支援此交易版本。'
  ],
  newQuote: [
    'Get a new quote and review it again.',
    '새 견적을 받아 다시 검토하세요.',
    '請取得新報價並重新檢閱。'
  ],
  simulation: [
    'Check the amount and transaction details before continuing.',
    '계속하기 전에 금액과 거래 내역을 확인하세요.',
    '請先確認金額和交易詳情。'
  ],
  quoteExpired: [
    'Quote expired. Get a new quote.',
    '견적이 만료되었습니다. 새 견적을 받으세요.',
    '報價已過期，請取得新報價。'
  ],
  minimum: ['Try a larger amount.', '더 큰 금액을 입력하세요.', '請提高金額。'],
  provider: [
    'Could not reach the quote provider.',
    '견적 서비스에 연결할 수 없습니다.',
    '無法連線至報價服務。'
  ],
  restart: [
    'Close and reopen your wallet to continue.',
    '지갑을 닫았다가 다시 여세요.',
    '請關閉並重新開啟錢包。'
  ],
  browser: [
    'Your browser does not support this feature.',
    '이 브라우저는 이 기능을 지원하지 않습니다.',
    '您的瀏覽器不支援此功能。'
  ],
  syncRunning: [
    'Wallet sync is still running. Please try again.',
    '지갑이 아직 동기화 중입니다. 잠시 후 다시 시도하세요.',
    '錢包仍在同步，請稍後重試。'
  ],
  syncing: [
    'Wallet is syncing. Please try again after sync completes.',
    '지갑 동기화가 완료되면 다시 시도하세요.',
    '請在錢包同步完成後重試。'
  ],
  walletChanged: [
    'Check your selected wallet and try again.',
    '선택한 지갑을 확인하고 다시 시도하세요.',
    '請確認所選錢包後重試。'
  ],
  backupMismatch: [
    'Backup words do not match this wallet. View your secret phrase and try again.',
    '백업 단어가 이 지갑과 일치하지 않습니다. 복구 문구를 확인하고 다시 시도하세요.',
    '備份詞與此錢包不符。請查看助記詞後重試。'
  ],
  backupLocked: [
    "Unlock and view this wallet's secret phrase before verifying its backup.",
    '백업을 확인하려면 지갑을 잠금 해제하고 복구 문구를 확인하세요.',
    '請先解鎖並查看此錢包的助記詞，再驗證備份。'
  ],
  phrase: [
    'Invalid recovery phrase. Please check and try again.',
    '복구 문구가 올바르지 않습니다. 확인 후 다시 시도하세요.',
    '助記詞無效，請確認後重試。'
  ],
  keyMismatch: [
    'Check that you selected the right wallet for this account.',
    '이 계정에 맞는 지갑을 선택했는지 확인하세요.',
    '請確認所選錢包是否屬於此帳戶。'
  ],
  locked: [
    'Wallet is locked. Please unlock and try again.',
    '지갑이 잠겨 있습니다. 잠금 해제 후 다시 시도하세요.',
    '錢包已鎖定，請解鎖後重試。'
  ],
  loading: [
    'Your wallet is still loading. Try again in a moment.',
    '지갑을 불러오는 중입니다. 잠시 후 다시 시도하세요.',
    '錢包載入中，請稍後重試。'
  ],
  passwordMissing: [
    'No password set. Please set up your wallet first.',
    '비밀번호가 없습니다. 먼저 지갑을 설정하세요.',
    '尚未設定密碼，請先設定錢包。'
  ],
  walletMissing: [
    'Wallet not found. Please create or import a wallet.',
    '지갑을 찾을 수 없습니다. 지갑을 만들거나 가져오세요.',
    '找不到錢包，請建立或匯入錢包。'
  ],
  accountMissing: [
    'No account available. Please select or create an account.',
    '사용 가능한 계정이 없습니다. 계정을 선택하거나 만드세요.',
    '沒有可用帳戶，請選擇或建立帳戶。'
  ],
  credential: [
    'Failed to load wallet data. Please try unlocking again.',
    '지갑 데이터를 불러오지 못했습니다. 다시 잠금 해제하세요.',
    '無法載入錢包資料，請重新解鎖。'
  ],
  lastAccount: [
    'Cannot remove the last account. Each wallet needs at least one account.',
    '지갑에는 계정이 하나 이상 필요하므로 마지막 계정은 삭제할 수 없습니다.',
    '每個錢包至少須有一個帳戶，無法移除最後一個帳戶。'
  ],
  lockedAttempts: [
    'Too many failed attempts. Account temporarily locked.',
    '실패 횟수가 너무 많아 계정이 일시적으로 잠겼습니다.',
    '失敗次數過多，帳戶已暫時鎖定。'
  ],
  feeBalance: [
    'Not enough balance to cover the amount and network fee.',
    '잔액이 금액과 네트워크 수수료를 충당하기에 부족합니다.',
    '餘額不足以支付金額和網路手續費。'
  ],
  balance: [
    'Insufficient balance for this transaction.',
    '이 거래에 필요한 잔액이 부족합니다.',
    '餘額不足以完成此交易。'
  ],
  dust: ['Amount is too small to send.', '보낼 금액이 너무 적습니다.', '發送金額太小。'],
  recipient: [
    'Invalid recipient address. Please check and try again.',
    '받는 주소가 올바르지 않습니다. 확인 후 다시 시도하세요.',
    '收款地址無效，請確認後重試。'
  ],
  shield: [
    'No transparent funds available to shield.',
    '보호할 수 있는 투명 잔액이 없습니다.',
    '沒有可供屏蔽的透明資金。'
  ],
  checkActivity: [
    'Check Activity before sending again.',
    '다시 보내기 전에 활동 내역을 확인하세요.',
    '再次發送前請先查看活動紀錄。'
  ],
  createTransaction: [
    'Check the transaction details and try again.',
    '거래 내역을 확인하고 다시 시도하세요.',
    '請確認交易詳情後重試。'
  ],
  restartRequest: [
    'Start a new request from the site.',
    '사이트에서 새 요청을 시작하세요.',
    '請從網站重新發起請求。'
  ],
  reconnect: [
    'Reconnect to the site to continue.',
    '계속하려면 사이트에 다시 연결하세요.',
    '請重新連線至網站以繼續。'
  ],
  switchNetwork: [
    'Switch networks in your wallet settings.',
    '지갑 설정에서 네트워크를 전환하세요.',
    '請在錢包設定中切換網路。'
  ],
  unsupported: [
    'Unsupported operation requested.',
    '지원되지 않는 작업입니다.',
    '不支援所要求的操作。'
  ],
  hardwareRequired: [
    'This operation requires hardware wallet signing.',
    '하드웨어 지갑 서명이 필요한 작업입니다.',
    '此操作需要硬體錢包簽署。'
  ],
  hardwareUnsupported: [
    'This operation is not supported by hardware wallets.',
    '하드웨어 지갑은 이 작업을 지원하지 않습니다.',
    '硬體錢包不支援此操作。'
  ],
  hardwareLocked: [
    'Please unlock your wallet before adding a hardware wallet.',
    '하드웨어 지갑을 추가하기 전에 지갑을 잠금 해제하세요.',
    '請先解鎖錢包，再新增硬體錢包。'
  ],
  qrEmpty: [
    'No Zcash accounts found in the QR code.',
    'QR 코드에서 Zcash 계정을 찾지 못했습니다.',
    'QR 碼中找不到 Zcash 帳戶。'
  ],
  qrInvalid: [
    'Unrecognized QR code format. Please scan a valid Zcash QR code.',
    '인식할 수 없는 형식입니다. 올바른 Zcash QR 코드를 스캔하세요.',
    '無法辨識格式，請掃描有效的 Zcash QR 碼。'
  ],
  cancelled: ['Request cancelled.', '요청이 취소되었습니다.', '請求已取消。'],
  znsMissing: ['ZNS name not found.', 'ZNS 이름을 찾을 수 없습니다.', '找不到 ZNS 名稱。'],
  znsResolution: [
    'Check the name or enter the address instead.',
    '이름을 확인하거나 주소를 직접 입력하세요.',
    '請檢查名稱或直接輸入地址。'
  ],
  network: ['Could not reach the network.', '네트워크에 연결하지 못했습니다.', '無法連線至網路。'],
  timeout: [
    'This is taking longer than usual. Try again in a moment.',
    '요청 시간이 초과되었습니다.',
    '請求逾時。'
  ],
  unknown: [
    'This request could not be completed.',
    '요청을 완료하지 못했습니다.',
    '無法完成此請求。'
  ],
  resync: [
    'Wallet data needs to be resynced before sending again.',
    '다시 보내기 전에 지갑 데이터를 다시 동기화해야 합니다.',
    '再次發送前須重新同步錢包資料。'
  ],
  asset: ['Insufficient {symbol} balance', '{symbol} 잔액이 부족합니다', '{symbol} 餘額不足'],
  feeAsset: [
    'Insufficient {symbol} for network fees.',
    '네트워크 수수료를 지불할 {symbol}이 부족합니다.',
    '{symbol} 不足以支付網路手續費。'
  ],
  privateRequest: [
    'Could not complete the request over the private network.',
    '비공개 네트워크에서 요청을 완료하지 못했습니다.',
    '無法透過隱私網路完成請求。'
  ],
  submissionUnknown: [
    'Submission not confirmed. Check Activity before trying again.',
    '제출 여부를 확인할 수 없습니다. 다시 시도하기 전에 활동 내역을 확인하세요.',
    '尚未確認是否已提交。重試前請先查看活動紀錄。'
  ],
  privateUnavailable: [
    'Could not reach the private network. Try again, or turn off private routing in Settings.',
    '비공개 네트워크에 연결하지 못했습니다. 다시 시도하거나 설정에서 비공개 라우팅을 끄세요.',
    '無法連線至隱私網路。請重試或在設定中關閉隱私路由。'
  ],
  privateIncomplete: [
    'Private broadcast did not complete. Check Activity before trying again.',
    '비공개 전송이 완료되지 않았습니다. 다시 시도하기 전에 활동 내역을 확인하세요.',
    '隱私廣播未完成。重試前請先查看活動紀錄。'
  ]
} as const satisfies MessageCatalog
