import type { MessageCatalog } from '../translator'

export const accountMessages = {
  current: ['Current account', '현재 계정', '目前帳戶'],
  detailsTitle: ['Account Details', '계정 세부 정보', '帳戶詳情'],
  actions: ['Account actions for {name}', '{name} 계정 메뉴', '{name} 的帳戶操作'],
  moreActions: ['More account actions', '계정 작업 더 보기', '更多帳戶操作'],
  addresses: ['Addresses', '주소', '地址'],
  loadingWallets: ['Loading wallets', '지갑 불러오는 중', '正在載入錢包'],
  loadFailed: ['Unable to load accounts.', '계정을 불러오지 못했습니다.', '無法載入帳戶。'],
  noWallets: ['No wallets found', '지갑을 찾을 수 없습니다', '找不到錢包'],
  unavailable: ['Account unavailable', '계정을 사용할 수 없습니다', '帳戶無法使用'],
  walletGroup: ['Wallet group {name}', '지갑 그룹 {name}', '錢包群組 {name}'],
  hardwareWallet: ['{vendor} hardware wallet', '{vendor} 하드웨어 지갑', '{vendor} 硬體錢包'],
  expand: ['Expand {name}', '{name} 펼치기', '展開 {name}'],
  collapse: ['Collapse {name}', '{name} 접기', '收合 {name}'],
  pinned: ['Pinned', '고정됨', '已置頂'],
  hidden: ['Hidden ({count})', '숨김 ({count})', '已隱藏（{count}）'],
  pin: ['Pin to top', '상단에 고정', '置頂'],
  unpin: ['Unpin', '고정 해제', '取消置頂'],
  hideAccount: ['Hide account', '계정 숨기기', '隱藏帳戶'],
  showAccount: ['Show account', '계정 표시', '顯示帳戶'],
  updateFailed: ['Account update failed', '계정을 업데이트하지 못했습니다', '帳戶更新失敗'],
  totalHidden: ['Account total hidden', '계정 총액 숨김', '帳戶總額已隱藏'],
  totalUnavailable: [
    'Account total unavailable',
    '계정 총액을 확인할 수 없습니다',
    '無法取得帳戶總額'
  ],
  total: ['Account total {value}', '계정 총액 {value}', '帳戶總額 {value}'],
  estimatedTotal: [
    'Account total approximately {value}',
    '계정 총액 약 {value}',
    '帳戶總額約為 {value}'
  ],
  partialTotal: [
    'Based on loaded account balances',
    '불러온 계정 잔액 기준',
    '依已載入的帳戶餘額計算'
  ],
  addAccount: ['Add account', '계정 추가', '新增帳戶'],
  addAccountMenu: ['Add Account', '계정 추가', '新增帳戶'],
  adding: ['Adding...', '추가 중…', '正在新增…'],
  switchFailed: ['Unable to switch account', '계정을 전환하지 못했습니다', '無法切換帳戶'],
  setupIncomplete: ['Account setup incomplete', '계정 설정 미완료', '帳戶設定尚未完成'],
  selectionFailed: [
    'The account was created, but could not be selected. Please try again.',
    '계정을 만들었지만 선택하지 못했습니다. 다시 시도하세요.',
    '帳戶已建立，但無法選取。請再試一次。'
  ],
  setupFailed: [
    'Account setup did not finish. Please try again.',
    '계정 설정을 완료하지 못했습니다. 다시 시도하세요.',
    '帳戶設定未完成。請再試一次。'
  ],
  addWallet: ['Add wallet', '지갑 추가', '新增錢包'],
  addWalletButton: ['Add Wallet', '지갑 추가', '新增錢包'],
  backToAddWallet: ['Back to Add Wallet', '지갑 추가로 돌아가기', '返回新增錢包'],
  createNewWallet: ['Create New Wallet', '새 지갑 만들기', '建立新錢包'],
  createPhraseWallet: [
    'Create a new seed phrase wallet',
    '새 비밀 복구 구문으로 지갑 만들기',
    '使用新的助記詞建立錢包'
  ],
  importAccounts: [
    'Import accounts from another wallet',
    '다른 지갑에서 계정 가져오기',
    '從其他錢包匯入帳戶'
  ],
  importSingleChain: ['Import a single-chain account', '단일 체인 계정 가져오기', '匯入單鏈帳戶'],
  connectHardware: ['Connect a hardware wallet', '하드웨어 지갑 연결', '連接硬體錢包'],
  connectionMethods: [
    'Using a USB or a QR code',
    'USB 또는 QR 코드로 연결',
    '使用 USB 或 QR Code 連接'
  ],
  walletType: ['Wallet type', '지갑 유형', '錢包類型'],
  hardwareType: ['{vendor} (hardware)', '{vendor} (하드웨어)', '{vendor}（硬體）'],
  seedPhrase: ['Seed Phrase', '비밀 복구 구문', '助記詞'],
  walletName: ['Wallet name', '지갑 이름', '錢包名稱'],
  enterWalletName: ['Enter a wallet name', '지갑 이름을 입력하세요', '請輸入錢包名稱'],
  enterAccountName: ['Enter an account name', '계정 이름을 입력하세요', '請輸入帳戶名稱'],
  renameAccount: ['Rename account', '계정 이름 변경', '重新命名帳戶'],
  renameNamedAccount: ['Rename account {name}', '{name} 계정 이름 변경', '重新命名帳戶「{name}」'],
  renameNamedWallet: ['Rename wallet {name}', '{name} 지갑 이름 변경', '重新命名錢包「{name}」'],
  savingName: ['Saving name', '이름 저장 중', '正在儲存名稱'],
  renameAccountFailed: [
    'Unable to rename account',
    '계정 이름을 변경하지 못했습니다',
    '無法重新命名帳戶'
  ],
  renameWalletFailed: [
    'Unable to rename wallet',
    '지갑 이름을 변경하지 못했습니다',
    '無法重新命名錢包'
  ],
  deleteAccount: ['Delete Account', '계정 삭제', '刪除帳戶'],
  removeWallet: ['Remove wallet', '지갑 제거', '移除錢包'],
  removeAccount: ['Remove account', '계정 제거', '移除帳戶'],
  removeHardwareWarning: [
    'Remove "{name}" from this device? You will need to reconnect the hardware wallet to add it again.',
    '이 기기에서 “{name}” 지갑을 제거할까요? 다시 추가하려면 하드웨어 지갑을 다시 연결해야 합니다.',
    '要從這部裝置移除「{name}」嗎？若要重新新增，您必須再次連接硬體錢包。'
  ],
  removeAccountWarning: [
    'Remove "{name}"? This cannot be undone. If this is the only account in the wallet, the wallet will also be removed.',
    '“{name}” 계정을 제거할까요? 이 작업은 취소할 수 없습니다. 지갑에 이 계정만 있으면 지갑도 함께 제거됩니다.',
    '要移除「{name}」嗎？此操作無法復原。如果這是錢包中唯一的帳戶，錢包也會一併移除。'
  ],
  removeImportedWarning: [
    'Remove "{name}" from this device? You will need its private key to import it again.',
    '이 기기에서 “{name}” 계정을 제거할까요? 다시 가져오려면 이 계정의 개인 키가 필요합니다.',
    '要從這部裝置移除「{name}」嗎？若要重新匯入，您必須提供此帳戶的私鑰。'
  ],
  inventoryUnavailable: [
    'Wallet inventory is unavailable',
    '지갑 목록을 불러올 수 없습니다',
    '無法取得錢包清單'
  ],
  lastWallet: [
    'Cannot remove the last wallet. Use Reset Wallet instead.',
    '마지막 지갑은 제거할 수 없습니다. 대신 ‘지갑 초기화’를 사용하세요.',
    '無法移除最後一個錢包。請改用「重設錢包」。'
  ],
  removeWalletFailed: ['Unable to remove wallet', '지갑 제거 실패', '無法移除錢包'],
  walletNotRemoved: [
    'The wallet could not be removed.',
    '지갑을 제거하지 못했습니다.',
    '未能移除錢包。'
  ],
  removeAccountFailed: ['Unable to remove account', '계정 제거 실패', '無法移除帳戶'],
  accountNotRemoved: [
    'The account could not be removed.',
    '계정을 제거하지 못했습니다.',
    '未能移除帳戶。'
  ],
  verifyPhrase: ['Verify your secret phrase', '비밀 복구 구문 확인', '驗證助記詞'],
  verifyToRemove: [
    'Enter two words from your saved secret phrase to remove this wallet.',
    '이 지갑을 제거하려면 보관해 둔 비밀 복구 구문에서 단어 두 개를 입력하세요.',
    '若要移除此錢包，請輸入已備份的助記詞中的兩個單字。'
  ],
  viewSecretPhrase: ['View secret phrase', '비밀 복구 구문 보기', '查看助記詞'],
  addNetworks: ['Add networks', '네트워크 추가', '新增網路'],
  addNetworksTitle: ['Add Networks', '네트워크 추가', '新增網路'],
  availableNetworks: ['Available', '추가 가능', '可新增'],
  currentNetworks: ['Currently', '현재 사용 중', '目前使用中'],
  switchAndSave: ['Switch account and save', '계정 전환 후 저장', '切換帳戶並儲存'],
  accountChanged: [
    'Active account changed. Review networks and try again.',
    '사용 중인 계정이 변경되었습니다. 네트워크를 확인하고 다시 시도하세요.',
    '目前帳戶已變更。請確認網路後再試一次。'
  ],
  networksUpdated: ['Networks updated', '네트워크를 업데이트했습니다', '網路已更新'],
  networksFailed: [
    'Could not update account networks',
    '계정 네트워크를 업데이트하지 못했습니다',
    '無法更新帳戶網路'
  ],
  zcashHistory: ['Zcash history', 'Zcash 거래 내역', 'Zcash 交易紀錄'],
  newHistory: ['New', '신규', '全新'],
  firstTransaction: ['First ZEC transaction', '첫 ZEC 거래', '首筆 ZEC 交易'],
  firstTransactionDate: ['First ZEC transaction date', '첫 ZEC 거래일', '首筆 ZEC 交易日期'],
  selectFirstDate: [
    'Select the approximate date of the first ZEC transaction.',
    '첫 ZEC 거래의 대략적인 날짜를 선택하세요.',
    '請選擇首筆 ZEC 交易的大致日期。'
  ],
  zcashHeight: ['Zcash block height', 'Zcash 블록 높이', 'Zcash 區塊高度'],
  zcashBirthday: ['Zcash birthday height', 'Zcash 스캔 시작 블록 높이', 'Zcash 掃描起始區塊高度'],
  enterHeight: [
    'Enter a block height of {height} or later.',
    '{height} 이상의 블록 높이를 입력하세요.',
    '請輸入不低於 {height} 的區塊高度。'
  ],
  minimumHeight: [
    'Block height must be {height} or later.',
    '블록 높이는 {height} 이상이어야 합니다.',
    '區塊高度不得低於 {height}。'
  ],
  historyTitle: ['Zcash account history', 'Zcash 계정 거래 내역', 'Zcash 帳戶交易紀錄'],
  chooseHistory: [
    'Choose whether this Zcash account has received ZEC before.',
    '이 Zcash 계정으로 ZEC를 받은 적이 있는지 선택하세요.',
    '請選擇此 Zcash 帳戶是否曾收過 ZEC。'
  ],
  recoveryStart: [
    'When should recovery begin for this Zcash account?',
    '이 Zcash 계정의 거래 내역을 언제부터 복구할까요?',
    '要從何時開始復原此 Zcash 帳戶的交易紀錄？'
  ],
  receivedBefore: [
    'Has this account received ZEC before?',
    '이 계정으로 ZEC를 받은 적이 있나요?',
    '此帳戶曾收過 ZEC 嗎？'
  ],
  resyncZcash: ['Resync Zcash', 'Zcash 다시 동기화', '重新同步 Zcash'],
  syncPaused: [
    'Zcash sync is paused.',
    'Zcash 동기화가 일시 중지되었습니다.',
    'Zcash 同步已暫停。'
  ],
  syncSettings: ['Sync Settings', '동기화 설정', '同步設定'],
  earlierHistory: ['Earlier history', '이전 거래 내역', '較早的交易紀錄'],
  fullResync: ['Full resync', '전체 재동기화', '完整重新同步'],
  reviewFullResync: ['Review full resync', '전체 재동기화 검토', '檢視完整重新同步設定'],
  scanHistory: ['Scan earlier history', '이전 거래 내역 스캔', '掃描較早的交易紀錄'],
  resumeScan: ['Resume scan', '스캔 재개', '繼續掃描'],
  scanning: ['Scanning…', '스캔 중…', '掃描中…'],
  scanningHistory: ['Scanning earlier history', '이전 거래 내역 스캔 중', '正在掃描較早的交易紀錄'],
  historyScanPaused: [
    'Earlier history scan paused',
    '이전 거래 내역 스캔 일시 중지',
    '已暫停掃描較早的交易紀錄'
  ],
  historyScanComplete: [
    'Earlier history scan complete',
    '이전 거래 내역 스캔 완료',
    '已完成掃描較早的交易紀錄'
  ],
  scannedBlocks: [
    '{checked} / {total} blocks',
    '블록 {checked} / {total}개',
    '{checked} / {total} 個區塊'
  ],
  scanned: ['Scanned', '스캔 완료', '已掃描'],
  scannedDay: ['{date}, scanned', '{date}, 스캔 완료', '{date}，已掃描'],
  alreadyScanned: [
    'This day has already been scanned.',
    '이미 스캔한 날짜입니다.',
    '已掃描過此日期。'
  ],
  startFrom: ['Start from {date}', '{date}부터 시작', '從 {date} 開始'],
  scanRange: ['Scan range', '스캔 범위', '掃描範圍'],
  currentSyncStart: ['Current sync start', '현재 동기화 시작일', '目前的同步起始日期'],
  loadingDates: ['Loading dates…', '날짜 불러오는 중…', '正在載入日期…'],
  loadingHistory: [
    'Loading Zcash history',
    'Zcash 거래 내역 불러오는 중',
    '正在載入 Zcash 交易紀錄'
  ],
  historyUnavailable: [
    'Earlier history is unavailable for this account.',
    '이 계정의 이전 거래 내역을 불러올 수 없습니다.',
    '無法取得此帳戶較早的交易紀錄。'
  ],
  finishSync: [
    'Finish the current Zcash sync, then retry.',
    '현재 Zcash 동기화가 끝나면 다시 시도하세요.',
    '請等本次 Zcash 同步完成後再試。'
  ],
  loadSyncFailed: [
    'Unable to load Zcash sync status.',
    'Zcash 동기화 상태를 불러올 수 없습니다.',
    '無法載入 Zcash 同步狀態。'
  ],
  loadCoverageFailed: [
    'Unable to load scanned dates for this month.',
    '이 달에 스캔한 날짜를 불러올 수 없습니다.',
    '無法載入本月已掃描的日期。'
  ],
  checkDateFailed: [
    'Unable to check the selected date.',
    '선택한 날짜를 확인할 수 없습니다.',
    '無法確認所選日期。'
  ],
  startScanFailed: [
    'Unable to start the earlier history scan.',
    '이전 거래 내역 스캔을 시작할 수 없습니다.',
    '無法開始掃描較早的交易紀錄。'
  ],
  resumeScanFailed: [
    'Unable to resume the earlier history scan.',
    '이전 거래 내역 스캔을 재개할 수 없습니다.',
    '無法繼續掃描較早的交易紀錄。'
  ],
  recoveryDataChanged: [
    'Wallet data has changed. Close this page and try sending again.',
    '지갑 데이터가 변경되었습니다. 이 페이지를 닫고 다시 전송하세요.',
    '錢包資料已變更。請關閉此頁面後再試一次發送。'
  ],
  recoveryAccountChanged: [
    'Transaction account could not be verified. Resync it from Account details.',
    '거래 계정을 확인할 수 없습니다. 계정 세부 정보에서 다시 동기화하세요.',
    '無法驗證交易帳戶。請從帳戶詳細資料重新同步。'
  ],
  resync: ['Resync', '다시 동기화', '重新同步'],
  resyncWarning: [
    'Full resync rebuilds every Zcash account in this wallet. Choose a start before the earliest Zcash transaction in any account.',
    '이 지갑의 모든 Zcash 계정 데이터를 다시 구성합니다. 모든 계정 중 가장 이른 Zcash 거래보다 앞선 시점을 선택하세요.',
    '完整重新同步會重建此錢包中所有 Zcash 帳戶的資料。請選擇早於所有帳戶首筆 Zcash 交易的起點。'
  ],
  resyncTip: [
    'Current chain tip: #{height}. Use a lower height to recover earlier transactions.',
    '현재 최신 블록: #{height}. 이전 거래를 복구하려면 더 낮은 높이를 입력하세요.',
    '目前最新區塊：#{height}。請輸入較低的高度以復原較早的交易。'
  ],
  resyncStartRequired: [
    'Enter the earliest wallet birthday height or select a date.',
    '지갑의 가장 이른 시작 블록 높이를 입력하거나 날짜를 선택하세요.',
    '請輸入錢包最早的起始區塊高度，或選擇日期。'
  ],
  birthdayHeight: ['Birthday Height', '시작 블록 높이', '起始區塊高度'],
  byDate: ['By Date', '날짜로 지정', '依日期'],
  resyncHeight: [
    'Zcash resync block height',
    'Zcash 재동기화 시작 블록 높이',
    'Zcash 重新同步起始區塊高度'
  ],
  heightExample: ['e.g. 1000000', '예: 1000000', '例如 1000000'],
  invalidHeight: [
    'Enter a valid whole-number Zcash block height.',
    '유효한 Zcash 블록 높이를 정수로 입력하세요.',
    '請輸入有效的 Zcash 區塊高度，須為整數。'
  ],
  creationDate: ['Wallet creation date', '지갑 생성일', '錢包建立日期'],
  selectCreationDate: ['Select wallet creation date', '지갑 생성일 선택', '選擇錢包建立日期'],
  privateKeyMenu: ['Private Key', '개인 키', '私鑰'],
  privateKey: ['Private key', '개인 키', '私鑰'],
  importPrivateKeyMenu: ['Import Private Key', '개인 키 가져오기', '匯入私鑰'],
  importPrivateKey: ['Import private key', '개인 키 가져오기', '匯入私鑰'],
  enterPrivateKey: [
    'Paste or type in your private key',
    '개인 키를 붙여넣거나 입력하세요',
    '請貼上或輸入私鑰'
  ],
  hidePrivateKey: ['Hide private key', '개인 키 숨기기', '隱藏私鑰'],
  showPrivateKey: ['Show private key', '개인 키 표시', '顯示私鑰'],
  detectedNetwork: ['Detected network', '감지된 네트워크', '偵測到的網路'],
  importAs: ['Import as', '가져올 네트워크', '匯入網路'],
  networkNotDetected: ['Network not detected', '네트워크를 감지하지 못했습니다', '未偵測到網路'],
  chooseKeyNetwork: [
    'Choose the network this key came from',
    '이 키를 가져온 네트워크를 선택하세요',
    '請選擇此私鑰的來源網路'
  ],
  change: ['Change', '변경', '變更'],
  evmDescription: [
    'Ethereum and compatible networks',
    'Ethereum 및 호환 네트워크',
    'Ethereum 及相容網路'
  ],
  bitcoinDescription: [
    'Current Bitcoin network mode',
    '현재 Bitcoin 네트워크 모드',
    '目前的 Bitcoin 網路模式'
  ],
  solanaDescription: [
    'Solana Devnet in Testnet Mode',
    '테스트넷 모드에서는 Solana Devnet 사용',
    '測試網模式使用 Solana Devnet'
  ],
  nearDescription: [
    'NEAR Testnet in Testnet Mode',
    '테스트넷 모드에서는 NEAR Testnet 사용',
    '測試網模式使用 NEAR Testnet'
  ],
  ambiguousKey: [
    'A 32-byte hex key can be used by multiple networks. Noir Wallet defaults it to EVM.',
    '32바이트 16진수 키는 여러 네트워크에서 사용할 수 있습니다. Noir Wallet은 기본적으로 EVM을 선택합니다.',
    '32 位元組的十六進位私鑰可用於多個網路。Noir Wallet 預設選擇 EVM。'
  ],
  evmAvailability: [
    'Available on {count} EVM networks',
    'EVM 네트워크 {count}개에서 사용 가능',
    '可在 {count} 個 EVM 網路上使用'
  ],
  bitcoinFormats: [
    'Native SegWit · {count} additional Bitcoin address formats',
    'Native SegWit 외 Bitcoin 주소 형식 {count}개',
    'Native SegWit 及其他 {count} 種 Bitcoin 地址格式'
  ],
  activeNetwork: [
    'Available on the active {network} network',
    '현재 {network} 네트워크에서 사용 가능',
    '可在目前的 {network} 網路上使用'
  ],
  previewFailed: ['Private-key preview failed', '개인 키 미리보기 실패', '私鑰預覽失敗'],
  previewMismatch: [
    'Private-key preview does not match the selected network',
    '개인 키 미리보기가 선택한 네트워크와 일치하지 않습니다',
    '私鑰預覽與所選網路不符'
  ],
  importFailed: [
    'Private-key Wallet import failed',
    '개인 키로 지갑을 가져오지 못했습니다',
    '無法使用私鑰匯入錢包'
  ],
  exportPrivateKey: ['Export private key', '개인 키 내보내기', '匯出私鑰'],
  addressType: ['Address type', '주소 유형', '地址類型'],
  enterPassword: ['Enter password', '비밀번호 입력', '輸入密碼'],
  walletPassword: ['Wallet password', '지갑 비밀번호', '錢包密碼'],
  noExportableAccount: [
    'No exportable account is available.',
    '개인 키를 내보낼 수 있는 계정이 없습니다.',
    '沒有可匯出私鑰的帳戶。'
  ],
  revealPrivateKey: ['Reveal private key', '개인 키 표시', '顯示私鑰'],
  exportFailed: ['Private-key export failed', '개인 키 내보내기 실패', '私鑰匯出失敗'],
  invalidExport: [
    'Private-key export response is invalid',
    '개인 키 내보내기 응답이 올바르지 않습니다',
    '私鑰匯出回應無效'
  ],
  privateKeyWarning: [
    'Never share this private key. Anyone with it can permanently move the assets for this account.',
    '이 개인 키를 절대 공유하지 마세요. 키를 가진 사람은 누구나 이 계정의 자산을 옮길 수 있으며, 이체를 되돌릴 수 없습니다.',
    '切勿分享此私鑰。任何取得私鑰的人都能轉走此帳戶的資產，且轉帳無法撤銷。'
  ],
  hide: ['Hide', '숨기기', '隱藏'],
  reveal: ['Reveal', '표시', '顯示'],
  copyPrivateKey: ['Copy private key', '개인 키 복사', '複製私鑰'],
  exportViewingKey: ['Export Zcash Viewing Key', 'Zcash 조회 키 내보내기', '匯出 Zcash 檢視金鑰'],
  viewingKeyTitle: [
    'Unified Full Viewing Key (UFVK)',
    '통합 전체 조회 키 (UFVK)',
    '統一完整檢視金鑰（UFVK）'
  ],
  viewingKeyUnavailable: [
    'The Zcash viewing key is unavailable for this account.',
    '이 계정에서는 Zcash 조회 키를 사용할 수 없습니다.',
    '此帳戶無法使用 Zcash 檢視金鑰。'
  ],
  viewingKeyFailed: [
    'Could not export the Zcash viewing key.',
    'Zcash 조회 키를 내보내지 못했습니다.',
    '無法匯出 Zcash 檢視金鑰。'
  ],
  viewingKeyExpired: [
    'Reopen the Zcash viewing key export to continue.',
    '계속하려면 Zcash 조회 키 내보내기 화면을 다시 여세요.',
    '請重新開啟 Zcash 檢視金鑰匯出頁面以繼續。'
  ],
  viewingKeyWarning: [
    'Anyone with this viewing key can see past and future shielded transactions for this account, including amounts and readable memos. The key is read-only.',
    '이 조회 키를 가진 사람은 누구나 이 계정의 과거와 향후 보호 거래를 볼 수 있으며, 금액과 읽을 수 있는 메모도 확인할 수 있습니다. 이 키는 읽기 전용입니다.',
    '任何持有此檢視金鑰的人都能查看此帳戶過去及未來的隱私交易，包括金額及可讀取的備註。此金鑰僅供檢視。'
  ],
  copyViewingKey: ['Copy viewing key', '조회 키 복사', '複製檢視金鑰'],
  revealViewingKey: ['Reveal viewing key', '조회 키 표시', '顯示檢視金鑰'],
  accountType: ['Account type', '계정 유형', '帳戶類型'],
  chooseSource: ['Choose source account', '출금 계정 선택', '選擇來源帳戶'],
  chooseForAction: [
    'Choose an account for this action',
    '이 작업에 사용할 계정을 선택하세요',
    '請選擇要用於此操作的帳戶'
  ],
  source: ['Source account', '출금 계정', '來源帳戶'],
  publicAccount: ['Public account', '공개 계정', '公開帳戶'],
  incognitoAccount: ['Incognito account', 'Incognito 계정', 'Incognito 帳戶'],
  notAvailable: ['Not available', '사용 불가', '無法使用'],
  addressUnavailable: ['Address unavailable', '주소를 사용할 수 없습니다', '地址無法使用'],
  customAddress: ['Custom address', '사용자 지정 주소', '自訂地址'],
  transferToIncognito: ['Transfer to Incognito', 'Incognito로 이체', '轉帳至 Incognito'],
  enableIncognito: ['Enable Incognito', 'Incognito 활성화', '啟用 Incognito'],
  enableFailed: [
    'Unable to enable Incognito.',
    'Incognito를 활성화하지 못했습니다.',
    '無法啟用 Incognito。'
  ],
  incognitoDescription: [
    'Create an Incognito account to keep your DeFi positions separate from your public wallet. The same recovery phrase backs up both accounts.',
    'Incognito 계정을 만들어 DeFi 포지션을 공개 지갑과 분리하세요. 두 계정은 같은 비밀 복구 구문으로 백업됩니다.',
    '建立 Incognito 帳戶，將 DeFi 部位與公開錢包分開。兩個帳戶使用同一組助記詞備份。'
  ],
  creating: ['Creating…', '만드는 중…', '建立中…'],
  createNow: ['Create Now', '지금 만들기', '立即建立'],
  receivingTitle: ['Receiving Address', '받는 주소', '收款地址'],
  receivingQr: ['Receiving address QR code', '받는 주소 QR 코드', '收款地址 QR Code']
} as const satisfies MessageCatalog
