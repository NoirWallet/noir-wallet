import type { MessageCatalog } from '../translator'

export const sendMessages = {
  feeChanged: [
    'Network fee expired or changed. Review the updated fee before confirming.',
    '네트워크 수수료가 만료되었거나 변경되었습니다. 확인 전에 새 수수료를 검토하세요.',
    '網路手續費已過期或變更。請先檢查更新後的費用再確認。'
  ],
  checkRecipient: [
    'Check the amount and recipient address.',
    '금액과 받는 주소를 확인하세요.',
    '請確認金額與收款地址。'
  ],
  verifyAccount: [
    'Unable to verify the current account.',
    '현재 계정을 확인할 수 없습니다.',
    '無法驗證目前帳戶。'
  ],
  reviewSender: [
    'Check the sending account and review the transfer again.',
    '보내는 계정을 확인하고 전송 내용을 다시 검토하세요.',
    '請確認發送帳戶並重新檢查轉帳。'
  ],
  reviewExpired: [
    'The review expired. Prepare the transfer again.',
    '검토 시간이 만료되었습니다. 전송을 다시 준비하세요.',
    '確認已逾時，請重新準備轉帳。'
  ],
  reviewUnavailable: [
    'This review is no longer available. Check Activity before preparing another transfer.',
    '검토할 수 없습니다. 다른 전송을 준비하기 전에 활동 내역을 확인하세요.',
    '已無法確認此筆轉帳。準備其他轉帳前，請先查看活動紀錄。'
  ],
  pendingQueue: [
    'Check your pending transactions in Activity before sending.',
    '전송 전에 활동 내역에서 대기 중인 거래를 확인하세요.',
    '發送前請先在活動紀錄中查看待處理的交易。'
  ],
  assetUnavailable: [
    'This asset is unavailable for sending.',
    '이 자산은 전송할 수 없습니다.',
    '目前無法發送此資產。'
  ],
  accountMissing: [
    'This wallet does not have a {network} account.',
    '이 지갑에는 {network} 계정이 없습니다.',
    '此錢包沒有 {network} 帳戶。'
  ],
  networkUnavailable: [
    'The network is unavailable. Check your connection and try again.',
    '네트워크를 사용할 수 없습니다. 연결을 확인하고 다시 시도하세요.',
    '網路無法使用，請檢查連線後再試。'
  ],
  minimumShield: [
    'At least {amount} ZEC of confirmed transparent funds is required to shield.',
    'Shield에 입금하려면 확정된 투명 잔액이 최소 {amount} ZEC 필요합니다.',
    '轉入 Shield 至少需要 {amount} ZEC 的已確認透明餘額。'
  ],
  insufficientTransparent: [
    'Insufficient transparent ZEC balance',
    '투명 ZEC 잔액 부족',
    '透明 ZEC 餘額不足'
  ],
  amountAndFee: [
    'Not enough spendable ZEC to cover the amount and network fee.',
    '사용 가능한 ZEC 잔액이 전송 수량과 네트워크 수수료를 합한 금액보다 적습니다.',
    '可用的 ZEC 餘額不足以支付發送數量和網路手續費。'
  ],
  quantumQuoteFailed: [
    'Could not quote this Quantum-Safe transfer.',
    '이 Quantum-Safe 이체의 견적을 받지 못했습니다.',
    '無法取得這筆 Quantum-Safe 轉帳的報價。'
  ],
  transparentUnavailable: [
    'Transparent funding is not supported by this account.',
    '이 계정은 투명 잔액 사용을 지원하지 않습니다.',
    '此帳戶不支援使用透明餘額。'
  ],
  unsupportedQuantumSafe: [
    'This account cannot send to or from a Quantum-Safe address.',
    '이 계정에서는 Quantum-Safe 주소로 보내거나 해당 주소에서 보낼 수 없습니다.',
    '此帳戶無法向 Quantum-Safe 地址發送資產，也無法從該類地址轉出資產。'
  ],
  differentRecipient: [
    'Choose a different recipient.',
    '다른 수신자를 선택하세요.',
    '請選擇其他收款人。'
  ],
  maxFailed: [
    'Could not calculate maximum amount',
    '최대 수량을 계산할 수 없습니다',
    '無法計算最大數量'
  ],
  preparationFailed: [
    'Could not prepare this transfer.',
    '이체를 준비하지 못했습니다.',
    '無法準備這筆轉帳。'
  ],
  waitingForSync: [
    'Waiting for Zcash sync to update spendable funds.',
    'Zcash 동기화 후 사용 가능한 잔액이 업데이트됩니다.',
    '正在等待 Zcash 同步以更新可用餘額。'
  ],
  maxDecimals: [
    'Enter up to {count} decimal places.',
    '소수점 이하 {count}자리까지 입력하세요.',
    '最多可輸入 {count} 位小數。'
  ],
  hardwareTimeout: [
    'Hardware signing timed out',
    '하드웨어 지갑 서명 시간이 초과되었습니다',
    '硬體錢包簽署逾時'
  ],
  formRestored: [
    'The transaction form has been restored.',
    '거래 입력 내용이 복원되었습니다.',
    '已還原交易表單。'
  ],
  signingFailed: [
    'Could not open hardware signing',
    '하드웨어 지갑 서명 화면을 열 수 없습니다',
    '無法開啟硬體錢包簽署畫面'
  ],
  startShieldFailed: [
    'Could not start shield',
    'Shield 입금을 시작할 수 없습니다',
    '無法開始轉入 Shield'
  ],
  startUnshieldFailed: [
    'Could not start unshield',
    'Shield 출금을 시작할 수 없습니다',
    '無法開始轉出 Shield'
  ],
  startDepositFailed: ['Could not start deposit', '입금을 시작할 수 없습니다', '無法開始存入'],
  sendZecFailed: ['Could not send ZEC', 'ZEC를 전송하지 못했습니다', '無法發送 ZEC'],
  privateRecipientUnsupported: [
    'This Zcash recipient is not supported by Send privately. Use a t1 or t3 address.',
    '이 Zcash 수신자에게는 비공개 전송을 사용할 수 없습니다. t1 또는 t3 주소를 사용하세요.',
    '此 Zcash 收款地址不支援私密發送。請使用以 t1 或 t3 開頭的地址。'
  ],
  balanceUnavailable: [
    'This account cannot transfer ZEC from the selected balance.',
    '이 계정은 선택한 잔액에서 ZEC를 이체할 수 없습니다.',
    '此帳戶無法從所選餘額轉出 ZEC。'
  ],
  waitingForWallet: ['Waiting for wallet...', '지갑 응답 대기 중…', '正在等待錢包回應…'],
  approveAndSend: ['Approve & Send', '승인 및 전송', '授權並發送'],
  reviewSend: ['Review Send', '전송 내역 검토', '檢查發送詳情'],
  reviewDescription: [
    'Review the amount, destination, and fee.',
    '수량, 받는 주소 및 수수료를 확인하세요.',
    '請確認數量、收款地址和手續費。'
  ],
  confirmDeposit: ['Confirm Deposit', '입금 확인', '確認存入'],
  confirmShield: ['Confirm Shield', 'Shield 입금 확인', '確認轉入 Shield'],
  confirmUnshield: ['Confirm Unshield', 'Shield 출금 확인', '確認轉出 Shield'],
  noRoute: ['No route available', '사용 가능한 경로가 없습니다', '沒有可用的路徑'],
  noShieldSend: [
    'Shield Send unavailable',
    'Shield 전송을 사용할 수 없습니다',
    '無法使用 Shield 發送'
  ],
  validAddress: [
    'Enter a valid {network} address',
    '올바른 {network} 주소를 입력하세요',
    '請輸入有效的 {network} 地址'
  ],
  shieldLoadFailed: [
    'Unable to load Shield balances.',
    'Shield 잔액을 불러오지 못했습니다.',
    '無法載入 Shield 餘額。'
  ],
  updateShield: [
    'Shield balances need to be updated.',
    'Shield 잔액을 업데이트해야 합니다.',
    '需要更新 Shield 餘額。'
  ],
  noShieldBalance: [
    'No Shield balance to send',
    '전송할 Shield 잔액이 없습니다',
    '沒有可發送的 Shield 餘額'
  ],
  checkStatus: ['Check status', '상태 확인', '查看狀態'],
  sendAmount: ['Send amount', '보낼 수량', '發送數量'],
  destination: [
    'Destination network, {network}',
    '받는 네트워크: {network}',
    '收款網路：{network}'
  ],
  selectConfidential: [
    'Select Confidential {symbol} asset',
    'Confidential {symbol} 자산 선택',
    '選擇 Confidential {symbol} 資產'
  ],
  reviewChanged: [
    'Review the updated transfer details.',
    '변경된 전송 내역을 확인하세요.',
    '請確認更新後的發送詳情。'
  ],
  notStarted: ['Send was not started.', '전송이 시작되지 않았습니다.', '尚未開始發送。'],
  detailsChanged: [
    'Send details changed. Go back and review again.',
    '전송 내역이 변경되었습니다. 돌아가서 다시 확인하세요.',
    '發送詳情已變更。請返回並重新確認。'
  ],
  reviewAgain: [
    'Send was not started. Review and try again.',
    '전송이 시작되지 않았습니다. 내용을 확인하고 다시 시도하세요.',
    '尚未開始發送。請確認內容後再試一次。'
  ],
  statusPending: [
    'Send status is pending. Check status before trying again.',
    '전송이 대기 중입니다. 다시 시도하기 전에 상태를 확인하세요.',
    '發送仍在處理中。請先查看狀態，再決定是否重試。'
  ],
  checkBeforeRetry: [
    'Send status unavailable. Check status before trying again.',
    '전송 상태를 알 수 없습니다. 다시 시도하기 전에 상태를 확인하세요.',
    '無法取得發送狀態。請先查看狀態，再決定是否重試。'
  ],
  moreNetworksUnavailable: [
    'Additional networks are unavailable.',
    '추가 네트워크를 사용할 수 없습니다.',
    '無法使用其他網路。'
  ],
  noMemo: [
    'This recipient cannot receive a memo.',
    '이 받는 사람에게는 메모를 보낼 수 없습니다.',
    '此收款人無法接收備註。'
  ],
  shieldZecUnavailable: [
    'Shielded ZEC is unavailable for this account.',
    '이 계정에서는 보호된 ZEC를 사용할 수 없습니다.',
    '此帳戶無法使用隱私 ZEC。'
  ],
  shieldUnavailable: [
    'Shield is unavailable for this account.',
    '이 계정에서는 Shield를 사용할 수 없습니다.',
    '此帳戶無法使用 Shield。'
  ],
  publicSend: ['Public Send', '공개 전송', '公開發送'],
  modeSend: ['{mode} Send', '{mode} 전송', '{mode} 發送'],
  sendMode: ['Send mode', '전송 모드', '發送模式'],
  sendAsset: [
    'Send {symbol} on {network}',
    '{network}에서 {symbol} 전송',
    '在 {network} 發送 {symbol}'
  ],
  sendCustomAsset: [
    'Send custom token {symbol} on {network}',
    '{network}에서 사용자 지정 토큰 {symbol} 전송',
    '在 {network} 發送自訂代幣 {symbol}'
  ],
  customToken: ['Custom', '사용자 지정', '自訂'],
  loadingAccounts: ['Loading wallet accounts', '지갑 계정 불러오는 중', '正在載入錢包帳戶'],
  addMemoOptional: ['Memo (optional)', '메모 (선택 사항)', '備註（選填）'],
  clear: ['Clear', '지우기', '清除'],
  memoBytes: ['{count}/{limit} bytes', '{count}/{limit}바이트', '{count}/{limit} 位元組'],
  resolvingName: ['Resolving name', '이름 확인 중…', '正在解析名稱…'],
  maxNetworkFee: ['Max network fee', '최대 네트워크 수수료', '最高網路手續費'],
  estimateFirstConfirmation: [
    'Estimated first confirmation based on recent blocks.',
    '최근 블록을 바탕으로 추정한 첫 확인 시간입니다.',
    '根據近期區塊估算的首次確認時間。'
  ],
  confirmationDependsOnNetwork: [
    'Approximate first confirmation; actual time depends on network conditions.',
    '첫 확인 예상 시간입니다. 실제 시간은 네트워크 상태에 따라 달라집니다.',
    '首次確認的預估時間，實際時間取決於網路狀況。'
  ],
  cancelledDetail: ['This transfer was cancelled.', '전송이 취소되었습니다.', '此筆交易已取消。'],
  refundedDetail: ['The transfer was refunded.', '전송 금액이 환불되었습니다.', '此筆交易已退款。'],
  confirmingStatus: ['Confirming', '확인 중', '確認中'],
  confirmedStatus: ['Confirmed', '확인 완료', '已確認'],
  submittedStatus: ['Submitted', '제출 완료', '已提交'],
  date: ['Date', '날짜', '日期'],
  to: ['To', '받는 사람', '收款人'],
  addAddress: ['Add address', '주소 추가', '新增地址'],
  feeTitle: ['Network Fee', '네트워크 수수료', '網路手續費'],
  chooseFee: ['Select a network fee', '네트워크 수수료 선택', '選擇網路手續費'],
  estimateFee: ['Estimating network fee', '네트워크 수수료 추정 중', '正在估算網路手續費'],
  estimateTierFee: [
    'Estimating {tier} network fee',
    '{tier} 네트워크 수수료 추정 중',
    '正在估算「{tier}」網路手續費'
  ],
  feeUnavailable: ['Fee unavailable', '수수료를 확인할 수 없음', '無法取得手續費'],
  unavailable: ['Unavailable', '사용 불가', '無法使用'],
  editFee: ['Edit network fee', '네트워크 수수료 편집', '編輯網路手續費'],
  approximateFee: ['Approximate fee', '예상 수수료', '預估手續費'],
  feeSpeed: ['Network fee speed', '수수료 등급', '手續費級別'],
  feeLow: ['Low', '낮음', '低'],
  feeStandard: ['Standard', '표준', '標準'],
  feeFast: ['Fast', '빠름', '快速'],
  approximateBlocks: ['~{count} blocks', '약 {count}블록', '約 {count} 個區塊'],
  seconds: ['{value} sec', '{value}초', '{value} 秒'],
  minutes: ['{value} min', '{value}분', '{value} 分鐘'],
  customGas: ['Custom gas', '가스 직접 설정', '自訂 Gas'],
  editGas: [
    'Edit gas parameters for this transaction',
    '이 거래의 가스 설정 편집',
    '編輯此筆交易的 Gas 參數'
  ],
  gasEstimateRequired: ['Gas estimate required', '가스 예상치 필요', '需要 Gas 預估值'],
  gasPrice: ['Gas price', '가스 가격', 'Gas 價格'],
  gasLimit: ['Gas limit', '가스 한도', 'Gas 上限'],
  feePerGas: ['Max fee per gas', '가스당 최대 수수료', '每單位 Gas 最高費用'],
  priorityFee: ['Max priority fee', '최대 우선 수수료', '最高優先手續費'],
  priorityFeePerGas: [
    'Max priority fee per gas',
    '가스당 최대 우선 수수료',
    '每單位 Gas 最高優先手續費'
  ],
  updatingFee: ['Updating fee', '수수료 갱신 중…', '正在更新手續費…'],
  updateFeeFailed: [
    'The network fee could not be updated.',
    '네트워크 수수료를 갱신할 수 없습니다.',
    '無法更新網路手續費。'
  ],
  invalidFee: ['Invalid network fee', '유효하지 않은 네트워크 수수료', '無效的網路手續費'],
  apply: ['Apply', '적용', '套用'],
  sendPrivately: ['Send privately', '비공개 전송', '私密發送'],
  from: ['From', '보내는 사람', '發送人'],
  sendFrom: ['Send from', '보내는 주소', '發送來源'],
  sendTo: ['Send to', '받는 사람', '收款人'],
  recipient: ['Recipient', '받는 사람', '收款人'],
  selectRecipient: ['Select Recipient', '받는 사람 선택', '選擇收款人'],
  recipientAddress: ['Recipient address', '받는 주소', '收款地址'],
  enterAddress: ['Enter address', '주소 입력', '輸入地址'],
  network: ['Network', '네트워크', '網路'],
  networksFor: ['Networks for {symbol}', '{symbol} 네트워크', '{symbol} 的網路'],
  selectNetwork: [
    'Select destination network, {network}',
    '받는 네트워크 선택, {network}',
    '選擇目的網路，{network}'
  ],
  selectAsset: [
    'Select send asset, {symbol} on {network}',
    '보낼 자산 선택, {network}의 {symbol}',
    '選擇發送資產，{network} 上的 {symbol}'
  ],
  amount: ['Amount', '수량', '數量'],
  assetAmount: ['{symbol} amount', '{symbol} 수량', '{symbol} 數量'],
  balance: ['Bal.', '잔액', '餘額'],
  max: ['Max', '최대', '最大'],
  continue: ['Continue', '계속', '繼續'],
  confirm: ['Confirm', '확인', '確認'],
  confirmSend: ['Confirm Send', '전송 확인', '確認發送'],
  done: ['Done', '완료', '完成'],
  tryAgain: ['Try again', '다시 시도', '再試一次'],
  sendAnyway: ['Send anyway', '그래도 전송', '仍要發送'],
  networkFee: ['Network fee', '네트워크 수수료', '網路手續費'],
  fee: ['Fee', '수수료', '手續費'],
  registration: ['Registration', '등록', '登記'],
  retryBroadcast: ['Retry broadcast', '거래 다시 전파', '重新廣播'],
  retryBroadcastFailed: [
    'Broadcast retry failed. Check the network and try again.',
    '거래를 다시 전파하지 못했습니다. 네트워크를 확인한 후 다시 시도하세요.',
    '重新廣播失敗。請檢查網路後再試一次。'
  ],
  feeCoverage: ['Fee coverage', '수수료 부담 방식', '手續費支付方式'],
  youCoverFee: ['You cover the fee', '수수료는 내가 부담', '由您支付手續費'],
  feeDeducted: ['Fee deducted', '수수료 차감', '扣除手續費'],
  recipientGets: [
    'Recipient gets {amount}{symbol}',
    '받는 사람 수령액 {amount}{symbol}',
    '收款人收到 {amount}{symbol}'
  ],
  youReceive: ['You receive', '받는 금액', '您將收到'],
  maximumTotal: ['Maximum total', '최대 총액', '最高總額'],
  provider: ['Provider', '제공업체', '服務提供者'],
  estimatedTime: ['Est. time', '예상 시간', '預估時間'],
  estimatedReceive: ['Est. receive', '예상 수령', '預估收到'],
  youPayAtMost: ['You pay at most', '최대 지불액', '您最多支付'],
  addMemo: ['Add a private memo', '비공개 메모 추가', '新增私人備註'],
  loadingTokens: ['Loading tokens', '토큰 불러오는 중', '正在載入代幣'],
  loadingAsset: ['Loading asset', '자산 불러오는 중', '正在載入資產'],
  noAssets: ['No assets found', '자산을 찾을 수 없습니다', '找不到資產'],
  loadNetworks: ['Loading additional networks', '추가 네트워크 불러오는 중', '正在載入其他網路'],
  addedToWallet: ['Added to wallet', '지갑에 추가됨', '已加入錢包'],
  sendZec: [
    'Send {source} ZEC on {network}',
    '{network}에서 {source} ZEC 전송',
    '在 {network} 發送 {source} ZEC'
  ],
  selectZecSource: [
    'Select send asset, {source} ZEC on {network}',
    '보낼 자산 선택, {network}의 {source} ZEC',
    '選擇發送資產，{network} 上的 {source} ZEC'
  ],
  searchRecipients: ['Search accounts or addresses', '계정 또는 주소 검색', '搜尋帳戶或地址'],
  myWallets: ['My Wallets', '내 지갑', '我的錢包'],
  addressBook: ['Address Book', '주소록', '通訊錄'],
  noMatchingAccounts: ['No matching accounts', '일치하는 계정이 없습니다', '沒有符合的帳戶'],
  noOtherAccounts: ['No other accounts', '다른 계정이 없습니다', '沒有其他帳戶'],
  noMatchingRecipients: [
    'No matching recipients',
    '일치하는 받는 사람이 없습니다',
    '沒有符合的收款人'
  ],
  noSavedRecipients: ['No saved recipients', '저장된 수신자가 없습니다', '尚未儲存任何收款人'],
  reviewEvm: [
    'Review the asset, recipient, and maximum network fee before sending.',
    '전송하기 전에 자산, 받는 사람, 최대 네트워크 수수료를 확인하세요.',
    '發送前請確認資產、收款人和最高網路手續費。'
  ],
  reviewCustomToken: [
    'This transfer uses a custom token contract you added. Verify the network, token, and recipient.',
    '직접 추가한 토큰 컨트랙트를 사용하는 거래입니다. 네트워크, 토큰, 받는 사람을 확인하세요.',
    '此筆交易使用您新增的自訂代幣合約。請確認網路、代幣和收款人。'
  ],
  submitting: ['Transaction Submitting', '거래 제출 중', '正在提交交易'],
  requestingGas: ['Requesting gas', '가스 요청 중', '正在申請 Gas'],
  gasProcessing: ['Processing', '처리 중', '處理中'],
  gasSent: ['Sent, waiting for confirmation', '전송됨, 확인 대기 중', '已發出，等待確認'],
  reconfirming: ['Reconfirming Transaction', '거래 재확인 중', '正在重新確認交易'],
  checkingConfirmations: [
    'Checking confirmations again. No action needed.',
    '네트워크 확인 상태를 다시 확인하고 있습니다. 별도 조치는 필요하지 않습니다.',
    '正在重新檢查網路確認狀態，無需採取任何操作。'
  ],
  confirmed: ['Transaction Confirmed', '거래 확인 완료', '交易已確認'],
  confirming: ['Confirming Transaction', '거래 확인 중', '正在確認交易'],
  notCompleted: ['Transaction not completed', '거래 미완료', '交易未完成'],
  transactionCancelled: ['Transaction Cancelled', '거래 취소됨', '交易已取消'],
  transactionReplaced: ['Transaction Replaced', '거래 대체됨', '交易已被替換'],
  transactionRefunded: ['Transaction Refunded', '거래 환불됨', '交易已退款'],
  transactionReplacedDetail: [
    'Another transaction took its place.',
    '다른 거래로 대체되었습니다.',
    '此筆交易已由另一筆交易替換。'
  ],
  failedDetail: [
    'The network could not complete this transfer.',
    '네트워크에서 전송을 완료할 수 없습니다.',
    '網路無法完成此筆交易。'
  ],
  pending: ['Transaction Pending', '거래 대기 중', '交易等待處理'],
  pendingDetail: [
    'The wallet is preparing this transaction.',
    '지갑에서 거래를 준비하는 중입니다.',
    '錢包正在準備交易。'
  ],
  readyToSend: ['Ready to send', '전송 준비 완료', '可發送'],
  signedSaved: [
    'Your signed transaction is saved.',
    '서명된 거래가 저장되었습니다.',
    '已儲存簽署完成的交易。'
  ],
  checkConnection: [
    'Check your connection and try again.',
    '연결을 확인한 후 다시 시도하세요.',
    '請檢查連線後再試一次。'
  ],
  submitted: ['Transaction Submitted', '거래 제출 완료', '交易已提交'],
  awaitingConfirmation: [
    'Waiting for network confirmation.',
    '네트워크 확인을 기다리는 중입니다.',
    '正在等待網路確認。'
  ],
  viewExplorer: ['View on Explorer', '블록 탐색기에서 보기', '在區塊鏈瀏覽器查看'],
  viewActivity: ['View Activity', '활동 보기', '查看交易紀錄'],
  failureReason: ['Reason', '사유', '原因'],
  expired: ['Expired before confirmation', '확인 전에 만료됨', '交易在確認前已過期'],
  dropped: ['Dropped by the network', '네트워크에서 제거됨', '已被網路捨棄'],
  reverted: [
    'The network reversed the transaction',
    '네트워크에서 거래를 되돌렸습니다',
    '交易執行失敗，狀態變更已撤銷'
  ],
  verificationFailed: [
    'Could not verify the transaction details',
    '거래 세부 정보를 검증할 수 없습니다',
    '無法驗證交易詳細資料'
  ],
  cancelled: ['Cancelled', '취소됨', '已取消'],
  confirmationFailed: ['Could not be confirmed', '확인할 수 없음', '無法確認'],
  status: ['Status', '상태', '狀態'],
  time: ['Time', '시간', '時間'],
  txHash: ['Transaction Hash', '거래 해시', '交易雜湊'],
  cancellation: ['Cancellation', '취소 상태', '取消狀態'],
  nearAddFullAccessKey: [
    'Add a full-access key on this device before sending from this account.',
    '이 계정에서 보내려면 이 기기에 전체 액세스 키를 추가하세요.',
    '請先在此裝置上新增完整存取金鑰，才能從此帳戶轉出。'
  ],
  nearAccountUnavailable: [
    "This NEAR account isn't active yet. Receive NEAR to activate it.",
    '이 NEAR 계정은 아직 활성화되지 않았습니다. NEAR를 받아 활성화하세요.',
    '此 NEAR 帳戶尚未啟用。請先收取 NEAR 以啟用帳戶。'
  ],
  manageKeys: ['Manage keys', '키 관리', '管理金鑰']
} as const satisfies MessageCatalog
