import type { MessageCatalog } from '../translator'

export const portfolioMessages = {
  shield: ['Shield', 'Shield 입금', '轉入 Shield'],
  unshield: ['Unshield', 'Shield 출금', '轉出 Shield'],
  amountUnavailable: [
    'Deposit amount unavailable. Do not send funds.',
    '입금액을 확인할 수 없습니다. 자금을 보내지 마세요.',
    '無法取得存入金額。請勿發送資金。'
  ],
  awaitingConfirmation: ['Awaiting confirmation', '확인 대기 중', '等待確認'],
  partialDeposit: ['Partial deposit', '일부 입금됨', '已部分存入'],
  depositDetected: ['Deposit detected', '입금 감지됨', '已偵測到存款'],
  quoteExpired: ['Quote expired', '견적 만료', '報價已過期'],
  awaitingDeposit: ['Awaiting deposit', '입금 대기 중', '等待存入'],
  processing: ['Processing', '처리 중', '處理中'],
  shortfall: [
    'Received less than minimum',
    '받은 수량이 최소 수령 수량보다 적습니다',
    '實收數量低於最低接收數量'
  ],
  receiveAccountChanged: [
    'Account changed. Reopen Receive.',
    '계정이 변경되었습니다. 받기 화면을 다시 여세요.',
    '帳戶已變更。請重新開啟接收頁面。'
  ],
  nearTokensFailed: [
    'Could not load NEAR Confidential tokens.',
    'NEAR Confidential 토큰을 불러오지 못했습니다.',
    '無法載入 NEAR Confidential 代幣。'
  ],
  noShieldReceive: [
    'No Shield receiving options for this account.',
    '이 계정에는 Shield로 받을 수 있는 방법이 없습니다.',
    '此帳戶沒有可用的 Shield 收款方式。'
  ],
  noShieldToken: [
    'This token is unavailable for Shield Receive.',
    '이 토큰은 Shield로 받을 수 없습니다.',
    '無法使用 Shield 接收此代幣。'
  ],
  loadingReceive: ['Loading receive address', '받는 주소 불러오는 중', '正在載入收款地址'],
  receiveWarning: [
    'Only send {symbol} on {network}. Using a different asset or network can result in loss of funds.',
    '{network} 네트워크에서 {symbol}만 보내세요. 다른 자산이나 네트워크를 사용하면 자금을 잃을 수 있습니다.',
    '僅限透過 {network} 網路發送 {symbol}。使用其他資產或網路可能導致資金損失。'
  ],
  minimumDeposit: ['Minimum deposit $1', '최소 입금액 $1', '最低存入金額為 1 美元'],
  minimumOnNetwork: [
    'Minimum deposit {usd} (at least {amount} {symbol} on this network)',
    '최소 입금액 {usd}(이 네트워크에서는 최소 {amount} {symbol})',
    '最低存入金額為 {usd}（此網路至少須存入 {amount} {symbol}）'
  ],
  exactDeposit: [
    'Send exactly {amount} {symbol}',
    '정확히 {amount} {symbol}을(를) 보내세요',
    '請按指定數量發送：{amount} {symbol}'
  ],
  checkDeposit: ['Check deposit status', '입금 상태 확인', '查看存入狀態'],
  checkFailed: [
    'Could not check deposit status',
    '입금 상태를 확인하지 못했습니다',
    '無法查看存入狀態'
  ],
  validUntil: ['Valid until {time}', '유효 기한: {time}', '有效期限：{time}'],
  oneTimeAddress: ['One-time receive address', '일회용 받는 주소', '一次性收款地址'],
  oneTimeQr: [
    'One-time receiving address QR code',
    '일회용 받는 주소 QR 코드',
    '一次性收款地址 QR 碼'
  ],
  zcashQr: [
    'Zcash shielded receiving address QR code',
    'Zcash 보호 주소 QR 코드',
    'Zcash 隱私收款地址 QR 碼'
  ],
  copyMemo: ['Copy memo', '메모 복사', '複製備註'],
  aboutRefund: ['About refund address', '환불 주소 정보', '關於退款地址'],
  refundPlaceholderNear: ['NEAR account', 'NEAR 계정', 'NEAR 帳戶'],
  refundPlaceholderEvm: ['EVM address', 'EVM 주소', 'EVM 地址'],
  refundPlaceholderZcash: ['Transparent Zcash address', '투명 Zcash 주소', '透明 Zcash 地址'],
  refundPlaceholderSolana: ['Solana address', 'Solana 주소', 'Solana 地址'],
  refundInfo: [
    'If this deposit cannot complete, funds return to this address on the sending network.',
    '입금이 완료되지 않으면 보낸 네트워크의 이 주소로 자금이 반환됩니다.',
    '若無法完成存入，資金將透過原發送網路退回此地址。'
  ],
  newAddress: ['New address', '새 주소', '新地址'],
  paymentClosed: ['Payment window closed', '결제 기한이 지났습니다', '付款期限已過'],
  deposited: ['Deposited', '입금된 수량', '已存入'],
  remaining: ['Remaining', '남은 수량', '剩餘數量'],
  receivedAmount: ['Received', '받은 수량', '已收到'],
  checked: ['Checked: {status}', '확인 결과: {status}', '查詢結果：{status}'],
  generating: ['Generating...', '생성 중…', '正在產生…'],
  openWalletTab: ['Open wallet tab', '지갑 탭 열기', '開啟錢包分頁'],
  openWalletFailed: [
    'Could not open the wallet tab.',
    '지갑 탭을 열지 못했습니다.',
    '無法開啟錢包分頁。'
  ],
  generateQr: ['Generate QR Code', 'QR 코드 생성', '產生 QR 碼'],
  noReceiveAddress: [
    'Receiving address unavailable',
    '받는 주소를 사용할 수 없습니다',
    '無法使用收款地址'
  ],
  receiveAddressFailed: [
    'Unable to get a receiving address.',
    '받는 주소를 가져올 수 없습니다.',
    '無法取得收款地址。'
  ],
  receiveRouteUnavailable: [
    'This token can’t be received on this network right now. Select another token or network.',
    '현재 이 네트워크에서 이 토큰을 받을 수 없습니다. 다른 토큰이나 네트워크를 선택하세요.',
    '目前無法透過此網路接收該代幣。請選擇其他代幣或網路。'
  ],
  receiveVerificationFailed: [
    'Could not verify the receiving details.',
    '수신 정보를 확인할 수 없습니다.',
    '無法驗證收款資訊。'
  ],
  addressAndQr: [
    'Address and QR code for the selected asset',
    '선택한 자산의 주소와 QR 코드',
    '所選資產的地址和 QR 碼'
  ],
  asset: ['Asset', '자산', '資產'],
  assets: ['Assets', '자산', '資產'],
  token: ['Token', '토큰', '代幣'],
  loadingAccount: ['Loading account', '계정 불러오는 중', '正在載入帳戶'],
  accountLoadFailed: ['Unable to load account.', '계정을 불러오지 못했습니다.', '無法載入帳戶。'],
  incognitoUnavailable: [
    'Incognito mode is unavailable for this account',
    '이 계정에서는 Incognito 모드를 사용할 수 없습니다',
    '此帳戶無法使用 Incognito 模式'
  ],
  enableIncognitoAddress: [
    'Enable Incognito DApp address?',
    '디앱에 Incognito 주소를 사용할까요?',
    '要為 DApp 啟用 Incognito 地址嗎？'
  ],
  connectedSitesAddress: [
    'Connected sites will use your Incognito address for this account.',
    '연결된 사이트에서 이 계정의 Incognito 주소를 사용합니다.',
    '已連線的網站將使用此帳戶的 Incognito 地址。'
  ],
  changeDappAddress: ['Change DApp address?', '디앱 주소를 변경할까요?', '要變更 DApp 地址嗎？'],
  cancelOneRequest: [
    '1 pending dApp request will be cancelled.',
    '대기 중인 디앱 요청 1건이 취소됩니다.',
    '將取消 1 筆待處理的 DApp 請求。'
  ],
  cancelRequests: [
    '{count} pending dApp requests will be cancelled.',
    '대기 중인 디앱 요청 {count}건이 취소됩니다.',
    '將取消 {count} 筆待處理的 DApp 請求。'
  ],
  changeAddress: ['Change address', '주소 변경', '變更地址'],
  modeFailed: [
    'Unable to change dApp account mode',
    '디앱 계정 모드를 변경할 수 없습니다',
    '無法變更 DApp 帳戶模式'
  ],
  setupNear: ['Set up NEAR Confidential', 'NEAR Confidential 설정', '設定 NEAR Confidential'],
  availableToShield: [
    '{amount} available to shield',
    'Shield로 옮길 수 있는 금액: {amount}',
    '可轉入 Shield：{amount}'
  ],
  assetsToShield: [
    'Assets available to shield',
    'Shield로 옮길 수 있는 자산',
    '可轉入 Shield 的資產'
  ],
  confirmOnDevice: [
    'Confirm on your hardware wallet.',
    '하드웨어 지갑에서 확인하세요.',
    '請在硬體錢包上確認。'
  ],
  moveToShield: [
    'Move eligible tokens from Public to Shield.',
    '지원되는 토큰을 공개 잔액에서 Shield로 옮기세요.',
    '將支援的代幣從公開餘額轉入 Shield。'
  ],
  shieldNow: ['Shield tokens now', '지금 Shield로 이동', '立即轉入 Shield'],
  shieldAssets: ['Shield assets', 'Shield 자산', 'Shield 資產'],
  shieldActivity: ['Shield activity', 'Shield 활동', 'Shield 交易紀錄'],
  shieldBalance: ['Shield balance', 'Shield 잔액', 'Shield 餘額'],
  totalBalance: ['Total balance', '총 잔액', '總餘額'],
  shieldAccountUnavailable: [
    'Shield account unavailable',
    'Shield 계정을 사용할 수 없습니다',
    '無法使用 Shield 帳戶'
  ],
  noShieldAssets: [
    'No shielded assets yet.',
    '아직 Shield에 자산이 없습니다.',
    'Shield 中尚無資產。'
  ],
  enableZcash: ['Enable Zcash', 'Zcash 활성화', '啟用 Zcash'],
  supportedNetworks: ['Supported networks', '지원 네트워크', '支援的網路'],
  shieldProvider: ['Shield provider', 'Shield 서비스 제공업체', 'Shield 服務提供者'],
  chooseProvider: [
    'Choose a receiving provider',
    '받을 때 사용할 서비스를 선택하세요',
    '選擇收款服務提供者'
  ],
  nearDescription: [
    'Confidential Intents processes transfers and swaps on a private NEAR shard. Your balance and transaction details stay out of public view.',
    'Confidential Intents는 비공개 NEAR 샤드에서 전송과 스왑을 처리합니다. 잔액과 거래 내역은 공개되지 않습니다.',
    'Confidential Intents 在 NEAR 的私人分片上處理轉帳和兌換。您的餘額和交易詳情不會公開。'
  ],
  zcashDescription: [
    'Shielding moves your ZEC into Zcash’s shielded pool. Transfers within the pool keep both wallet addresses and the amount private.',
    'Shield를 사용하면 ZEC가 Zcash 보호 풀로 이동합니다. 풀 내에서 전송할 때는 양쪽 지갑 주소와 금액이 공개되지 않습니다.',
    'Shield 會將您的 ZEC 轉入 Zcash 隱私資金池。池內轉帳不會公開雙方的錢包地址和金額。'
  ],
  ironwoodDescription: [
    'Shielding moves your ZEC into Ironwood, Zcash’s shielded pool. Transfers within the pool keep both wallet addresses and the amount private.',
    'Shield를 사용하면 ZEC가 Zcash 보호 풀인 Ironwood로 이동합니다. 풀 내에서 전송할 때는 양쪽 지갑 주소와 금액이 공개되지 않습니다.',
    'Shield 會將您的 ZEC 轉入 Zcash 隱私資金池 Ironwood。池內轉帳不會公開雙方的錢包地址和金額。'
  ],
  receiveAddress: ['Receive address', '받는 주소', '收款地址'],
  explorerToken: ['View token on explorer', '탐색기에서 토큰 보기', '在區塊瀏覽器中查看代幣'],
  explorerNetwork: ['View network explorer', '네트워크 탐색기 열기', '開啟網路的區塊瀏覽器'],
  chartUnavailable: ['Chart unavailable', '차트를 표시할 수 없습니다', '無法顯示圖表'],
  lendingApr: ['Lending APR', '대출 연이율', '借貸年利率'],
  loadingApr: ['Loading APR', '연이율 불러오는 중', '正在載入年利率'],
  earnNow: ['Earn now', '지금 수익 창출', '立即賺取收益'],
  bitcoinAccount: ['Bitcoin account', 'Bitcoin 계정', 'Bitcoin 帳戶'],
  bitcoinSwitchFailed: [
    'Unable to switch the Bitcoin account.',
    'Bitcoin 계정을 전환하지 못했습니다.',
    '無法切換 Bitcoin 帳戶。'
  ],
  receiveBitcoin: ['Receive Bitcoin', 'Bitcoin 받기', '接收 Bitcoin'],
  zcashSyncing: ['Zcash Syncing', 'Zcash 동기화 중', '正在同步 Zcash'],
  syncProgress: [
    'Zcash sync progress: {progress}',
    'Zcash 동기화 진행률: {progress}',
    'Zcash 同步進度：{progress}'
  ],
  height: ['Height:', '블록 높이:', '區塊高度：'],
  eta: ['ETA:', '예상 남은 시간:', '預估剩餘時間：'],
  underMinute: ['<1 min', '1분 미만', '不到 1 分鐘'],
  syncHours: [
    '~{hours}h {minutes}m',
    '약 {hours}시간 {minutes}분',
    '約 {hours} 小時 {minutes} 分鐘'
  ],
  syncMinutes: ['~{minutes} min', '약 {minutes}분', '約 {minutes} 分鐘'],
  finishing: ['Finishing', '마무리 중', '即將完成'],
  chooseWallet: ['Choose wallet', '지갑 선택', '選擇錢包'],
  chooseAccount: [
    'Choose account, current: {name}',
    '계정 선택, 현재 계정: {name}',
    '選擇帳戶，目前為 {name}'
  ],
  switchAccount: ['Switch to {name}', '{name} 계정으로 전환', '切換至 {name}'],
  closeAccountDrawer: ['Close account drawer', '계정 메뉴 닫기', '關閉帳戶選單'],
  accountDetails: ['Account details', '계정 세부 정보', '帳戶詳情'],
  openZcashSettings: ['Open Zcash settings', 'Zcash 설정 열기', '開啟 Zcash 設定'],
  zcashSettings: ['Zcash settings', 'Zcash 설정', 'Zcash 設定'],
  evmAddressMode: ['EVM address mode', 'EVM 주소 모드', 'EVM 地址模式'],
  loadingIncognitoSetup: [
    'Loading Incognito setup',
    'Incognito 설정 불러오는 중',
    '正在載入 Incognito 設定'
  ],
  copyNetworkAddress: ['Copy {network} address', '{network} 주소 복사', '複製 {network} 地址'],
  addressesUnavailable: ['Addresses unavailable', '주소를 불러올 수 없습니다', '無法載入地址'],
  noAddresses: ['No addresses available', '사용 가능한 주소 없음', '沒有可用的地址'],
  viewAll: ['View all', '전체 보기', '查看全部'],
  addressPreview: ['{name} address preview', '{name} 주소 미리보기', '預覽 {name} 的地址'],
  namedAddresses: ['{name} addresses', '{name} 주소', '{name} 的地址'],
  total: ['Total', '총액', '總計'],
  public: ['Public', '공개', '公開'],
  receive: ['Receive', '받기', '接收'],
  tryAgain: ['Try again', '다시 시도', '再試一次'],
  openMenu: ['Open menu', '메뉴 열기', '開啟選單'],
  menu: ['Menu', '메뉴', '選單'],
  accounts: ['Accounts', '계정', '帳戶'],
  dappConnections: ['DApp connections', '디앱 연결', 'DApp 連線'],
  settings: ['Settings', '설정', '設定'],
  tokens: ['Tokens', '토큰', '代幣'],
  providers: ['Providers', '프라이버시 서비스', '隱私服務'],
  activity: ['Activity', '활동', '交易紀錄'],
  deposit: ['Deposit', '입금', '存入'],
  withdraw: ['Withdraw', '출금', '提領'],
  swap: ['Swap', '스왑', '兌換'],
  loadAddressesFailed: [
    'Unable to load account addresses',
    '계정 주소를 불러올 수 없습니다',
    '無法載入帳戶地址'
  ],
  receiveLoadAddressesFailed: [
    'Unable to load account addresses.',
    '계정 주소를 불러올 수 없습니다.',
    '無法載入帳戶地址。'
  ],
  addNetworks: ['Add more networks', '네트워크 추가', '新增網路'],
  addNow: ['Add now', '지금 추가', '立即新增'],
  moreNetworks: [
    'Ethereum, BNB Chain, Base, and more…',
    'Ethereum, BNB Chain, Base 등…',
    'Ethereum、BNB Chain、Base 等…'
  ],
  balanceHidden: ['Balance hidden', '잔액이 숨겨져 있습니다', '餘額已隱藏'],
  walletBalances: ['Wallet balances', '지갑 잔액', '錢包餘額'],
  partialBalance: ['Partial balance', '일부 잔액만 표시됨', '僅顯示部分餘額'],
  shieldBalanceInfo: [
    'Your combined balance across privacy providers. Shielding keeps this balance hidden from public view onchain.',
    '각 프라이버시 서비스의 잔액 합계입니다. Shield 잔액은 블록체인에 공개되지 않습니다.',
    '各隱私服務的餘額總和。Shield 餘額不會在鏈上公開。'
  ],
  exploreProviders: ['Explore privacy providers', '프라이버시 서비스 보기', '查看隱私服務'],
  providersTotal: [
    'Total across privacy providers',
    '프라이버시 서비스 잔액 합계',
    '各隱私服務的餘額總和'
  ],
  unshieldedAmount: [
    '{amount} remains unshielded.',
    '아직 Shield로 옮기지 않은 금액: {amount}',
    '尚未轉入 Shield：{amount}'
  ],
  showBalances: ['Show balances', '잔액 표시', '顯示餘額'],
  hideBalances: ['Hide balances', '잔액 숨기기', '隱藏餘額'],
  walletBalanceMode: ['Wallet balance mode', '지갑 잔액 모드', '錢包餘額模式'],
  namedBalance: ['{name} balance', '{name} 잔액', '{name}餘額'],
  balanceUnavailable: ['Balance unavailable', '잔액을 확인할 수 없습니다', '無法取得餘額'],
  namedBalanceUnavailable: [
    '{name} balance unavailable',
    '{name} 잔액을 확인할 수 없습니다',
    '無法取得 {name} 餘額'
  ],
  unavailable: ['Unavailable', '확인할 수 없음', '無法取得'],
  retryNamedBalance: ['Retry {name} balance', '{name} 잔액 다시 확인', '重新載入 {name} 餘額'],
  portfolio: ['Portfolio', '자산 현황', '資產總覽'],
  loadingPortfolio: ['Loading portfolio', '자산 현황 불러오는 중', '正在載入資產總覽'],
  filterNetworks: ['Filter portfolio by network', '네트워크로 자산 필터링', '依網路篩選資產'],
  portfolioDataSyncing: [
    'Portfolio data is syncing',
    '자산 데이터를 동기화하는 중',
    '正在同步資產資料'
  ],
  portfolioSyncing: ['Syncing portfolio', '자산 현황 동기화 중', '正在同步資產總覽'],
  syncing: ['Syncing', '동기화 중', '同步中'],
  portfolioView: ['Portfolio view', '자산 보기 방식', '資產檢視方式'],
  viewByToken: ['View by token', '토큰별로 보기', '依代幣檢視'],
  showTokenView: ['Show token view', '토큰별로 보기', '依代幣檢視'],
  viewByNetwork: ['View by network', '네트워크별로 보기', '依網路檢視'],
  showChainView: ['Show network view', '네트워크별로 보기', '依網路檢視'],
  portfolioOptions: ['Portfolio options', '자산 현황 옵션', '資產總覽選項'],
  manageTokens: ['Manage tokens', '토큰 관리', '管理代幣'],
  refreshList: ['Refresh list', '목록 새로 고침', '重新整理清單'],
  noNetworks: ['No networks available', '사용 가능한 네트워크 없음', '沒有可用的網路'],
  noNetworkSelected: ['No network selected', '선택한 네트워크 없음', '尚未選擇網路'],
  noAssets: ['No assets found', '자산 없음', '找不到資產'],
  noNetworkAssets: ['No assets on this network', '이 네트워크에 자산이 없습니다', '此網路沒有資產'],
  viewDetailsOnNetwork: [
    'View {symbol} details on {network}',
    '{network}의 {symbol} 상세 보기',
    '查看 {network} 上的 {symbol} 詳細資料'
  ],
  viewFundingDetailsOnNetwork: [
    'View {source} {symbol} details on {network}',
    '{network}의 {source} {symbol} 상세 보기',
    '查看 {network} 上的 {source} {symbol} 詳細資料'
  ],
  collapseLowValue: ['Collapse low value assets', '소액 자산 접기', '收合低價值資產'],
  expandLowValue: ['Expand low value assets', '소액 자산 펼치기', '展開低價值資產'],
  lowValue: ['Low value', '소액 자산', '低價值資產'],
  assetCountOne: ['{count} asset', '자산 {count}개', '{count} 項資產'],
  assetCount: ['{count} assets', '자산 {count}개', '{count} 項資產'],
  namedPortfolio: ['{name} portfolio', '{name} 자산 현황', '{name} 資產總覽'],
  collapseNetworkTokens: ['Collapse {name} tokens', '{name} 토큰 접기', '收合 {name} 代幣'],
  expandNetworkTokens: ['Expand {name} tokens', '{name} 토큰 펼치기', '展開 {name} 代幣'],
  networkTokenBalances: ['{name} token balances', '{name} 토큰 잔액', '{name} 代幣餘額'],
  collapse: ['Collapse', '접기', '收合'],
  viewMore: ['View more', '더 보기', '查看更多'],
  collapseTokenNetworks: ['Collapse {name} networks', '{name} 네트워크 접기', '收合 {name} 網路'],
  expandTokenNetworks: ['Expand {name} networks', '{name} 네트워크 펼치기', '展開 {name} 網路'],
  tokenNetworkBalances: ['{name} network balances', '{name} 네트워크별 잔액', '{name} 各網路餘額'],
  assetDetails: ['Asset details', '자산 상세 정보', '資產詳情'],
  loadingAsset: ['Loading asset', '자산 불러오는 중', '正在載入資產'],
  assetUnavailable: ['Asset unavailable', '자산을 확인할 수 없음', '無法取得資產'],
  refreshAssetFailed: [
    'This asset could not be refreshed. Check your connection.',
    '이 자산을 새로 고칠 수 없습니다. 연결 상태를 확인하세요.',
    '無法重新整理此資產。請檢查網路連線。'
  ],
  assetNotInAccount: [
    'This asset is not available in the selected account.',
    '선택한 계정에는 이 자산이 없습니다.',
    '所選帳戶沒有這項資產。'
  ],
  addressCopied: ['Address copied', '주소를 복사했습니다', '已複製地址'],
  tokenDetails: ['Token details', '토큰 상세 정보', '代幣詳情'],
  network: ['Network', '네트워크', '網路'],
  contractAddress: ['Contract address', '컨트랙트 주소', '合約地址'],
  copyContractAddress: ['Copy contract address', '컨트랙트 주소 복사', '複製合約地址'],
  balanceView: ['Balance view', '잔액 보기 방식', '餘額檢視方式'],
  accountBalances: ['Account balances', '계정 잔액', '帳戶餘額'],
  transparent: ['Transparent', '투명', '透明'],
  balanceBreakdown: ['Balance breakdown', '잔액 내역', '餘額明細'],
  balance: ['Balance', '잔액', '餘額'],
  pending: ['Pending', '대기 중', '待確認'],
  pendingAssetAmount: ['{amount} pending', '확인 대기 중: {amount}', '待確認：{amount}'],
  address: ['Address', '주소', '地址'],
  manageNetworks: ['Manage Networks', '네트워크 관리', '管理網路'],
  loadingAddresses: ['Loading addresses', '주소 불러오는 중', '正在載入地址'],
  noAccount: ['No account available', '사용 가능한 계정 없음', '沒有可用的帳戶'],
  account: ['Account', '계정', '帳戶'],
  liveTasks: ['{count} tasks in progress', '작업 {count}개 진행 중', '{count} 項任務進行中'],
  partialPrices: [
    'Some holdings have no price yet',
    '일부 보유 자산에 아직 가격 정보가 없습니다',
    '部分持有的資產暫無價格資訊'
  ],
  searchNetwork: ['Search networks', '네트워크 검색', '搜尋網路'],
  noMatchingNetworks: ['No matching networks', '일치하는 네트워크 없음', '找不到符合的網路'],
  accountNetworkAddresses: [
    'Account network addresses',
    '계정의 네트워크별 주소',
    '帳戶的各網路地址'
  ],
  noEnabledNetworkAddresses: [
    'No enabled network addresses are available for this account.',
    '이 계정에 활성화된 네트워크 주소가 없습니다.',
    '此帳戶沒有已啟用的網路地址。'
  ],
  loadAccountAddressesFailed: [
    'Unable to load addresses for this account.',
    '이 계정의 주소를 불러올 수 없습니다.',
    '無法載入此帳戶的地址。'
  ],
  otherChains: ['Other networks', '기타 네트워크', '其他網路'],
  otherChainsAddressMode: [
    'Address mode for other networks',
    '기타 네트워크 주소 모드',
    '其他網路的地址模式'
  ],
  addNetwork: ['Add {network}', '{network} 추가', '新增 {network}'],
  addNamedNetwork: ['Add {network} network', '{network} 네트워크 추가', '新增 {network} 網路'],
  copied: ['Copied', '복사 완료', '已複製'],
  copyAddress: ['Copy address', '주소 복사', '複製地址'],
  showQr: ['Show QR code', 'QR 코드 표시', '顯示 QR Code'],
  copyTypedAddress: [
    'Copy {network} {type} address',
    '{network} {type} 주소 복사',
    '複製 {network} 的 {type}地址'
  ],
  showTypedAddressQr: [
    'Show {network} {type} address QR code',
    '{network} {type} 주소 QR 코드 표시',
    '顯示 {network} 的 {type}地址 QR Code'
  ],
  typedAddress: ['{network} {type} address', '{network} {type} 주소', '{network} 的 {type}地址'],
  namedAddressQr: ['{name} address QR code', '{name} 주소 QR 코드', '{name} 地址的 QR Code'],
  receivingAddress: ['Receiving address', '받는 주소', '收款地址'],
  incognitoAddress: ['Incognito Address', 'Incognito 주소', 'Incognito 地址'],
  incognitoAddressRisk: [
    'Incognito address privacy risk',
    'Incognito 주소 사용 시 개인정보 보호 위험',
    'Incognito 地址的隱私風險'
  ],
  incognitoAddressWarning: [
    'Use Deposit to fund this Incognito address. A direct transfer can expose the link to the sender.',
    '이 Incognito 주소에 자금을 넣으려면 ‘입금’을 사용하세요. 직접 전송하면 이 주소와 보내는 주소의 연관성이 드러날 수 있습니다.',
    '請使用「存入」將資產轉入此 Incognito 地址。直接轉帳可能會暴露此地址與發送人之間的關聯。'
  ],
  showIncognitoAddress: [
    'Show Incognito address?',
    'Incognito 주소를 표시할까요?',
    '要顯示 Incognito 地址嗎？'
  ],
  copyIncognitoAddress: [
    'Copy Incognito address?',
    'Incognito 주소를 복사할까요?',
    '要複製 Incognito 地址嗎？'
  ],
  copyAnyway: ['Copy anyway', '그래도 복사', '仍要複製'],
  selectedReceivingAddressUnavailable: [
    'The selected receiving address is unavailable.',
    '선택한 받는 주소를 사용할 수 없습니다.',
    '所選收款地址無法使用。'
  ],
  closeReceivingAddress: ['Close receiving address', '받는 주소 닫기', '關閉收款地址'],
  publicAddressWarning: [
    'This address and its activity are publicly visible on-chain.',
    '이 주소와 활동은 온체인에 공개됩니다.',
    '此地址及其交易紀錄可在鏈上公開查看。'
  ],
  scanToReceive: [
    'Scan this QR code to get the receiving address.',
    '이 QR 코드를 스캔하면 받는 주소를 확인할 수 있습니다.',
    '掃描此 QR Code 可取得收款地址。'
  ],
  quantumSafeAddressDescription: [
    'Spending from this address uses post-quantum signatures. The address and its activity are public on-chain.',
    '이 주소에서 자산을 보내면 양자내성 서명을 사용합니다. 이 주소와 거래 내역은 온체인에 공개됩니다.',
    '從此地址支出會使用後量子簽章。此地址及其交易紀錄在鏈上公開。'
  ],
  defaultQuantumSafeAddressDescription: [
    'This is your default receiving address. Spending from it uses post-quantum signatures. The address and its activity are public on-chain.',
    '기본 수신 주소입니다. 이 주소에서 자산을 보내면 양자내성 서명을 사용합니다. 이 주소와 거래 내역은 온체인에 공개됩니다.',
    '這是您的預設收款地址。從此地址支出會使用後量子簽章。此地址及其交易紀錄在鏈上公開。'
  ],
  quantumSafeReceiveWarning: [
    'Even if the sender uses a {source} address, funds arrive at this Quantum-Safe address. The sender’s address type does not change.',
    '보내는 사람이 {source} 주소를 사용해도 자산은 이 Quantum-Safe 주소로 들어옵니다. 보내는 주소의 유형은 바뀌지 않습니다.',
    '即使對方使用 {source} 地址，資產也會匯入此 Quantum-Safe 地址。對方的地址類型不會改變。'
  ],
  addressModePublic: ['public', '공개', '公開'],
  loadingPortfolioBalances: [
    'Loading balances from enabled networks.',
    '활성 네트워크의 잔액을 불러오는 중입니다.',
    '正在載入已啟用網路的餘額。'
  ],
  loadingActivity: ['Loading activity', '활동 불러오는 중', '正在載入交易紀錄'],
  recentActivity: ['Recent activity', '최근 활동', '近期交易紀錄'],
  more: ['More', '더 보기', '更多'],
  moreActivityOnExplorer: [
    'More activity on the block explorer',
    '블록 탐색기에서 활동 더 보기',
    '在區塊鏈瀏覽器查看更多交易紀錄'
  ],
  moreFundingActivity: [
    'More {source} activity',
    '{source} 활동 더 보기',
    '查看更多 {source} 交易紀錄'
  ],
  moreFundingActivityOnExplorer: [
    'More {source} activity on the block explorer',
    '블록 탐색기에서 {source} 활동 더 보기',
    '在區塊鏈瀏覽器查看更多 {source} 交易紀錄'
  ],
  sendFromFunding: ['Send from {source}', '{source}에서 전송', '從 {source} 發送'],
  receiveAtFunding: ['Receive at {source}', '{source} 주소로 받기', '以 {source} 地址接收'],
  swapFromFunding: ['Swap from {source}', '{source}에서 스왑', '從 {source} 兌換'],
  shieldFromFunding: ['Shield from {source}', '{source}에서 Shield', '從 {source} 執行 Shield'],
  moveToQuantumSafe: ['Move to Quantum-Safe', 'Quantum-Safe로 이동', '轉移至 Quantum-Safe'],
  copyFundingAddress: ['Copy {source} address', '{source} 주소 복사', '複製 {source} 地址'],
  zcashBalanceBreakdown: ['Zcash balance breakdown', 'Zcash 잔액 내역', 'Zcash 餘額明細']
} as const satisfies MessageCatalog
