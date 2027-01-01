import type { MessageCatalog } from '../translator'

export const dappMessages = {
  connections: ['DApps Connection', '디앱 연결', 'DApp 連線'],
  currentConnection: ['Current dApp connection', '현재 디앱 연결', '目前的 DApp 連線'],
  loadingConnections: [
    'Loading connected dApps',
    '연결된 디앱 불러오는 중',
    '正在載入已連線的 DApp'
  ],
  loadConnectionsFailed: [
    'Unable to load connected dApps',
    '연결된 디앱을 불러올 수 없습니다',
    '無法載入已連線的 DApp'
  ],
  noConnections: ['No connected dApps', '연결된 디앱이 없습니다', '沒有已連線的 DApp'],
  staleConnections: [
    'Connection list may be out of date',
    '연결 목록이 최신 상태가 아닐 수 있습니다',
    '連線清單可能尚未更新'
  ],
  disconnect: ['Disconnect {name}', '{name} 연결 해제', '中斷與 {name} 的連線'],
  disconnectAll: ['Disconnect all', '모두 연결 해제', '中斷所有連線'],
  disconnectAllTitle: [
    'Disconnect all dApps?',
    '모든 디앱의 연결을 해제할까요?',
    '要中斷所有 DApp 的連線嗎？'
  ],
  disconnectAllMessage: [
    'You’ll need to reconnect these sites to use them with Noir Wallet again.',
    '이 사이트에서 Noir Wallet을 다시 사용하려면 다시 연결해야 합니다.',
    '若要再次在這些網站使用 Noir Wallet，您需要重新連線。'
  ],
  disconnectFailed: [
    'Unable to disconnect dApp',
    '디앱 연결을 해제할 수 없습니다',
    '無法中斷 DApp 連線'
  ],
  viewPermissions: ['View {name} permissions', '{name} 권한 보기', '查看 {name} 的權限'],
  showPermissions: ['View permissions', '권한 보기', '查看權限'],
  hidePermissions: ['Hide permissions', '권한 숨기기', '隱藏權限'],
  authorizedNetworks: ['Authorized networks', '승인된 네트워크', '已授權的網路'],
  explore: ['Explore', '탐색', '探索'],
  list: ['DApps', '디앱', 'DApps'],
  loadingList: ['Loading DApps', '디앱 불러오는 중', '正在載入 DApps'],
  listUnavailable: ['DApps unavailable', '디앱 목록을 불러올 수 없습니다', '無法載入 DApps 清單'],
  open: ['Open {name} {category}', '{name} {category} 열기', '開啟 {name} {category}'],
  connected: ['Connected', '연결됨', '已連線'],
  notConnected: ['Not connected', '연결 안 됨', '未連線'],
  connect: ['Connect', '연결', '連線'],
  site: ['Site', '사이트', '網站'],
  embeddedBy: ['Embedded by {host}', '삽입한 사이트: {host}', '嵌入網站：{host}'],
  connection: ['Connection', '연결', '連線'],
  taskConnection: [
    'Connecting lets this site start tasks for this account, each with new task addresses funded from Shield. Funding a task, letting the site trade with it and exporting its keys each need your approval in Noir Wallet.',
    '연결하면 이 사이트가 이 계정에서 작업을 시작할 수 있습니다. 각 작업에는 Shield에서 자금을 받는 새 작업 주소가 사용됩니다. 작업에 자금을 보내거나, 사이트가 해당 자금으로 거래하도록 허용하거나, 작업 키를 내보내려면 각각 Noir Wallet에서 승인해야 합니다.',
    '連線後，此網站可為這個帳戶啟動任務。每項任務都會使用新的任務地址，資金來自 Shield。為任務提供資金、允許網站使用任務資金交易，以及匯出任務私鑰，都需要您在 Noir Wallet 中分別核准。'
  ],
  invalidConnection: [
    'This connection request is invalid. Ask the site to try again.',
    '잘못된 연결 요청입니다. 사이트에서 다시 요청하세요.',
    '此連線請求無效，請讓網站重新發起請求。'
  ],
  approvalUnavailable: [
    'Approval request is unavailable',
    '승인 요청을 불러올 수 없습니다',
    '無法取得核准請求'
  ],
  gasReadyRetry: [
    'Gas arrived but the transaction was not submitted. Try again.',
    'Gas가 도착했지만 트랜잭션이 제출되지 않았습니다. 다시 시도하세요.',
    'Gas 已到帳，但交易尚未提交，請再試一次。'
  ],
  reviewUpdatedConfirmAgain: [
    'The review was updated. Confirm it again.',
    '審核內容已更新，請再次確認。',
    '审核内容已更新，请再次确认。'
  ],
  gasInsufficientAfterFunding: [
    'The current fee is higher than the gas that arrived. Lower the fee, or reject and try again from the dApp.',
    '현재 수수료가 도착한 Gas보다 높습니다. 수수료를 낮추거나 거부 후 dApp에서 다시 시도하세요.',
    '目前手續費高於已到帳的 Gas。請降低手續費，或拒絕後從 dApp 重新發起。'
  ],
  rejectKeepsGas: [
    'Rejecting only cancels the transaction; the requested gas is still sent to your address.',
    '거부하면 트랜잭션만 취소되며, 요청된 Gas는 여전히 주소로 전송됩니다.',
    '拒絕只會取消交易，已請求的 Gas 仍會發送到你的地址。'
  ],
  feeCoversBatch: [
    'The fee covers all {count} transactions in this request',
    '이 수수료는 요청의 {count}개 트랜잭션 모두를 포함합니다',
    '費用包含本次請求的 {count} 筆交易'
  ],
  gasArrived: [
    'Gas has arrived. Confirm to continue this transaction.',
    'Gas가 도착했습니다. 이 트랜잭션을 계속하려면 확인하세요.',
    'Gas 已到帳，確認後繼續本次交易。'
  ],
  feeEstimateFailed: ['Fee estimation failed', '수수료를 추정하지 못했습니다', '無法預估手續費'],
  feePreviewUnavailable: [
    'Fee preview is unavailable',
    '수수료 미리보기를 사용할 수 없습니다',
    '無法預覽手續費'
  ],
  invalidFeePreview: [
    'Invalid fee preview',
    '수수료 미리보기 정보가 올바르지 않습니다',
    '手續費預覽資料無效'
  ],
  invalidFeeReview: [
    'The wallet returned an invalid fee review',
    '지갑에서 잘못된 수수료 검토 정보를 반환했습니다',
    '錢包傳回的手續費檢閱資料無效'
  ],
  invalidCapReview: [
    'Could not verify the spending cap.',
    '지출 한도를 확인할 수 없습니다.',
    '無法驗證支出上限。'
  ],
  invalidTransferReview: [
    'Could not verify the transfer details.',
    '이체 정보를 확인할 수 없습니다.',
    '無法驗證轉帳詳情。'
  ],
  updateRouteFailed: [
    'The transfer route could not be updated',
    '이체 경로를 업데이트하지 못했습니다',
    '無法更新轉帳路徑'
  ],
  connectFailed: [
    'Unable to connect this account',
    '이 계정을 연결할 수 없습니다',
    '無法連線至此帳戶'
  ],
  address: ['DApp address', '디앱 주소', 'DApp 地址'],
  addressMode: ['DApp address: {mode}', '디앱 주소: {mode}', 'DApp 地址：{mode}'],
  siteNetwork: ['Site network', '사이트 네트워크', '網站網路'],
  switchSiteNetwork: ['Switch site network', '사이트 네트워크 전환', '切換網站網路'],
  switchCurrentNetwork: [
    'Switch site network: {network}',
    '사이트 네트워크 전환: {network}',
    '切換網站網路：{network}'
  ],
  loadNetworksFailed: ['Unable to load networks', '네트워크를 불러올 수 없습니다', '無法載入網路'],
  switchFailed: ['Unable to switch network', '네트워크를 전환할 수 없습니다', '無法切換網路'],
  chooseWallet: ['Choose EVM Wallet', 'EVM 지갑 선택', '選擇 EVM 錢包'],
  loadingWallets: ['Loading wallets...', '지갑 불러오는 중…', '正在載入錢包…'],
  walletRequestUnavailable: [
    'This wallet request is no longer available',
    '이 지갑 요청은 더 이상 유효하지 않습니다',
    '此錢包請求已失效'
  ],
  loadWalletsFailed: [
    'Could not load available wallets',
    '사용 가능한 지갑을 불러오지 못했습니다',
    '無法載入可用的錢包'
  ],
  walletChoiceFailed: [
    'Could not send your wallet choice',
    '지갑 선택 결과를 전송하지 못했습니다',
    '無法傳送錢包選擇結果'
  ],
  walletChoiceSent: ['Wallet choice sent', '지갑 선택 결과 전송 완료', '已傳送錢包選擇結果'],
  connectTo: ['Connect to', '연결할 사이트', '連線至'],
  favicon: ['{domain} favicon', '{domain} 사이트 아이콘', '{domain} 網站圖示'],
  permissions: ['Permissions', '권한', '權限'],
  viewBalances: [
    'View selected addresses and balances.',
    '선택한 주소와 잔액을 볼 수 있습니다.',
    '查看所選地址和餘額。'
  ],
  approvalRequired: [
    'Transactions and signatures still require your approval.',
    '거래와 서명에는 여전히 회원님의 승인이 필요합니다.',
    '交易和簽章仍需您核准。'
  ],
  accountsSelected: ['{count} accounts selected', '계정 {count}개 선택됨', '已選擇 {count} 個帳戶'],
  connectAccount: ['Connect {account}', '{account} 연결', '連線至 {account}'],
  viewNetworks: ['View {account} networks', '{account} 네트워크 보기', '查看 {account} 的網路'],
  current: ['Current', '현재 계정', '目前帳戶'],
  oneNetwork: ['{count} network', '네트워크 {count}개', '{count} 個網路'],
  networks: ['{count} networks', '네트워크 {count}개', '{count} 個網路'],
  partialAccess: ['Partial access', '일부 권한', '部分權限'],
  accountNetwork: ['{network} for {account}', '{account}의 {network}', '{account} 的 {network}'],
  context: ['Request context', '요청 정보', '請求資訊'],
  networkIcon: ['{network} network icon', '{network} 네트워크 아이콘', '{network} 網路圖示'],
  currencySymbol: ['Currency symbol', '통화 기호', '貨幣符號'],
  rpcUrl: ['RPC URL', 'RPC 주소', 'RPC 網址'],
  explorer: ['Block explorer', '블록 탐색기', '區塊瀏覽器'],
  enableAndConnect: ['Enable EVM & Connect', 'EVM 활성화 및 연결', '啟用 EVM 並連線'],
  selectedAccount: ['{count} selected account', '계정 {count}개 선택됨', '已選擇 {count} 個帳戶'],
  selectedAccounts: ['{count} selected accounts', '계정 {count}개 선택됨', '已選擇 {count} 個帳戶'],
  selectedEvmAccount: [
    '{count} selected EVM account',
    'EVM 계정 {count}개 선택됨',
    '已選擇 {count} 個 EVM 帳戶'
  ],
  selectedEvmAccounts: [
    '{count} selected EVM accounts',
    'EVM 계정 {count}개 선택됨',
    '已選擇 {count} 個 EVM 帳戶'
  ],
  connectedAccount: ['Connected Account', '연결된 계정', '已連線的帳戶'],
  editAccounts: ['Edit accounts', '계정 편집', '編輯帳戶'],
  noAccounts: [
    'No accounts selected. Tap "Edit accounts" to choose.',
    '선택한 계정이 없습니다. ‘계정 편집’을 눌러 선택하세요.',
    '尚未選擇帳戶。請點選「編輯帳戶」來選擇。'
  ],
  deselectOptional: ['Deselect optional', '선택 항목 해제', '取消勾選非必要項目'],
  deselectAll: ['Deselect all', '전체 선택 해제', '取消全選'],
  selectAll: ['Select all', '전체 선택', '全選'],
  privacyNotice: ['Privacy notice:', '개인정보 보호 안내:', '隱私提醒：'],
  linkAccounts: [
    'This site will see the addresses and balances of every selected account and can link them together.',
    '이 사이트는 선택한 모든 계정의 주소와 잔액을 볼 수 있으며 계정 간의 연관성을 파악할 수 있습니다.',
    '此網站將能查看所有已選帳戶的地址和餘額，並可將這些帳戶相互關聯。'
  ],
  addNetwork: ['Add network', '네트워크 추가', '新增網路'],
  addAndSwitch: ['Add & Switch', '추가 및 전환', '新增並切換'],
  connectAndSwitch: ['Connect & Switch', '연결 및 전환', '連線並切換'],
  switchNetwork: ['Switch network', '네트워크 전환', '切換網路'],
  confirmSwitchNetwork: ['Switch Network', '네트워크 전환', '切換網路'],
  unknownNetwork: ['Unknown network', '알 수 없는 네트워크', '未知網路'],
  invalidNetwork: [
    'The network details are invalid.',
    '네트워크 정보가 올바르지 않습니다.',
    '網路資訊無效。'
  ],
  reject: ['Reject', '거절', '拒絕'],
  invalidRequest: ['Invalid request', '잘못된 요청', '無效的請求'],
  readModeFailed: [
    'Unable to load account mode',
    '계정 모드를 불러올 수 없습니다',
    '無法載入帳戶模式'
  ],
  decisionFailed: [
    'Could not confirm the request. Check its status before trying again.',
    '요청을 확인하지 못했습니다. 다시 시도하기 전에 상태를 확인하세요.',
    '無法確認請求，請先檢查狀態再重試。'
  ],
  rejectionFailed: [
    'Could not send your rejection. Close this window and check the site.',
    '거절을 전달하지 못했습니다. 이 창을 닫고 사이트에서 확인하세요.',
    '無法送出拒絕決定，請關閉此視窗並回到網站確認。'
  ],
  loadApprovalFailed: [
    'Unable to load this approval request.',
    '이 승인 요청을 불러올 수 없습니다.',
    '無法載入此核准請求。'
  ],
  requestIncomplete: ['Request not completed', '요청 미완료', '請求未完成'],
  loadingApproval: ['Loading approval request', '승인 요청 불러오는 중', '正在載入核准請求'],
  reviewRequest: ['Review request', '요청 검토', '檢閱請求'],
  unknownRequest: ['Unknown request type', '알 수 없는 요청 유형', '未知的請求類型'],
  signMessage: ['Sign message', '메시지 서명', '簽署訊息'],
  message: ['Message', '메시지', '訊息'],
  copyMessage: ['Copy message', '메시지 복사', '複製訊息'],
  reviewTransaction: ['Review transaction', '거래 검토', '檢閱交易'],
  reviewFailed: [
    'Unable to review signing request',
    '서명 요청을 검토할 수 없습니다',
    '無法檢閱簽署請求'
  ],
  invalidSummary: [
    'The request did not include a valid, immutable signing summary.',
    '요청에 유효하고 변경할 수 없는 서명 요약이 포함되어 있지 않습니다.',
    '請求未包含有效且不可變更的簽署摘要。'
  ],
  invalidBitcoinSummary: [
    'The request did not include a valid, immutable Bitcoin signing summary.',
    '요청에 유효하고 변경할 수 없는 Bitcoin 서명 요약이 포함되어 있지 않습니다.',
    '請求未包含有效且不可變更的 Bitcoin 簽署摘要。'
  ],
  transaction: ['Transaction', '거래', '交易'],
  fundingSource: ['Funding source', '자금 출처', '資金來源'],
  transparentRisk: [
    'Spending transparent funds reveals and may link the selected transparent UTXOs on-chain.',
    '투명 자금을 사용하면 선택한 투명 UTXO가 체인에 공개되며 서로 연결될 수 있습니다.',
    '使用透明資金會在鏈上公開所選的透明 UTXO，並可能使其相互關聯。'
  ],
  destination: ['Destination', '목적지', '目的地'],
  shieldedPool: ['Shielded pool', '보호 풀', '隱私資金池'],
  origin: ['Origin', '요청 출처', '來源'],
  viewingKey: ['Zcash viewing key', 'Zcash 조회 키', 'Zcash 檢視金鑰'],
  shareKey: ['Share viewing key', '조회 키 공유', '分享檢視金鑰'],
  shareKeyTitle: ['Share your viewing key?', '조회 키를 공유할까요?', '要分享您的檢視金鑰嗎？'],
  shareKeyWarning: [
    'This site can see past and future shielded transactions, amounts, and readable memos for this account. It can keep using the key after you disconnect.',
    '이 사이트는 이 계정의 과거와 향후 보호 거래, 금액 및 읽을 수 있는 메모를 볼 수 있습니다. 연결을 해제한 후에도 이 키를 계속 사용할 수 있습니다.',
    '此網站可查看此帳戶過去和未來的隱私交易、金額及可讀取的備註。即使您中斷連線，網站仍可繼續使用此金鑰。'
  ],
  acknowledgeRisk: [
    'I understand the privacy risk.',
    '개인정보 보호 위험을 이해했습니다.',
    '我瞭解此隱私風險。'
  ],
  viewingKeyNotice: [
    'This site can use the viewing key to see past and future shielded transactions for this account, including amounts and readable memos, even after you disconnect.',
    '연결을 해제한 후에도 이 사이트는 조회 키로 이 계정의 과거와 향후 보호 거래를 볼 수 있으며, 금액과 읽을 수 있는 메모도 확인할 수 있습니다.',
    '即使您中斷連線，此網站仍可使用檢視金鑰查看此帳戶過去和未來的隱私交易，包括金額及可讀取的備註。'
  ],
  shareKeyFailed: [
    'Could not share the Zcash viewing key. Ask the site to try again.',
    'Zcash 조회 키를 공유하지 못했습니다. 사이트에 다시 시도하도록 요청하세요.',
    '無法分享 Zcash 檢視金鑰。請要求網站重試。'
  ],
  transferPrivacy: ['Transfer privacy', '전송 프라이버시', '轉帳隱私'],
  publicLink: [
    'This transfer is public and links your Incognito address to the recipient.',
    '이 전송은 공개되며 Incognito 주소와 받는 사람의 연관성이 드러납니다.',
    '這筆轉帳是公開的，會將您的 Incognito 地址與收款人關聯起來。'
  ],
  confidentialTransfer: ['Confidential transfer', 'Confidential 전송', 'Confidential 轉帳'],
  totalSent: ['Total sent', '총 전송액', '發送總額'],
  privateReviewUnavailable: [
    'The private transfer review is unavailable.',
    '비공개 전송 내역을 검토할 수 없습니다.',
    '無法檢閱私密轉帳。'
  ],
  privateQuoteExpired: [
    'The private transfer quote expired.',
    '비공개 전송 견적이 만료되었습니다.',
    '私密轉帳報價已過期。'
  ],
  confidentialRoute: [
    'Confidential → Intents → Recipient',
    'Confidential → Intents → 받는 사람',
    'Confidential → Intents → 收款人'
  ],
  minimumReceived: ['Minimum received', '최소 수령액', '最低收款金額'],
  exactApproval: [
    'This request includes an exact Token spending approval.',
    '이 요청에는 지정된 수량만큼의 토큰 사용 승인이 포함됩니다.',
    '此請求包含指定數量的代幣支出授權。'
  ],
  confidentialInvalid: [
    'The Confidential transfer request is invalid or expired.',
    'Confidential 전송 요청이 유효하지 않거나 만료되었습니다.',
    'Confidential 轉帳請求無效或已過期。'
  ],
  signingReview: ['Signing request review', '서명 요청 검토', '檢閱簽署請求'],
  signingContext: ['Signing context', '서명 정보', '簽署資訊'],
  signingBlocked: ['Signing blocked', '서명 차단됨', '已封鎖簽署'],
  signingWarnings: ['Signing warnings', '서명 경고', '簽署警告'],
  confirmAnyway: ['Confirm anyway', '그래도 확인', '仍要確認'],
  signAuthorization: ['Sign authorization', '승인 서명', '簽署授權'],
  blocked: ['Blocked', '차단됨', '已封鎖'],
  extraReview: ['Extra review required', '추가 검토 필요', '需要進一步檢閱'],
  decoded: ['Decoded request', '디코딩된 요청', '已解碼的請求'],
  advanced: ['Advanced', '고급', '進階'],
  details: ['Request details', '요청 세부 정보', '請求詳情'],
  requestFrom: ['Request from', '요청 출처', '請求來源'],
  capRequest: ['Spending cap request', '사용 한도 요청', '支出上限請求'],
  sending: ['Sending', '전송', '發送'],
  transactionRequest: ['Transaction request', '거래 요청', '交易請求'],
  signatureRequest: ['Signature request', '서명 요청', '簽署請求'],
  spendingCap: ['Spending cap', '사용 한도', '支出上限'],
  editCap: ['Edit spending cap', '사용 한도 편집', '編輯支出上限'],
  enterCap: ['Enter a spending cap.', '사용 한도를 입력하세요.', '請輸入支出上限。'],
  capDescription: [
    'Enter the amount this site may spend.',
    '이 사이트가 사용할 수 있는 수량을 입력하세요.',
    '請輸入允許此網站使用的數量。'
  ],
  capUpdateFailed: [
    'The spending cap could not be updated.',
    '사용 한도를 업데이트하지 못했습니다.',
    '無法更新支出上限。'
  ],
  unlimited: ['Unlimited', '무제한', '無上限'],
  useSuggestion: ['Use site suggestion', '사이트 제안 사용', '使用網站建議值'],
  spender: ['Spender', '사용 권한자', '支出方'],
  interactingWith: ['Interacting with', '상호작용 대상', '互動對象'],
  method: ['Method', '메서드', '方法'],
  data: ['Data', '데이터', '資料'],
  copyCalldata: ['Copy calldata', '호출 데이터 복사', '複製呼叫資料'],
  function: ['Function', '함수', '函式'],
  value: ['Value', '값', '數值'],
  none: ['None', '없음', '無'],
  authorizedTokens: ['Authorized tokens', '승인된 토큰', '已授權的代幣'],
  maxTransferable: ['Maximum transferable', '최대 전송 가능 수량', '可轉帳數量上限'],
  unknownToken: ['Unknown token', '알 수 없는 토큰', '未知代幣'],
  rawTokenAmount: [
    'Unknown token · raw amount',
    '알 수 없는 토큰 · 원시 수량',
    '未知代幣 · 原始數量'
  ],
  authorizationExpiry: ['Authorization expiry', '승인 만료 시각', '授權到期時間'],
  authorizationDetails: ['Authorization details', '승인 세부 정보', '授權詳情'],
  authorizedSpender: ['Authorized spender', '사용 권한을 받은 대상', '獲授權的支出方'],
  signatureDeadline: ['Signature submit by', '서명 제출 기한', '簽章提交期限'],
  recipientUnspecified: ['Not specified in signature', '서명에 지정되지 않음', '簽章中未指定'],
  signingAccount: ['Signing account', '서명 계정', '簽署帳戶'],
  sendFromShield: ['Send from Shield', 'Shield에서 전송', '從 Shield 發送'],
  receiveIntoShield: ['Receive into Shield', 'Shield로 받기', '收款至 Shield'],
  createMcaAccount: ['Create MCA account', 'MCA 계정 만들기', '建立 MCA 帳戶'],
  createMcaAccountSummary: [
    'Create a cross-chain account for this four.meme receiving address.',
    '이 four.meme 수신 주소에 대한 크로스체인 계정을 만드세요.',
    '為此 four.meme 收款地址建立跨鏈帳戶。'
  ],
  reviewMcaAccount: [
    'Review this MCA account setup.',
    'MCA 계정 설정을 확인하세요.',
    '請檢閱此 MCA 帳戶設定。'
  ],
  mcaReceivingAddress: ['Receiving address', '수신 주소', '收款地址'],
  mcaSetupFee: ['Account setup fee', '계정 설정 수수료', '帳戶設定費'],
  mcaPayerAccount: ['Paid from main account', '기본 계정에서 결제', '由主帳戶支付'],
  invalidMcaAccount: [
    'The MCA account setup request is invalid or expired.',
    'MCA 계정 설정 요청이 잘못되었거나 만료되었습니다.',
    'MCA 帳戶設定請求無效或已過期。'
  ],
  transferSummary: [
    '{amount} {symbol} to {address} on {network}',
    '{network}에서 {address} 주소로 {amount} {symbol} 전송',
    '在 {network} 上發送 {amount} {symbol} 至 {address}'
  ],
  receiveSummary: [
    '{amount} {symbol} on {network}',
    '{network}에서 {amount} {symbol} 받기',
    '在 {network} 上接收 {amount} {symbol}'
  ],
  tokenNetwork: ['{symbol} on {network}', '{network}의 {symbol}', '{network} 上的 {symbol}'],
  reviewTransfer: ['Review this transfer.', '전송 내역을 검토하세요.', '請檢閱這筆轉帳。'],
  reviewReceive: ['Review this receive.', '수령 내역을 검토하세요.', '請檢閱這筆收款。'],
  privacyLayer: ['Privacy layer', '프라이버시 계층', '隱私層'],
  privacyMode: ['Privacy Mode', '프라이버시 모드', '隱私模式'],
  gasSource: ['Gas source', '가스 출처', 'Gas 來源'],
  requestedBy: ['Requested by', '요청자', '請求來源'],
  estimatedTime: ['Est. time', '예상 시간', '預估時間'],
  invalidShieldTransfer: [
    'The Shield transfer request is invalid or expired.',
    'Shield 전송 요청이 유효하지 않거나 만료되었습니다.',
    'Shield 轉帳請求無效或已過期。'
  ],
  invalidShieldReceive: [
    'The Shield receive request is invalid or expired.',
    'Shield 수령 요청이 유효하지 않거나 만료되었습니다.',
    'Shield 收款請求無效或已過期。'
  ],
  fundGas: ['Fund gas', '가스비 충전', '補充 Gas 費'],
  fundIncognito: ['Fund Incognito Gas', 'Incognito 가스비 충전', '補充 Incognito Gas 費'],
  gasAdded: ['Incognito Gas added', 'Incognito 가스비 충전 완료', '已補充 Incognito Gas 費'],
  gasUnavailable: [
    'Gas funding details are unavailable. Reject this request and try again.',
    '가스비 충전 정보를 확인할 수 없습니다. 이 요청을 거절하고 다시 시도하세요.',
    '無法取得 Gas 費補充資訊。請拒絕此請求後再試一次。'
  ],
  gasAccountFailed: [
    'Unable to load the funding account.',
    '출금 계정을 불러올 수 없습니다.',
    '無法載入出資帳戶。'
  ],
  gasCheckFailed: [
    'Unable to check gas funding.',
    '가스비 충전 상태를 확인할 수 없습니다.',
    '無法檢查 Gas 費補充狀態。'
  ],
  currentGas: ['Current Gas', '현재 가스비 잔액', '目前 Gas 餘額'],
  maximumGas: ['Maximum Gas', '최대 가스비', '最高 Gas 費'],
  publicBalance: ['Public balance', '공개 잔액', '公開餘額'],
  minimum: ['Minimum', '최소 금액', '最低金額'],
  suggested: ['Suggested', '권장 금액', '建議金額']
} as const satisfies MessageCatalog
