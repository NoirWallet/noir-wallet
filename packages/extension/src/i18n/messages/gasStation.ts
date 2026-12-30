import type { MessageCatalog } from '../translator'

export const gasStationMessages = {
  title: ['Gas Station', 'Gas Station', 'Gas Station'],
  entryBalance: ['Gas Station, {amount}', 'Gas Station, {amount}', 'Gas Station，{amount}'],
  entryUnavailable: [
    'Gas Station balance unavailable',
    'Gas Station 잔액을 확인할 수 없습니다',
    '無法取得 Gas Station 餘額'
  ],
  emptyTitle: [
    'One Gas Station for All Networks & Wallets',
    '모든 네트워크와 지갑을 위한 하나의 Gas Station',
    '一個 Gas Station，適用所有網路與錢包'
  ],
  benefitNoExtraFees: [
    'No extra fees to pay gas',
    '가스비 추가 수수료 없음',
    '支付 Gas 無需額外手續費'
  ],
  benefitAllNetworks: [
    'Supports all networks on Noir',
    'Noir의 모든 네트워크 지원',
    '支援 Noir 上的所有網路'
  ],
  benefitAllWallets: [
    'Use for all wallets on Noir',
    'Noir의 모든 지갑에서 사용',
    '可用於 Noir 上的所有錢包'
  ],
  benefitAllTransactions: ['Use for all transactions', '모든 거래에 사용', '可用於所有交易'],
  depositNow: ['Deposit Now', '지금 입금', '立即存入'],
  gasBalance: ['Gas Balance', '가스 잔액', 'Gas 餘額'],
  mergeBalance: [
    'Migrate {amount} gas to your main account.',
    '{amount} 가스를 메인 계정으로 이전하세요.',
    '將 {amount} Gas 遷移至主帳戶。'
  ],
  confirmMerge: ['Merge Balance', '잔액 병합', '合併餘額'],
  confirmMergeDetail: [
    'Move this wallet’s Gas Station balance into the main account.',
    '이 지갑의 Gas Station 잔액을 메인 계정으로 옮깁니다.',
    '將此錢包的 Gas Station 餘額轉入主帳戶。'
  ],
  mergingBalance: ['Merging…', '병합 중…', '合併中…'],
  mergeFailed: [
    'Unable to merge this balance. Try again.',
    '이 잔액을 병합할 수 없습니다. 다시 시도하세요.',
    '無法合併此餘額。請再試一次。'
  ],
  mergeFrozen: [
    'Wait for pending Gas Station activity to finish, then merge again.',
    '진행 중인 Gas Station 작업이 끝난 뒤 다시 병합하세요.',
    '請等待進行中的 Gas Station 操作完成後再合併。'
  ],
  mergeDebt: [
    'The merged balance cannot cover the debt. Deposit first.',
    '병합 잔액으로 부채를 상환할 수 없습니다. 먼저 입금하세요.',
    '合併後的餘額不足以抵扣欠款。請先存入。'
  ],
  closeMerge: ['Close balance merge', '잔액 병합 닫기', '關閉餘額合併'],
  historyMergeIn: ['Balance Merge', '잔액 병합', '餘額合併'],
  historyMergeOut: ['Balance Merge', '잔액 병합', '餘額合併'],
  priorityUse: ['Priority use', '우선 사용', '優先使用'],
  aboutPriorityUse: ['About priority use', '우선 사용 안내', '關於優先使用'],
  priorityUseHelp: [
    'When enabled, Gas Station balance will be used first to pay transaction fees instead of native tokens.',
    '사용하면 네이티브 토큰 대신 Gas Station 잔액으로 거래 수수료를 먼저 지불합니다.',
    '啟用後，會優先使用 Gas Station 餘額支付交易手續費，而不是原生代幣。'
  ],
  independentAccount: [
    'This imported account uses a separate Gas Station account.',
    '이 가져온 계정은 별도의 Gas Station 계정을 사용합니다.',
    '此匯入帳戶使用獨立的 Gas Station 帳戶。'
  ],
  lowBalance: [
    'Your gas balance is low (under $1.00). Deposit more to keep transactions running smoothly.',
    '가스 잔액이 부족합니다($1.00 미만). 거래가 원활하도록 더 입금하세요.',
    'Gas 餘額偏低（低於 $1.00）。請再存入一些，以便交易順利進行。'
  ],
  history: ['History', '내역', '紀錄'],
  loadingHistory: ['Loading history', '내역 불러오는 중', '正在載入紀錄'],
  unableToLoadHistory: ['Unable to load history', '내역을 불러올 수 없습니다', '無法載入紀錄'],
  noActivity: ['No activity yet', '아직 활동이 없습니다', '尚無活動'],
  historyGas: ['Gas', 'Gas', 'Gas'],
  loadingMore: ['Loading', '불러오는 중', '載入中'],
  viewOnExplorer: ['View on explorer', '탐색기에서 보기', '在區塊瀏覽器中查看'],
  loadingTransaction: ['Loading transaction', '거래 불러오는 중', '正在載入交易'],
  failedTransaction: ['Failed transaction', '실패한 거래', '失敗的交易'],
  failedTransactionReason: [
    'Failed transaction: {reason}',
    '실패한 거래: {reason}',
    '失敗的交易：{reason}'
  ],
  counterpartyFrom: ['From: {address}', '보내는 주소: {address}', '來自：{address}'],
  counterpartyTo: ['To: {address}', '받는 주소: {address}', '收款：{address}'],
  gasDeposit: ['Gas Deposit', '가스 입금', 'Gas 存入'],
  closeDeposit: ['Close gas deposit', '가스 입금 닫기', '關閉 Gas 存入'],
  estReceive: ['Est. Receive', '예상 수령', '預計收到'],
  loadingDepositQuote: ['Loading deposit quote', '입금 견적 불러오는 중', '正在載入存入報價'],
  switchAccountBeforeDeposit: [
    'Switch to the selected account before depositing.',
    '입금하기 전에 선택한 계정으로 전환하세요.',
    '存入前請先切換至所選帳戶。'
  ],
  preparing: ['Preparing…', '준비 중…', '準備中…'],
  loadingQuote: ['Loading quote…', '견적 불러오는 중…', '正在載入報價…'],
  depositAmountUsd: ['Deposit amount in USD', 'USD 입금 수량', '以美元計的存入數量'],
  depositAmountToken: ['Deposit amount in token', '토큰 입금 수량', '以代幣計的存入數量'],
  selectDepositAsset: ['Select deposit asset', '입금 자산 선택', '選擇存入資產'],
  select: ['Select', '선택', '選擇'],
  switchToTokenAmount: ['Switch to token amount', '토큰 수량으로 전환', '切換為代幣數量'],
  switchToUsdAmount: ['Switch to USD amount', 'USD 수량으로 전환', '切換為美元數量'],
  useMaxBalance: [
    'Use maximum available balance',
    '사용 가능한 최대 잔액 사용',
    '使用最大可用餘額'
  ],
  quickDepositAmounts: ['Quick deposit amounts', '빠른 입금 수량', '快速存入數量'],
  reviewDeposit: ['Review gas deposit', '가스 입금 검토', '檢查 Gas 存入'],
  depositAddress: ['Deposit address', '입금 주소', '存入地址'],
  expected: ['Expected', '예상', '預計'],
  minimum: ['Minimum', '최소', '最低'],
  quoteInvalid: [
    'Quote or transfer is no longer valid. Get a new quote.',
    '견적 또는 전송이 더 이상 유효하지 않습니다. 새 견적을 받으세요.',
    '報價或轉帳已失效。請重新取得報價。'
  ],
  submitting: ['Submitting…', '제출 중…', '提交中…'],
  closeWithdrawal: ['Close gas withdrawal', '가스 출금 닫기', '關閉 Gas 提領'],
  confirmWithdrawal: ['Confirm Withdrawal', '출금 확인', '確認提領'],
  loadingWithdrawalQuote: ['Loading withdrawal quote', '출금 견적 불러오는 중', '正在載入提領報價'],
  manualReview: [
    'This withdrawal requires manual review; balance is not frozen during review.',
    '이 출금은 수동 검토가 필요합니다. 검토 중에는 잔액이 동결되지 않습니다.',
    '此提領需要人工審核；審核期間餘額不會凍結。'
  ],
  withdrawalAsset: ['Withdrawal asset', '출금 자산', '提領資產'],
  chooseWithdrawalToken: [
    'Choose a token to withdraw',
    '출금할 토큰을 선택하세요',
    '請選擇要提領的代幣'
  ],
  withdrawalAmount: [
    'Withdrawal amount in USD including fee',
    '수수료를 포함한 USD 출금 수량',
    '含手續費的美元提領數量'
  ],
  sendTo: ['Send to', '받는 곳', '發送到'],
  withdrawalMemoWarning: [
    'Check the address and network carefully. Transfers cannot be reversed. Memo and tag destinations are not supported.',
    '주소와 네트워크를 다시 확인하세요. 전송은 되돌릴 수 없습니다. 메모와 태그가 필요한 주소는 지원하지 않습니다.',
    '請仔細核對地址與網路。轉帳無法撤回。不支援需要 memo 或 tag 的地址。'
  ],
  selectWithdrawalNetwork: ['Select withdrawal network', '출금 네트워크 선택', '選擇提領網路'],
  retrySameWithdrawal: ['Retry same withdrawal', '같은 출금 다시 시도', '重試同一筆提領'],
  reviewWithdrawal: ['Review gas withdrawal', '가스 출금 검토', '檢查 Gas 提領'],
  amountIncludingFee: ['Amount (including fee)', '수량(수수료 포함)', '數量（含手續費）'],
  receive: ['Receive', '받기', '接收'],
  receiveOnChain: ['{amount} on {chain}', '{chain}에서 {amount}', '在 {chain} 收到 {amount}'],
  tokenOnChain: ['{token} on {chain}', '{chain}의 {token}', '{chain} 上的 {token}'],
  gasFeeSource: ['Gas fee source', '가스 수수료 출처', 'Gas 手續費來源'],
  gasToken: ['Gas Token', '가스 토큰', 'Gas 代幣'],
  gasSpeed: ['Gas speed', '가스 속도', 'Gas 速度'],
  gasOptions: ['Gas options', '가스 옵션', 'Gas 選項'],
  calculating: ['Calculating…', '계산 중…', '計算中…'],
  noStationBalance: [
    'No balance in the Gas Station',
    'Gas Station에 잔액이 없습니다',
    'Gas Station 沒有餘額'
  ],
  insufficientStationBalance: [
    'Insufficient Gas Station balance',
    'Gas Station 잔액 부족',
    'Gas Station 餘額不足'
  ],
  unavailableOnChain: [
    'Gas Station is unavailable on this chain',
    '이 체인에서는 Gas Station을 사용할 수 없습니다',
    '此鏈無法使用 Gas Station'
  ],
  inactiveAccountPayer: [
    'This NEAR account is not active yet. Only Gas Station can pay the network fee.',
    '이 NEAR 계정은 아직 활성화되지 않았습니다. Gas Station으로만 네트워크 수수료를 낼 수 있습니다.',
    '此 NEAR 帳戶尚未啟用，只能由 Gas Station 支付網路費用。'
  ],
  inactiveAccountUnavailable: [
    'This NEAR account is not active yet and Gas Station is unavailable. Receive NEAR to activate it.',
    '이 NEAR 계정은 아직 활성화되지 않았고 Gas Station을 사용할 수 없습니다. NEAR를 받아 활성화하세요.',
    '此 NEAR 帳戶尚未啟用，且 Gas Station 無法使用。請先收取 NEAR 以啟用帳戶。'
  ],
  requestingGas: ['Requesting gas', '가스 요청 중', '正在請求 Gas'],
  sentWaiting: ['Sent, waiting for confirmation', '전송됨, 확인 대기 중', '已送出，等待確認'],
  depositActivity: ['Gas Station Deposit', 'Gas Station 입금', 'Gas Station 存入'],
  depositSubmitted: ['Deposit submitted', '입금이 제출되었습니다', '存入已提交'],
  depositAwaiting: [
    'Your deposit is awaiting confirmation.',
    '입금 확인을 기다리는 중입니다.',
    '您的存入正在等待確認。'
  ],
  chooseDepositToken: [
    'Choose a token to deposit',
    '입금할 토큰을 선택하세요',
    '請選擇要存入的代幣'
  ],
  closeTokenSelection: ['Close token selection', '토큰 선택 닫기', '關閉代幣選擇'],
  loadingTokens: ['Loading tokens…', '토큰 불러오는 중…', '正在載入代幣…'],
  tokensUnavailable: ['Tokens unavailable.', '토큰을 사용할 수 없습니다.', '代幣無法使用。'],
  tokensUnavailableShort: ['Tokens unavailable', '토큰을 사용할 수 없습니다', '代幣無法使用'],
  noTokensAvailable: ['No tokens available', '사용 가능한 토큰이 없습니다', '沒有可用的代幣'],
  balanceUnavailable: [
    'Gas Station balance is unavailable. Return to Home to refresh it.',
    'Gas Station 잔액을 확인할 수 없습니다. 홈으로 돌아가 새로고침하세요.',
    '無法取得 Gas Station 餘額。請返回首頁重新整理。'
  ],
  nativeAndStationInsufficient: [
    '{notice}. Gas Station balance is also insufficient.',
    '{notice}. Gas Station 잔액도 부족합니다.',
    '{notice}。Gas Station 餘額也不足。'
  ],
  insufficientNativeAndStation: [
    'Insufficient {symbol} and Gas Station balance.',
    '{symbol} 및 Gas Station 잔액 부족.',
    '{symbol} 與 Gas Station 餘額不足。'
  ],
  insufficientStation: [
    'Insufficient Gas Station balance.',
    'Gas Station 잔액 부족.',
    'Gas Station 餘額不足。'
  ],
  depositQuoteUnavailable: [
    'Deposit quote unavailable',
    '입금 견적을 확인할 수 없습니다',
    '無法取得存入報價'
  ],
  quoteUnavailable: ['Quote unavailable', '견적을 확인할 수 없습니다', '無法取得報價'],
  withdrawalQuoteUnavailable: [
    'Withdrawal quote unavailable',
    '출금 견적을 확인할 수 없습니다',
    '無法取得提領報價'
  ],
  bindRefundAddress: [
    'Unable to bind this refund address. Verify the active account and try again.',
    '이 환불 주소를 연결할 수 없습니다. 활성 계정을 확인한 뒤 다시 시도하세요.',
    '無法綁定此退款地址。請確認目前帳戶後再試一次。'
  ],
  bindAddress: [
    'Unable to bind this address. Verify the active account and try again.',
    '이 주소를 연결할 수 없습니다. 활성 계정을 확인한 뒤 다시 시도하세요.',
    '無法綁定此地址。請確認目前帳戶後再試一次。'
  ],
  bindNearAccountInactive: [
    'This NEAR account is not active yet. Receive NEAR to activate it, then try again.',
    '이 NEAR 계정은 아직 활성화되지 않았습니다. NEAR를 받아 활성화한 뒤 다시 시도하세요.',
    '此 NEAR 帳戶尚未啟用。請先收取 NEAR 以啟用帳戶，然後再試一次。'
  ],
  bindNearKeyUnavailable: [
    'This wallet has no full-access key for the NEAR account. Add one and try again.',
    '이 지갑에는 해당 NEAR 계정의 전체 액세스 키가 없습니다. 키를 추가한 뒤 다시 시도하세요.',
    '此錢包沒有該 NEAR 帳戶的完整存取金鑰。請新增後再試一次。'
  ],
  bindNearRpcUnavailable: [
    'Unable to reach the NEAR network. Check your connection or RPC settings and try again.',
    'NEAR 네트워크에 연결할 수 없습니다. 연결 또는 RPC 설정을 확인한 뒤 다시 시도하세요.',
    '無法連線至 NEAR 網路。請檢查網路連線或 RPC 設定後再試一次。'
  ],
  bindServiceUnavailable: [
    'Gas Station is temporarily unavailable. Try again later.',
    'Gas Station을 일시적으로 사용할 수 없습니다. 나중에 다시 시도하세요.',
    'Gas Station 暫時無法使用。請稍後再試。'
  ],
  bindServiceRejected: [
    'Gas Station rejected this address binding. Try again or contact support.',
    'Gas Station이 이 주소 연결을 거부했습니다. 다시 시도하거나 지원팀에 문의하세요.',
    'Gas Station 拒絕了此地址綁定。請再試一次或聯絡客服。'
  ],
  prepareDepositFailed: ['Unable to prepare deposit', '입금을 준비할 수 없습니다', '無法準備存入'],
  insufficientZecDepositFee: [
    'Insufficient ZEC balance for the deposit amount and network fee',
    '입금 금액과 네트워크 수수료를 내기에 ZEC 잔액이 부족합니다',
    'ZEC 餘額不足以支付存入金額與網路手續費'
  ],
  insufficientNativeDepositFee: [
    'Insufficient balance for the deposit amount and network fee',
    '입금 금액과 네트워크 수수료를 내기에 잔액이 부족합니다',
    '餘額不足以支付存入金額與網路手續費'
  ],
  awaitingBroadcast: [
    'Transfer is awaiting signing or broadcast. Check your activity before retrying; do not send again.',
    '전송이 서명 또는 브로드캐스트를 기다리고 있습니다. 다시 시도하기 전에 활동을 확인하고 다시 보내지 마세요.',
    '轉帳正在等待簽署或廣播。重試前請先查看活動紀錄，請勿再次發送。'
  ],
  submissionUncertain: [
    'Submission outcome is uncertain. Check activity before sending again.',
    '제출 결과를 확인할 수 없습니다. 다시 보내기 전에 활동을 확인하세요.',
    '提交結果不明。再次發送前請先查看活動紀錄。'
  ],
  walletChangedReport: [
    'Wallet changed; return to this account before reporting',
    '지갑이 변경되었습니다. 보고하기 전에 이 계정으로 돌아가세요.',
    '錢包已變更；回報前請返回此帳戶'
  ],
  addressUnavailable: [
    'Gas Station address is unavailable',
    'Gas Station 주소를 사용할 수 없습니다',
    '無法使用 Gas Station 地址'
  ],
  accountChangedBinding: [
    'Active account changed during binding verification',
    '연결 확인 중 활성 계정이 변경되었습니다',
    '綁定驗證期間目前帳戶已變更'
  ],
  depositAccountChanged: [
    'Gas Station deposit account or source has changed',
    'Gas Station 입금 계정 또는 출처가 변경되었습니다',
    'Gas Station 存入帳戶或來源已變更'
  ],
  depositQuoteInvalid: [
    'Gas Station deposit quote is invalid or expired',
    'Gas Station 입금 견적이 유효하지 않거나 만료되었습니다',
    'Gas Station 存入報價無效或已過期'
  ],
  depositRequestChanged: [
    'Gas Station deposit request has changed',
    'Gas Station 입금 요청이 변경되었습니다',
    'Gas Station 存入請求已變更'
  ],
  depositReviewMismatch: [
    'Gas Station deposit review no longer matches the quote or account',
    'Gas Station 입금 검토가 견적 또는 계정과 더 이상 일치하지 않습니다',
    'Gas Station 存入審核已與報價或帳戶不符'
  ],
  depositRouteUnsupported: [
    'Gas Station deposit route is unsupported',
    '지원되지 않는 Gas Station 입금 경로입니다',
    '不支援此 Gas Station 存入路徑'
  ],
  depositQuoteAssetUnavailable: [
    'Gas Station deposit quote is unavailable for this asset or amount',
    '이 자산 또는 수량으로는 Gas Station 입금 견적을 받을 수 없습니다',
    '此資產或數量無法取得 Gas Station 存入報價'
  ],
  withdrawalQuoteAssetUnavailable: [
    'Gas Station withdrawal quote is unavailable for this asset or amount',
    '이 자산 또는 수량으로는 Gas Station 출금 견적을 받을 수 없습니다',
    '此資產或數量無法取得 Gas Station 提領報價'
  ],
  withdrawalUnknown: [
    'Withdrawal result unknown. Retry the same withdrawal.',
    '출금 결과를 알 수 없습니다. 같은 출금을 다시 시도하세요.',
    '提領結果不明。請重試同一筆提領。'
  ],
  withdrawalUnavailable: ['Withdrawal unavailable', '출금을 사용할 수 없습니다', '無法提領'],
  withdrawalReviewUnavailable: [
    'Withdrawal review is unavailable. Reopen the withdrawal and try again.',
    '출금 검토를 사용할 수 없습니다. 출금을 다시 열고 다시 시도하세요.',
    '無法使用提領審核。請重新開啟提領後再試一次。'
  ],
  verifyBindingsFailed: [
    'Unable to verify bound addresses',
    '연결된 주소를 확인할 수 없습니다',
    '無法驗證已綁定地址'
  ],
  authUnavailable: [
    'Gas Station authentication is unavailable',
    'Gas Station 인증을 사용할 수 없습니다',
    '無法使用 Gas Station 驗證'
  ],
  requestInProgress: [
    'Gas Station request is already in progress',
    'Gas Station 요청이 이미 진행 중입니다',
    'Gas Station 請求已在進行中'
  ],
  newAttemptRequired: [
    'A new Gas Station submission requires a new attempt.',
    '새 Gas Station 제출에는 새 시도가 필요합니다.',
    '新的 Gas Station 提交需要重新嘗試。'
  ],
  newAttemptRequiredShort: [
    'A new Gas Station submission requires a new attempt',
    '새 Gas Station 제출에는 새 시도가 필요합니다',
    '新的 Gas Station 提交需要重新嘗試'
  ],
  gasRequestReleased: [
    'The gas request was not completed and the reserved balance was released.',
    '가스 요청이 완료되지 않아 예약된 잔액이 해제되었습니다.',
    'Gas 請求未完成，已釋放預留餘額。'
  ],
  gasRequestIncomplete: [
    'The gas request was not completed.',
    '가스 요청이 완료되지 않았습니다.',
    'Gas 請求未完成。'
  ],
  bindBeforeGas: [
    'Bind the sending address before requesting Gas.',
    '가스를 요청하기 전에 보내는 주소를 연결하세요.',
    '請求 Gas 前請先綁定發送地址。'
  ],
  gasRequestSignatureInvalid: [
    'The gas request signature is missing or invalid. Try again.',
    '가스 요청 서명이 없거나 유효하지 않습니다. 다시 시도하세요.',
    'Gas 請求簽名缺失或無效。請再試一次。'
  ],
  gasRequestSignatureExpired: [
    'The gas request signature expired. Try again.',
    '가스 요청 서명이 만료되었습니다. 다시 시도하세요.',
    'Gas 請求簽名已過期。請再試一次。'
  ],
  gasAmountOutOfRange: [
    "The required Gas amount is outside this chain's funding limits.",
    '필요한 가스 수량이 이 체인의 자금 한도를 벗어났습니다.',
    '所需 Gas 數量超出此鏈的資金限額。'
  ],
  balanceUnavailableDeposit: [
    'Gas Station balance is unavailable. Deposit to continue.',
    'Gas Station 잔액을 확인할 수 없습니다. 계속하려면 입금하세요.',
    '無法取得 Gas Station 餘額。請先存入後再繼續。'
  ],
  gasPriceUnavailable: [
    'The gas price is unavailable. Try again later.',
    '가스 가격을 확인할 수 없습니다. 나중에 다시 시도하세요.',
    '無法取得 Gas 價格。請稍後再試。'
  ],
  gasRequestFailed: [
    'The gas request could not be submitted. Try again.',
    '가스 요청을 제출할 수 없습니다. 다시 시도하세요.',
    '無法提交 Gas 請求。請再試一次。'
  ],
  quoteRefresh: [
    'The transaction changed. Refresh the Gas Station quote.',
    '거래가 변경되었습니다. Gas Station 견적을 새로고침하세요.',
    '交易已變更。請重新整理 Gas Station 報價。'
  ],
  quoteUnavailableStation: [
    'Gas Station quote unavailable',
    'Gas Station 견적을 확인할 수 없습니다',
    '無法取得 Gas Station 報價'
  ],
  fundingUnavailable: [
    'Gas Station funding is unavailable',
    'Gas Station 자금 지원을 사용할 수 없습니다',
    '無法使用 Gas Station 資金'
  ],
  fundingTaskUnavailable: [
    'Gas Station funding task is unavailable',
    'Gas Station 자금 작업을 사용할 수 없습니다',
    '無法使用 Gas Station 資金任務'
  ],
  signInUnavailable: [
    'Gas Station account sign-in unavailable',
    'Gas Station 계정 로그인을 사용할 수 없습니다',
    '無法登入 Gas Station 帳戶'
  ],
  walletChangedSignIn: [
    'Wallet changed during Gas Station account sign-in',
    'Gas Station 계정 로그인 중 지갑이 변경되었습니다',
    'Gas Station 帳戶登入期間錢包已變更'
  ],
  invalidWithdrawalAmount: ['Invalid withdrawal amount', '유효하지 않은 출금 수량', '提領數量無效'],
  invalidWithdrawalIntent: ['Invalid withdrawal intent', '유효하지 않은 출금 요청', '提領請求無效'],
  invalidWithdrawalRecipient: [
    'Invalid withdrawal recipient',
    '유효하지 않은 출금 수신자',
    '提領收款人無效'
  ],
  accountChangedWithdrawal: [
    'Active account changed during withdrawal',
    '출금 중 활성 계정이 변경되었습니다',
    '提領期間目前帳戶已變更'
  ],
  withdrawalAddressMismatch: [
    'Withdrawal address does not belong to the active account',
    '출금 주소가 활성 계정에 속하지 않습니다',
    '提領地址不屬於目前帳戶'
  ],
  withdrawalDestinationUnavailable: [
    'Withdrawal destination or asset unavailable',
    '출금 대상 또는 자산을 사용할 수 없습니다',
    '無法使用提領目的地或資產'
  ],
  insufficientAvailableBalance: [
    'Insufficient available Gas Station balance',
    '사용 가능한 Gas Station 잔액이 부족합니다',
    '可用的 Gas Station 餘額不足'
  ],
  tooManyPendingWithdrawals: [
    'Too many pending withdrawals',
    '대기 중인 출금이 너무 많습니다',
    '待處理的提領過多'
  ],
  activeAccountUnavailable: [
    'Active account unavailable',
    '활성 계정을 사용할 수 없습니다',
    '無法使用目前帳戶'
  ],
  signingAccountRequired: [
    'Gas Station signing account required',
    'Gas Station 서명 계정이 필요합니다',
    '需要 Gas Station 簽署帳戶'
  ],
  finishPendingWithdrawal: [
    'Finish the pending withdrawal first',
    '먼저 대기 중인 출금을 완료하세요',
    '請先完成待處理的提領'
  ],
  reviewPreviousWithdrawal: [
    'Review the previous withdrawal first',
    '먼저 이전 출금을 검토하세요',
    '請先審核上一筆提領'
  ],
  anotherWithdrawalPending: [
    'Another withdrawal is awaiting confirmation',
    '다른 출금이 확인을 기다리고 있습니다',
    '另一筆提領正在等待確認'
  ],
  invalidWithdrawalAction: ['Invalid withdrawal action', '유효하지 않은 출금 작업', '提領操作無效'],
  withdrawalReviewExpired: [
    'Withdrawal review expired',
    '출금 검토가 만료되었습니다',
    '提領審核已過期'
  ],
  signingAccountRequiredBinding: [
    'Gas Station signing account required for address binding',
    '주소 연결에는 Gas Station 서명 계정이 필요합니다',
    '綁定地址需要 Gas Station 簽署帳戶'
  ],
  importedAccountCannotBind: [
    'Imported account cannot bind this address family',
    '가져온 계정은 이 주소 계열을 연결할 수 없습니다',
    '匯入帳戶無法綁定此地址類型'
  ],
  refundAddressEvmMismatch: [
    'Refund address does not belong to active EVM account',
    '환불 주소가 활성 EVM 계정에 속하지 않습니다',
    '退款地址不屬於目前的 EVM 帳戶'
  ],
  refundAddressSolanaMismatch: [
    'Refund address does not belong to active Solana account',
    '환불 주소가 활성 Solana 계정에 속하지 않습니다',
    '退款地址不屬於目前的 Solana 帳戶'
  ],
  solanaBindingSignatureUnavailable: [
    'Solana address binding signature unavailable',
    'Solana 주소 연결 서명을 사용할 수 없습니다',
    '無法使用 Solana 地址綁定簽名'
  ],
  wrongSolanaBindingSigner: [
    'Wrong Solana binding signer',
    '잘못된 Solana 연결 서명자',
    'Solana 綁定簽署者錯誤'
  ],
  nearBindingDomain: [
    'NEAR address binding requires the configured 1Click wallet domain',
    'NEAR 주소 연결에는 구성된 1Click 지갑 도메인이 필요합니다',
    'NEAR 地址綁定需要已設定的 1Click 錢包網域'
  ],
  bindingUnavailable: [
    'Address binding unavailable',
    '주소 연결을 사용할 수 없습니다',
    '無法綁定地址'
  ],
  activeAccountChanged: ['Active account changed', '활성 계정이 변경되었습니다', '目前帳戶已變更'],
  accountChangedDuringBinding: [
    'Active account changed during binding',
    '연결 중 활성 계정이 변경되었습니다',
    '綁定期間目前帳戶已變更'
  ],
  bindingUnverified: [
    'Address binding could not be verified',
    '주소 연결을 확인할 수 없습니다',
    '無法驗證地址綁定'
  ],
  accountChangedSigning: [
    'Active account changed during Gas Station signing',
    'Gas Station 서명 중 활성 계정이 변경되었습니다',
    'Gas Station 簽署期間目前帳戶已變更'
  ],
  evmSignatureUnavailable: [
    'EVM Gas Station signature unavailable',
    'EVM Gas Station 서명을 사용할 수 없습니다',
    '無法使用 EVM Gas Station 簽名'
  ],
  wrongEvmSigner: [
    'Wrong EVM Gas Station signer',
    '잘못된 EVM Gas Station 서명자',
    'EVM Gas Station 簽署者錯誤'
  ],
  identityUnavailable: [
    'Noir identity credential is unavailable',
    'Noir 신원 자격 증명을 사용할 수 없습니다',
    '無法使用 Noir 身分憑證'
  ],
  signingAccountUnavailable: [
    'Gas Station signing account unavailable',
    'Gas Station 서명 계정을 사용할 수 없습니다',
    '無法使用 Gas Station 簽署帳戶'
  ],
  evmAddressUnavailable: [
    'EVM Gas Station address unavailable',
    'EVM Gas Station 주소를 사용할 수 없습니다',
    '無法使用 EVM Gas Station 地址'
  ],
  walletUnavailable: [
    'Noir Wallet is unavailable',
    'Noir Wallet을 사용할 수 없습니다',
    '無法使用 Noir Wallet'
  ],
  walletLocked: ['Wallet is locked', '지갑이 잠겨 있습니다', '錢包已鎖定'],
  fundingRequestInvalid: [
    'Gas Station funding request is invalid',
    '유효하지 않은 Gas Station 자금 요청입니다',
    'Gas Station 資金請求無效'
  ],
  invalidNativeAmount: [
    'Invalid native asset amount',
    '유효하지 않은 네이티브 자산 수량',
    '原生資產數量無效'
  ],
  insufficientPrincipal: [
    'Insufficient native balance for transaction principal',
    '거래 원금을 위한 네이티브 잔액이 부족합니다',
    '原生餘額不足以支付交易本金'
  ],
  httpsOriginRequired: [
    'Account authentication requires an HTTPS origin',
    '계정 인증에는 HTTPS 출처가 필요합니다',
    '帳戶驗證需要 HTTPS 來源'
  ],
  authFailed: ['Account authentication failed', '계정 인증에 실패했습니다', '帳戶驗證失敗'],
  invalidAuthResponse: [
    'Invalid account authentication response',
    '유효하지 않은 계정 인증 응답',
    '帳戶驗證回應無效'
  ]
} as const satisfies MessageCatalog
