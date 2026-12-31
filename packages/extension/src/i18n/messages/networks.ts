import type { MessageCatalog } from '../translator'

export const networksMessages = {
  savedReconnect: [
    'Saved. The active wallet will use this setting after it reconnects.',
    '저장했습니다. 현재 지갑이 다시 연결되면 설정이 적용됩니다.',
    '已儲存。目前的錢包重新連線後將套用此設定。'
  ],
  required: ['Required', '필수 입력 항목입니다', '必填'],
  invalidField: ['Check this value', '입력한 값을 확인하세요', '請檢查輸入的值'],
  invalidChainId: [
    'Enter a positive decimal chain ID',
    '체인 ID를 양의 십진 정수로 입력하세요',
    '請輸入十進位正整數作為鏈 ID'
  ],
  fixedChainId: ['Chain ID cannot be changed', '체인 ID는 변경할 수 없습니다', '無法變更鏈 ID'],
  builtInChain: ['This chain is built in', '기본 제공 체인입니다', '此鏈已內建'],
  builtInMainnet: [
    'This chain is built in on Mainnet',
    '메인넷에 기본 제공되는 체인입니다',
    '此鏈已內建於主網'
  ],
  builtInTestnet: [
    'This chain is built in on Testnet',
    '테스트넷에 기본 제공되는 체인입니다',
    '此鏈已內建於測試網'
  ],
  invalidDecimals: [
    'Enter a number from 0 to 255',
    '0에서 255 사이의 숫자를 입력하세요',
    '請輸入 0 至 255 的數字'
  ],
  invalidServiceUrl: [
    'Enter an HTTPS URL without credentials, query parameters or a fragment.',
    '인증 정보, 쿼리 매개변수, 프래그먼트가 없는 HTTPS URL을 입력하세요.',
    '請輸入不含登入資訊、查詢參數或片段的 HTTPS 網址。'
  ],
  invalidLabel: [
    'Enter a valid name of up to 64 characters.',
    '유효한 이름을 64자 이내로 입력하세요.',
    '請輸入不超過 64 個字元的有效名稱。'
  ],
  invalidSymbol: [
    'Enter a valid symbol of up to 16 characters.',
    '유효한 심볼을 16자 이내로 입력하세요.',
    '請輸入不超過 16 個字元的有效代號。'
  ],
  presetRpc: [
    'Select this RPC from the presets.',
    '기본 제공 목록에서 이 RPC를 선택하세요.',
    '請從預設清單中選擇此 RPC。'
  ],
  wrongRpcChain: [
    'This RPC belongs to a different network.',
    '다른 네트워크의 RPC입니다.',
    '此 RPC 屬於其他網路。'
  ],
  rpcUnreachable: [
    'Could not verify this RPC. Check the URL and try again.',
    'RPC를 확인할 수 없습니다. URL을 확인하고 다시 시도하세요.',
    '無法驗證此 RPC。請檢查網址後再試一次。'
  ],
  settingsChanged: [
    'Network settings changed. Reopen settings and try again.',
    '네트워크 설정이 변경되었습니다. 설정을 다시 열고 시도하세요.',
    '網路設定已變更。請重新開啟設定後再試一次。'
  ],
  pendingTransactions: [
    'Complete pending transactions before removing this network.',
    '대기 중인 트랜잭션을 완료한 후 네트워크를 제거하세요.',
    '請先完成待處理的交易，再移除此網路。'
  ],
  broadcastFirst: [
    'Broadcast the signed EVM transaction first.',
    '서명한 EVM 트랜잭션을 먼저 전송하세요.',
    '請先廣播已簽署的 EVM 交易。'
  ],
  recoverFirst: [
    'Recover the signed EVM transaction before switching networks.',
    '네트워크를 전환하기 전에 서명한 EVM 트랜잭션을 복구하세요.',
    '請先復原已簽署的 EVM 交易，再切換網路。'
  ],
  duplicateNode: [
    'This node is already available.',
    '이미 사용 가능한 노드입니다.',
    '此節點已在清單中。'
  ],
  editNetwork: ['Edit Network', '네트워크 편집', '編輯網路'],
  addNetwork: ['Add Network', '네트워크 추가', '新增網路'],
  saveNetwork: ['Save Network', '네트워크 저장', '儲存網路'],
  removeNetwork: ['Remove Network', '네트워크 제거', '移除網路'],
  details: ['Network Details', '네트워크 상세 정보', '網路詳情'],
  options: ['Network options', '네트워크 옵션', '網路選項'],
  customNetworks: ['Custom networks', '사용자 지정 네트워크', '自訂網路'],
  builtInNetworks: ['Built-in networks', '기본 제공 네트워크', '內建網路'],
  builtIn: ['Built in', '기본 제공', '內建'],
  configure: ['Configure {name} network', '{name} 네트워크 설정', '設定 {name} 網路'],
  networkName: ['Network name', '네트워크 이름', '網路名稱'],
  chainId: ['Chain ID', '체인 ID', '鏈 ID'],
  currency: ['Currency', '통화', '幣別'],
  currencyName: ['Native currency name', '기본 통화 이름', '原生幣名稱'],
  symbol: ['Symbol', '심볼', '代號'],
  decimals: ['Decimals', '소수 자릿수', '小數位數'],
  defaultRpcUrl: ['Default RPC URL', '기본 RPC 주소', '預設 RPC 網址'],
  explorerUrl: ['Explorer URL', '탐색기 URL', '區塊瀏覽器網址'],
  optional: ['Optional', '선택 사항', '選填'],
  alreadyAdded: ['This chain is already added', '이미 추가된 체인입니다', '已新增此鏈'],
  loadFailed: ['Could not load networks', '네트워크를 불러오지 못했습니다', '無法載入網路'],
  saveFailed: ['Could not save network', '네트워크를 저장하지 못했습니다', '無法儲存網路'],
  removeFailed: ['Could not remove network', '네트워크를 제거하지 못했습니다', '無法移除網路'],
  removeNamed: ['Remove {name}', '{name} 제거', '移除 {name}'],
  confirmRemoval: ['Remove {name}?', '{name} 제거할까요?', '要移除 {name} 嗎？'],
  removeActiveNetwork: [
    'Connected sites will be disconnected and the default EVM network will become active.',
    '연결된 사이트와의 연결이 해제되고 기본 EVM 네트워크로 전환됩니다.',
    '將中斷與已連線網站的連線，並切換至預設 EVM 網路。'
  ],
  removeNetworkDescription: [
    'This removes the network and disconnects its connected sites.',
    '이 네트워크가 제거되고 연결된 사이트와의 연결이 해제됩니다.',
    '將移除此網路，並中斷與此網路上已連線網站的連線。'
  ],

  explorer: ['Block Explorer', '블록 탐색기', '區塊瀏覽器'],
  notConfigured: ['Not configured', '설정되지 않음', '尚未設定'],
  namedExplorer: ['{name} Explorer', '{name} 탐색기', '{name} 區塊瀏覽器'],
  customExplorer: ['Custom Explorer', '사용자 지정 탐색기', '自訂區塊瀏覽器'],
  customExplorerName: ['Custom explorer name', '사용자 지정 탐색기 이름', '自訂區塊瀏覽器名稱'],
  nameOptional: ['Name (optional)', '이름 (선택 사항)', '名稱（選填）'],
  namedExplorerUrl: ['{name} explorer URL', '{name} 탐색기 URL', '{name} 區塊瀏覽器網址'],
  transactionPath: ['Transaction path', '트랜잭션 경로', '交易路徑'],
  explorerPresets: ['Explorer presets', '기본 제공 탐색기', '預設區塊瀏覽器'],
  useExplorer: ['Use {name} explorer', '{name} 탐색기 사용', '使用 {name} 區塊瀏覽器'],
  saveExplorer: ['Save Explorer', '탐색기 저장', '儲存區塊瀏覽器'],
  explorerUnavailable: [
    'Explorer Settings Unavailable',
    '탐색기 설정을 사용할 수 없습니다',
    '無法使用區塊瀏覽器設定'
  ],
  explorerUpdated: ['Explorer updated', '탐색기를 업데이트했습니다', '已更新區塊瀏覽器'],
  explorerFailed: ['Explorer Update Failed', '탐색기 업데이트 실패', '區塊瀏覽器更新失敗'],
  checkExplorer: [
    'Check the explorer URL and path.',
    '탐색기 URL과 경로를 확인하세요.',
    '請檢查區塊瀏覽器的網址和路徑。'
  ],

  rpcEndpoint: ['RPC Endpoint', 'RPC 엔드포인트', 'RPC 端點'],
  customRpc: ['Custom RPC', '사용자 지정 RPC', '自訂 RPC'],
  useRpc: ['Use {name} RPC', '{name} RPC 사용', '使用 {name} RPC'],
  noCustomEndpoints: [
    'No custom endpoints saved.',
    '저장된 사용자 지정 엔드포인트가 없습니다.',
    '尚未儲存自訂端點。'
  ],
  rpcSaved: ['RPC Saved', 'RPC를 저장했습니다', '已儲存 RPC'],
  rpcSelected: ['{name} is now selected', '{name} 선택 완료', '已選取 {name}'],
  autoRpcEnabled: ['Auto RPC Enabled', '자동 RPC를 켰습니다', '已啟用自動 RPC'],
  rpcUnavailable: [
    'RPC Settings Unavailable',
    'RPC 설정을 사용할 수 없습니다',
    '無法使用 RPC 設定'
  ],
  updateRpcFailed: [
    'Could not update RPC settings.',
    'RPC 설정을 업데이트하지 못했습니다.',
    '無法更新 RPC 設定。'
  ],
  managedEndpoints: [
    '{network} will use available managed endpoints.',
    '{network}에서 사용 가능한 관리형 엔드포인트를 사용합니다.',
    '{network} 將使用可用的受管端點。'
  ],
  preferredEndpoint: [
    '{network} will prefer the selected endpoint.',
    '{network}에서 선택한 엔드포인트를 우선 사용합니다.',
    '{network} 將優先使用所選端點。'
  ],
  rpcRemoved: ['Custom RPC Removed', '사용자 지정 RPC를 제거했습니다', '已移除自訂 RPC'],
  rpcInUse: ['{name} is now in use', '현재 {name} 사용 중', '正在使用 {name}'],
  auto: ['Auto', '자동', '自動'],
  default: ['Default', '기본값', '預設'],
  autoZcashRpc: ['Use automatic Zcash RPC', '자동 Zcash RPC 사용', '使用自動 Zcash RPC'],
  autoRpc: ['Use automatic RPC', '자동 RPC 사용', '使用自動 RPC'],
  startsWith: ['Starts with {name}', '{name} 먼저 사용', '優先使用 {name}'],
  addRpc: ['Add {name} RPC', '{name} RPC 추가', '新增 {name} RPC'],
  zcashMainnet: ['Zcash Mainnet', 'Zcash 메인넷', 'Zcash 主網'],
  zcashTestnet: ['Zcash Testnet', 'Zcash 테스트넷', 'Zcash 測試網'],
  zcashEndpoint: [
    '{network} gRPC-Web endpoint.',
    '{network} gRPC-Web 엔드포인트입니다.',
    '{network} gRPC-Web 端點。'
  ],
  httpsEndpoint: [
    'HTTPS endpoint. Localhost HTTP is allowed.',
    'HTTPS 엔드포인트를 입력하세요. 로컬 호스트에서는 HTTP도 사용할 수 있습니다.',
    '請輸入 HTTPS 端點。localhost 可使用 HTTP。'
  ],
  customRpcName: ['Custom RPC name', '사용자 지정 RPC 이름', '自訂 RPC 名稱'],
  rpcUrl: ['{name} RPC URL', '{name} RPC 주소', '{name} RPC 網址'],
  providerPresets: ['Provider presets', '기본 제공업체', '預設服務提供者'],
  verifyAdd: ['Verify & Add', '확인 후 추가', '驗證並新增'],
  removeRpc: ['Remove Custom RPC?', '사용자 지정 RPC를 제거할까요?', '要移除自訂 RPC 嗎？'],
  removeActiveRpc: [
    'The active endpoint will be removed. The default RPC will be used.',
    '현재 사용 중인 엔드포인트가 제거되고 기본 RPC로 전환됩니다.',
    '將移除目前使用的端點，改用預設 RPC。'
  ],
  removeSavedRpc: [
    'This endpoint will be removed from your saved RPC list.',
    '저장된 RPC 목록에서 이 엔드포인트를 제거합니다.',
    '將從已儲存的 RPC 清單中移除此端點。'
  ],

  zeroIndexerNodes: ['ZeroIndexer Nodes', 'ZeroIndexer 노드', 'ZeroIndexer 節點'],
  refreshNodes: ['Refresh broadcast nodes', '브로드캐스트 노드 새로고침', '重新整理廣播節點'],
  loadingNodes: ['Loading broadcast nodes', '브로드캐스트 노드 불러오는 중', '正在載入廣播節點'],
  loadNodesFailed: [
    'Could not load broadcast nodes',
    '브로드캐스트 노드를 불러오지 못했습니다',
    '無法載入廣播節點'
  ],
  updateNodeFailed: [
    'Could not update broadcast node',
    '브로드캐스트 노드를 업데이트하지 못했습니다',
    '無法更新廣播節點'
  ],
  customNodes: ['Custom Nodes', '사용자 지정 노드', '自訂節點'],
  addNode: ['Add Broadcast Node', '브로드캐스트 노드 추가', '新增廣播節點'],
  addPrivateNode: [
    'Add a private broadcast node',
    '비공개 브로드캐스트 노드 추가',
    '新增私人廣播節點'
  ],
  nodeName: ['Node name', '노드 이름', '節點名稱'],
  nodeUrl: ['Node URL', '노드 URL', '節點網址'],
  enterUrl: ['Enter a URL', 'URL을 입력하세요', '請輸入網址'],
  invalidNodeUrl: [
    'Enter a valid HTTPS URL without credentials, query, or fragment',
    '인증 정보, 쿼리, 프래그먼트가 없는 올바른 HTTPS URL을 입력하세요',
    '請輸入有效的 HTTPS 網址，不含登入資訊、查詢參數或片段'
  ],
  switchToAuto: ['Auto will be selected.', '자동으로 전환됩니다.', '將切換為自動選取。'],
  removeSavedNode: [
    'Remove this saved node?',
    '저장된 이 노드를 제거할까요?',
    '要移除此已儲存的節點嗎？'
  ],

  manageTokens: ['Manage Tokens', '토큰 관리', '管理代幣'],
  searchOrAddTokens: ['Search or add tokens', '토큰 검색 또는 추가', '搜尋或新增代幣'],
  manageTokensNetwork: ['Manage Tokens network', '토큰 관리 네트워크', '管理代幣的網路'],
  loadingCustomTokens: [
    'Loading custom Tokens',
    '사용자 지정 토큰 불러오는 중',
    '正在載入自訂代幣'
  ],
  loadTokensFailed: [
    'Custom Tokens could not be loaded.',
    '사용자 지정 토큰을 불러오지 못했습니다.',
    '無法載入自訂代幣。'
  ],
  noNetworkTokens: ['No Tokens on this network', '이 네트워크에 토큰이 없습니다', '此網路沒有代幣'],
  noMatchingTokens: ['No matching Tokens', '일치하는 토큰이 없습니다', '找不到符合的代幣'],
  noTokens: ['No Tokens found', '토큰을 찾을 수 없습니다', '找不到代幣'],
  noShieldTokens: [
    'No Shield tokens found',
    'Shield 토큰을 찾을 수 없습니다',
    '找不到 Shield 代幣'
  ],
  detected: ['Detected', '감지됨', '已偵測'],
  enableToken: [
    'Enable {symbol} on {network}',
    '{network}에서 {symbol} 활성화',
    '在 {network} 啟用 {symbol}'
  ],
  disableToken: [
    'Disable {symbol} on {network}',
    '{network}에서 {symbol} 비활성화',
    '在 {network} 停用 {symbol}'
  ],
  addTokenFailed: ['Token Could Not Be Added', '토큰을 추가하지 못했습니다', '無法新增代幣'],
  removeTokenDescription: [
    'This only hides the Token from Noir Wallet. It does not move or delete your balance.',
    'Noir Wallet에서 이 토큰만 숨깁니다. 잔액은 이동하거나 삭제하지 않습니다.',
    '這只會在 Noir Wallet 中隱藏此代幣，不會轉移或刪除您的餘額。'
  ],
  tokenRemoved: ['Token Removed', '토큰 제거 완료', '已移除代幣'],
  removedFromWallet: [
    '{symbol} was removed from your wallet.',
    '지갑에서 {symbol} 토큰을 제거했습니다.',
    '已從錢包移除 {symbol}。'
  ],
  removeTokenFailed: ['Token Could Not Be Removed', '토큰을 제거하지 못했습니다', '無法移除代幣'],
  changeVisibilityFailed: [
    'Token Visibility Could Not Be Changed',
    '토큰 표시 설정을 변경하지 못했습니다',
    '無法變更代幣顯示設定'
  ],
  enableTokenFailed: ['Token Could Not Be Enabled', '토큰을 활성화하지 못했습니다', '無法啟用代幣'],

  zcashAccount: ['Zcash account', 'Zcash 계정', 'Zcash 帳戶'],
  zcashUnavailable: [
    'Zcash is not available for this account.',
    '이 계정에서는 Zcash를 사용할 수 없습니다.',
    '此帳戶無法使用 Zcash。'
  ],
  addressesFailed: [
    'Unable to load Zcash addresses for this account.',
    '이 계정의 Zcash 주소를 불러오지 못했습니다.',
    '無法載入此帳戶的 Zcash 地址。'
  ],
  syncStart: ['Sync start', '동기화 시작 지점', '同步起點'],
  birthdayDate: ['Birthday date', '시작 날짜', '起始日期'],
  birthdayHeight: ['Birthday height', '시작 블록 높이', '起始區塊高度'],
  copyBirthdayHeight: ['Copy birthday height', '시작 블록 높이 복사', '複製起始區塊高度'],
  birthdayBackup: ['Birthday Backup', '동기화 시작점 백업', '同步起點備份'],
  birthdayBackupOn: [
    'Birthday Backup is on by default',
    '동기화 시작점 백업은 기본으로 켜져 있습니다',
    '同步起點備份預設開啟'
  ],
  birthdayBackupPrivacy: [
    'The server stores your encrypted sync start and cannot read it. The server can see your transparent address and IP address. Your recovery phrase, private keys, and viewing keys are never sent. Turning off backup does not delete saved data.',
    '서버는 암호화된 동기화 시작점을 저장하며 그 내용을 읽을 수 없습니다. 서버에는 투명 주소와 IP 주소가 표시됩니다. 복구 구문, 개인 키, 조회 키는 전송되지 않습니다. 백업을 꺼도 저장된 데이터는 삭제되지 않습니다.',
    '伺服器會儲存加密的同步起點，且無法讀取其內容。伺服器可見您的透明地址及 IP 位址。助記詞、私鑰和檢視金鑰不會傳送。關閉備份不會刪除已儲存的資料。'
  ],
  manageBirthdayBackup: ['Manage backup', '백업 관리', '管理備份'],
  birthdayBackupLoadFailed: [
    'Could not load your backup setting.',
    '백업 설정을 불러오지 못했습니다.',
    '無法載入備份設定。'
  ],
  birthdayBackupSaveFailed: [
    'Could not change your backup setting.',
    '백업 설정을 변경하지 못했습니다.',
    '無法變更備份設定。'
  ],
  copyAddressWithValue: [
    'Copy {type} address: {address}',
    '{type} 주소 복사: {address}',
    '複製{type}地址：{address}'
  ],
  preparingAddress: ['Preparing address...', '주소 준비 중…', '正在準備地址…'],
  waitingForSync: ['Waiting for sync...', '동기화 대기 중…', '正在等待同步…'],
  generatingAddress: ['Generating address...', '주소 생성 중…', '正在產生地址…'],
  generateShieldedAddress: [
    'Generate new shielded address',
    '새 보호 주소 생성',
    '產生新的隱私地址'
  ],
  shieldAddressHistory: ['Shield address history', 'Shield 주소 내역', 'Shield 地址紀錄'],
  generateFailed: [
    'Could not generate a Shield address.',
    'Shield 주소를 생성하지 못했습니다.',
    '無法產生 Shield 地址。'
  ],
  selectAddressFailed: [
    'Could not select this address.',
    '이 주소를 선택하지 못했습니다.',
    '無法選擇此地址。'
  ],
  derivationPath: ['Derivation path', '파생 경로', '衍生路徑'],
  accountPath: ['Account derivation path', '계정 파생 경로', '帳戶衍生路徑'],
  copyAccountPath: [
    'Copy Zcash account derivation path',
    'Zcash 계정 파생 경로 복사',
    '複製 Zcash 帳戶衍生路徑'
  ],
  transparentPath: [
    'Transparent address derivation path',
    '투명 주소 파생 경로',
    '透明地址衍生路徑'
  ],
  copyTransparentPath: [
    'Copy Zcash transparent address derivation path',
    'Zcash 투명 주소 파생 경로 복사',
    '複製 Zcash 透明地址衍生路徑'
  ],
  registrationDate: ['Registration Date', '지갑 생성일', '錢包建立日期'],
  creationDateHint: [
    'Approximate date when this wallet was first created. Defaults to today; choose an earlier date if the wallet is older.',
    '이 지갑을 처음 만든 대략적인 날짜입니다. 기본값은 오늘입니다. 이전에 만든 지갑이라면 더 이른 날짜를 선택하세요.',
    '這是首次建立此錢包的大約日期，預設為今天。若錢包是在今天之前建立的，請選擇較早的日期。'
  ],
  heightHint: [
    'The block height when this wallet was created.',
    '이 지갑을 만들었을 때의 블록 높이입니다.',
    '建立此錢包時的區塊高度。'
  ],
  heightFailed: [
    'Failed to fetch block height for this date. Please check your connection.',
    '해당 날짜의 블록 높이를 가져오지 못했습니다. 네트워크 연결을 확인하세요.',
    '無法取得此日期的區塊高度。請檢查網路連線。'
  ]
} as const satisfies MessageCatalog
