import type { MessageCatalog } from '../translator'

export const swapMessages = {
  mode: ['Swap mode', '스왑 모드', '兌換模式'],
  publicMode: ['Swap(Public)', '스왑(공개)', '兌換（公開）'],
  incognitoMode: ['Swap(Incognito)', '스왑(Incognito)', '兌換（Incognito）'],
  privateMode: ['Private swap', '비공개 스왑', '私密兌換'],
  settings: ['Swap settings', '스왑 설정', '兌換設定'],
  settingsTitle: ['Swap Settings', '스왑 설정', '兌換設定'],
  shieldSettings: ['Shield settings', 'Shield 설정', 'Shield 設定'],
  shieldSettingsTitle: ['Shield Settings', 'Shield 설정', 'Shield 設定'],
  requestMode: ['Request mode', '견적 요청 방식', '報價請求模式'],
  bestPriceTitle: ['Best Price', '최적가', '最佳價格'],
  bestPrice: ['Best price', '최적가', '最佳價格'],
  waitForQuote: [
    'Wait longer for a better quote',
    '더 나은 견적을 위해 조금 더 기다립니다',
    '多等一會以取得更好的報價'
  ],
  fasterQuote: ['Faster quote response', '더 빠르게 견적을 받습니다', '更快取得報價'],
  slippage: ['Slippage', '슬리피지', '滑價'],
  slippageTolerance: ['Slippage tolerance', '허용 슬리피지', '滑價容許度'],
  invalidSlippage: [
    'Enter 0 to {max} with up to 2 decimals.',
    '0~{max} 사이의 값을 소수점 이하 두 자리까지 입력하세요.',
    '請輸入 0 到 {max} 之間的數值，最多兩位小數。'
  ],
  from: ['From', '보내는 쪽', '轉出'],
  to: ['To', '받는 쪽', '轉入'],
  fromAsset: ['From asset', '보낼 자산', '轉出資產'],
  toAsset: ['To asset', '받을 자산', '轉入資產'],
  fromAmount: ['From amount', '보낼 수량', '轉出數量'],
  toAmount: ['To amount', '받을 수량', '轉入數量'],
  loadingFrom: ['Loading from assets', '보낼 자산 불러오는 중', '正在載入轉出資產'],
  loadingTo: ['Loading to assets', '받을 자산 불러오는 중', '正在載入轉入資產'],
  loadingAddress: ['Loading receive address', '받는 주소 불러오는 중', '正在載入收款位址'],
  useMax: ['Use maximum balance', '최대 잔액 사용', '使用最大餘額'],
  select: ['Select', '선택', '選擇'],
  chooseNetwork: ['Choose network', '네트워크 선택', '選擇網路'],
  switchAssets: ['Switch assets', '자산 바꾸기', '對調資產'],
  customAddress: ['Custom address', '사용자 지정 주소', '自訂位址'],
  chooseReceive: ['Choose receive account', '받을 계정 선택', '選擇收款帳戶'],
  chooseProvider: [
    'Choose provider from {count} routes',
    '경로 {count}개 중 제공업체 선택',
    '從 {count} 條路徑中選擇服務提供者'
  ],
  refreshProvider: ['Refresh provider', '제공업체 새로 고침', '重新整理服務提供者'],
  refreshProviders: ['Refresh providers', '제공업체 목록 새로 고침', '重新整理服務提供者清單'],
  enableNetwork: ['Enable receive network', '받는 네트워크 활성화', '啟用收款網路'],
  receiveAt: ['Receive at', '받는 주소', '收款位址'],
  rate: ['Rate', '교환 비율', '兌換比率'],
  refundAddress: ['Refund address', '환불 주소', '退款位址'],
  refreshingQuote: ['Refreshing quote', '견적 갱신 중', '正在更新報價'],
  loadTokensFailed: ['Could not load tokens.', '토큰을 불러오지 못했습니다.', '無法載入代幣。'],
  unsupportedNetwork: [
    'Swaps are not supported on this network',
    '이 네트워크에서는 스왑을 지원하지 않습니다',
    '此網路不支援兌換'
  ],
  accountChanged: ['Account changed', '계정이 변경되었습니다', '帳戶已變更'],
  selectEvm: [
    'Select an available EVM network',
    '사용 가능한 EVM 네트워크를 선택하세요',
    '請選擇可用的 EVM 網路'
  ],
  noRoute: [
    'No route found. Try a different amount or token.',
    '경로를 찾지 못했습니다. 수량이나 토큰을 변경해 보세요.',
    '找不到兌換路徑，請嘗試其他數量或代幣。'
  ],
  insufficient: ['Insufficient balance', '잔액 부족', '餘額不足'],
  insufficientAsset: ['Insufficient {symbol} balance', '{symbol} 잔액 부족', '{symbol} 餘額不足'],
  signOrder: ['Sign Swap Order', '스왑 주문 서명', '簽署兌換訂單'],
  signSubmit: ['Sign & Submit Swap', '스왑 서명 및 제출', '簽署並提交兌換'],
  signSendOrder: ['Sign Send Order', '전송 주문 서명', '簽署發送訂單'],
  signSubmitSend: ['Sign & Submit Send', '전송 서명 및 제출', '簽署並提交發送'],
  approveSwap: ['Approve & Swap', '승인 및 스왑', '授權並兌換'],
  approveToken: ['Approve token', '토큰 사용 승인', '授權代幣'],
  sendMethod: ['Send method', '전송 방식', '發送方式'],
  minimumReceive: ['Minimum Receive', '최소 수령 수량', '最低接收數量'],
  showLess: ['Show less', '접기', '收合'],
  showMore: ['Show more', '더 보기', '顯示更多'],
  usedAccount: ['Used account', '사용 계정', '使用的帳戶'],
  approvalFee: ['Approval network fee', '승인 네트워크 수수료', '授權網路手續費'],
  priceImpact: ['Price impact', '가격 영향', '價格影響'],
  estimatedTime: ['Estimated time', '예상 시간', '預估時間'],
  sourceWallet: ['Source wallet', '출금 지갑', '來源錢包'],
  tokenApproval: ['Token approval', '토큰 사용 승인', '代幣授權'],
  approveAsset: ['Approve {symbol}', '{symbol} 사용 승인', '授權 {symbol}'],
  approvalAmount: ['Approval amount', '승인 수량', '授權數量'],
  spender: ['Approval spender', '사용 권한을 받는 주소', '獲授權的支出位址'],
  confirmApproval: ['Confirm token approval', '토큰 사용 승인 확인', '確認代幣授權'],
  newQuote: ['Get new quote', '새 견적 받기', '取得新報價'],
  acceptRoute: ['Accept new route', '새 경로 수락', '接受新路徑'],
  acceptPrice: ['Accept new price', '새 가격 수락', '接受新價格'],
  quoteExpired: ['Quote expired.', '견적이 만료되었습니다.', '報價已過期。'],
  confirmAction: ['Confirm {action}', '{action} 확인', '確認{action}'],
  reviewAction: ['Review {action}', '{action} 검토', '檢閱{action}'],
  depositIncognito: ['Deposit to Incognito', 'Incognito로 입금', '存入 Incognito'],
  withdrawIncognito: ['Withdraw from Incognito', 'Incognito에서 출금', '從 Incognito 提領'],
  selectProvider: ['Select provider', '제공업체 선택', '選擇服務提供者'],
  externalTransfer: ['External transfer', '외부 이체', '外部轉帳'],
  changeAccount: [
    '{direction}: {account}. Change account',
    '{direction}: {account}. 계정 변경',
    '{direction}：{account}。切換帳戶'
  ],
  selectFromNetwork: ['Select from network', '보내는 네트워크 선택', '選擇轉出網路'],
  selectToNetwork: ['Select to network', '받는 네트워크 선택', '選擇轉入網路'],
  reverse: ['Switch transfer direction', '이체 방향 바꾸기', '切換轉帳方向'],
  recommended: ['Recommended', '추천', '推薦'],
  strong: ['Strong', '강함', '強'],
  direct: ['Directly', '직접 이체', '直接轉帳'],
  multipleTransactions: ['Multiple transactions', '여러 건의 거래', '多筆交易'],
  singleTransaction: ['One transaction', '거래 한 건', '單筆交易'],
  transferMethod: ['Transfer method', '이체 방식', '轉帳方式'],
  transferAmount: ['Transfer amount', '이체 수량', '轉帳數量'],
  transferAsset: ['Select transfer asset', '이체할 자산 선택', '選擇轉帳資產'],
  selectAsset: ['Select asset', '자산 선택', '選擇資產'],
  noTransferableAssets: [
    'No transferable assets',
    '이체할 수 있는 자산이 없습니다',
    '沒有可轉帳的資產'
  ],
  assetsFailed: ['Assets could not be loaded.', '자산을 불러오지 못했습니다.', '無法載入資產。'],
  noBalance: ['No available balance', '사용 가능한 잔액 없음', '沒有可用餘額'],
  noAssets: ['No assets available', '사용 가능한 자산 없음', '沒有可用資產'],
  shieldBalanceUnavailable: [
    'Shield balance unavailable.',
    'Shield 잔액을 확인할 수 없습니다.',
    '無法取得 Shield 餘額。'
  ],
  refreshBalances: ['Refresh balances', '잔액 새로 고침', '重新整理餘額'],
  shieldFirst: ['Shield First', '먼저 Shield 실행', '先執行 Shield'],
  depositFirst: ['Deposit First', '먼저 입금', '先存入'],
  selectBalance: ['Select a balance.', '잔액을 선택하세요.', '請選擇餘額。'],
  balances: ['{name} balances', '{name} 잔액', '{name} 的餘額'],
  domainAccount: ['{domain} account', '{domain} 계정', '{domain} 帳戶'],
  selectDomainAccount: ['Select {domain} account', '{domain} 계정 선택', '選擇{domain}帳戶'],
  shieldProviders: ['Shield providers', 'Shield 제공업체', 'Shield 服務提供者'],
  updating: ['Updating…', '갱신 중…', '更新中…'],
  shieldSource: ['Shield source', 'Shield 출금처', 'Shield 來源'],
  unshieldDestination: ['Unshield destination', 'Unshield 수령처', 'Unshield 目的地'],
  selectShieldSource: ['Select Shield source', 'Shield 출금처 선택', '選擇 Shield 來源'],
  selectUnshieldDestination: [
    'Select Unshield destination',
    'Unshield 수령처 선택',
    '選擇 Unshield 目的地'
  ],
  maxFailed: ['Unable to estimate Max.', '최대 수량을 추정할 수 없습니다.', '無法估算最大數量。'],
  estimatedReceive: ['Estimated receive', '예상 수령 수량', '預估收到'],
  minimumTransfer: ['Minimum receive', '최소 수령 수량', '最低接收數量'],
  splitTransfers: ['Split transfers', '분할 이체 횟수', '分批轉帳筆數'],
  confidentialUnavailable: [
    'Confidential account is unavailable. Try again.',
    'Confidential 계정을 사용할 수 없습니다. 다시 시도하세요.',
    '無法使用 Confidential 帳戶，請重試。'
  ],
  shieldReviewExpired: [
    'Shield review expired. Try again.',
    'Shield 검토 시간이 만료되었습니다. 다시 시도하세요.',
    'Shield 檢閱已過期，請重試。'
  ],
  transferNotStarted: [
    'Transfer was not started. Try again.',
    '이체가 시작되지 않았습니다. 다시 시도하세요.',
    '轉帳尚未開始，請重試。'
  ],
  approvalIncomplete: [
    'Approval did not complete. Check status before trying again.',
    '승인이 완료되지 않았습니다. 다시 시도하기 전에 상태를 확인하세요.',
    '授權未完成，請先查看狀態再重試。'
  ],
  unknownTransfer: [
    'Transfer status unavailable. Check status before trying again.',
    '이체 상태를 불러올 수 없습니다. 다시 시도하기 전에 상태를 확인하세요.',
    '無法取得轉帳狀態，請先查看狀態再重試。'
  ],
  reviewAgain: [
    'Transfer not started. Review and try again.',
    '이체가 시작되지 않았습니다. 내용을 확인하고 다시 시도하세요.',
    '轉帳尚未開始，請檢閱後重試。'
  ],
  noSource: ['No source assets are available', '보낼 수 있는 자산이 없습니다', '沒有可轉出的資產'],
  noDestination: [
    'No destination assets are available',
    '받을 수 있는 자산이 없습니다',
    '沒有可轉入的資產'
  ],
  fundingSource: ['Funding source', '자금 출처', '資金來源'],
  selectFunding: ['Select funding source', '자금 출처 선택', '選擇資金來源'],
  chooseSource: [
    'Choose source account, current {mode}',
    '보낼 계정 선택, 현재 {mode}',
    '選擇轉出帳戶，目前為 {mode}'
  ],
  refreshedFee: [
    'Network fee refreshed. Review and confirm again.',
    '네트워크 수수료가 갱신되었습니다. 검토 후 다시 확인하세요.',
    '網路手續費已更新，請重新檢閱並確認。'
  ],
  approval: ['Approval', '승인', '授權'],
  unavailableReview: [
    'Transfer review unavailable. Go back and try again.',
    '이체 내용을 검토할 수 없습니다. 돌아가서 다시 시도하세요.',
    '無法檢閱轉帳內容，請返回重試。'
  ],
  crossChainSend: ['Cross-chain Send', '크로스체인 전송', '跨鏈發送'],
  networkLoadFailed: [
    'Could not load tokens on this network.',
    '이 네트워크의 토큰을 불러오지 못했습니다.',
    '無法載入此網路的代幣。'
  ],
  confidentialSource: [
    'Confidential source is unavailable for this asset.',
    '이 자산은 Confidential에서 보낼 수 없습니다.',
    '無法從 Confidential 轉出此資產。'
  ],
  invalidAddress: [
    'Enter a valid address on the destination network.',
    '받는 네트워크의 유효한 주소를 입력하세요.',
    '請輸入目的網路上的有效位址。'
  ],
  maxAddress: [
    'Enter a destination address to use Max',
    '최대 수량을 사용하려면 받는 주소를 입력하세요',
    '請先輸入收款位址以使用最大數量'
  ],
  maxUnavailable: [
    'Max is unavailable for this route',
    '이 경로에서는 최대 수량을 사용할 수 없습니다',
    '此路徑無法使用最大數量'
  ],
  receiveUnavailable: [
    'Receive account unavailable',
    '받는 계정을 사용할 수 없습니다',
    '無法使用收款帳戶'
  ],
  cannotReceive: [
    'Receive account unavailable for this asset.',
    '이 자산을 받을 계정을 사용할 수 없습니다.',
    '此資產沒有可用的收款帳戶。'
  ],
  networkUnavailable: [
    'This destination network is unavailable in this wallet.',
    '이 지갑에서는 해당 수신 네트워크를 사용할 수 없습니다.',
    '此錢包無法使用該目的網路。'
  ],
  confidentialFunding: [
    'This asset is not available for Confidential funding.',
    '이 자산으로는 Confidential에 입금할 수 없습니다.',
    '無法將此資產存入 Confidential。'
  ],
  increaseAmount: [
    'Increase the amount to receive enough {symbol}',
    '충분한 {symbol} 수량을 받으려면 입력 수량을 늘리세요',
    '請增加數量以收到足夠的 {symbol}'
  ],
  lowFee: ['Try Low fee', '낮은 수수료로 시도', '嘗試低手續費'],
  addGas: ['Add Gas', '가스 추가', '補充 Gas'],
  toIncognito: ['Transfer to Incognito', 'Incognito로 이체', '轉入 Incognito'],
  sendPrivately: ['Send Privately', '비공개 전송', '私密發送'],
  backToSend: ['Back to Send', '전송으로 돌아가기', '返回發送'],
  sendTo: ['Send To', '받는 사람', '收款人'],
  loadTransfersFailed: [
    'Could not load transfer assets.',
    '이체할 자산을 불러오지 못했습니다.',
    '無法載入轉帳資產。'
  ],
  transferUnavailable: [
    'The selected asset is not available for Confidential transfers.',
    '선택한 자산은 Confidential 이체에 사용할 수 없습니다.',
    '所選資產無法用於 Confidential 轉帳。'
  ],
  withdrawUnavailable: [
    'This Withdraw route is unavailable.',
    '이 출금 경로를 사용할 수 없습니다.',
    '此提領路徑無法使用。'
  ],
  approvalFailed: ['Token approval not completed', '토큰 사용 승인 미완료', '代幣授權未完成'],
  submitting: ['Submitting', '제출 중', '提交中'],
  backToEdit: ['Back to Edit', '편집으로 돌아가기', '返回編輯'],
  reviewQuote: ['Review New Quote', '새 견적 검토', '檢閱新報價'],
  quoteUnavailable: ['Quote unavailable', '견적을 받을 수 없음', '無法取得報價'],
  reviewRequired: ['Review required', '검토 필요', '需要檢閱']
} as const satisfies MessageCatalog
