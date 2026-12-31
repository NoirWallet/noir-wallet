import type { MessageCatalog } from '../translator'

export const hardwareMessages = {
  ledgerSigning: ['Ledger signing', 'Ledger 서명', 'Ledger 簽署'],
  connectLedger: ['Connect Ledger', 'Ledger 연결', '連接 Ledger'],
  addLedgerNetworks: ['Add Ledger Networks', 'Ledger 네트워크 추가', '新增 Ledger 網路'],
  chains: ['Chains', '체인', '區塊鏈'],
  added: ['Added', '추가됨', '已新增'],
  ledgerNetworksAdded: [
    'Ledger networks added',
    'Ledger 네트워크가 추가되었습니다',
    '已新增 Ledger 網路'
  ],
  ledgerWalletAdded: ['Ledger account added', 'Ledger 계정이 추가되었습니다', '已新增 Ledger 帳戶'],
  walletCheckFailed: ['Wallet check failed', '지갑 확인 실패', '錢包檢查失敗'],
  extendIncognito: ['Add Incognito network', 'Incognito 네트워크 추가', '新增 Incognito 網路'],
  verifyNear: ['Enable NEAR Incognito', 'NEAR Incognito 활성화', '啟用 NEAR Incognito'],
  verifyNearOffline: [
    'Sign a 0 NEAR transfer to yourself and a NEP-413 message offline. Reconnect to save the verified address. Nothing will be broadcast.',
    '자신에게 보내는 0 NEAR 전송과 NEP-413 메시지에 오프라인으로 서명한 후 다시 연결해 주소를 저장하세요. 네트워크에 전송하지 않습니다.',
    '離線簽署一筆給自己的 0 NEAR 轉帳和 NEP-413 訊息。重新連線後儲存已驗證的地址。不會廣播。'
  ],
  verifyNearTransaction: [
    'Sign the offline 0 NEAR transfer',
    '오프라인 0 NEAR 전송에 서명하세요',
    '請簽署離線 0 NEAR 轉帳'
  ],
  verifyNearMessage: [
    'Sign the NEP-413 test message',
    'NEP-413 테스트 메시지에 서명하세요',
    '請簽署 NEP-413 測試訊息'
  ],
  verifyNearReconnect: [
    'Both signatures verified. Reconnect your Ledger to check the address again.',
    '서명 두 개를 확인했습니다. Ledger를 다시 연결해 주소를 확인하세요.',
    '兩項簽名已驗證。請重新連接 Ledger 以核對地址。'
  ],
  verifyNearDone: [
    'NEAR Incognito enabled.',
    'NEAR Incognito가 활성화되었습니다.',
    '已啟用 NEAR Incognito。'
  ],
  incognitoInterrupted: [
    'Incognito setup was interrupted. Review this action again.',
    'Incognito 설정이 중단되었습니다. 이 작업을 다시 검토하세요.',
    'Incognito 設定已中斷，請重新檢閱此操作。'
  ],
  ledgerVerificationFailed: [
    'Could not start Ledger verification. Reopen the request.',
    'Ledger 확인을 시작하지 못했습니다. 요청을 다시 여세요.',
    '無法啟動 Ledger 驗證，請重新開啟請求。'
  ],
  ledgerAccountUnavailable: [
    'Ledger account unavailable',
    'Ledger 계정을 사용할 수 없습니다',
    '無法使用 Ledger 帳戶'
  ],
  pathReuseBlocked: [
    "This account's derivation path cannot be reused.",
    '이 계정의 파생 경로는 다시 사용할 수 없습니다.',
    '無法重複使用此帳戶的衍生路徑。'
  ],
  alreadyImported: [
    'This account is already imported. Choose another account, or add a network from that wallet.',
    '이미 가져온 계정입니다. 다른 계정을 선택하거나 해당 지갑에서 네트워크를 추가하세요.',
    '已匯入此帳戶。請選擇其他帳戶，或從該錢包新增網路。'
  ],
  alreadyImportedIn: [
    'This account is already imported in "{wallet}". Choose another account, or add a network from that wallet.',
    '이미 “{wallet}”에 가져온 계정입니다. 다른 계정을 선택하거나 해당 지갑에서 네트워크를 추가하세요.',
    '此帳戶已匯入「{wallet}」。請選擇其他帳戶，或從該錢包新增網路。'
  ],
  useBluetooth: ['Use Bluetooth instead', 'Bluetooth로 연결', '改用藍牙'],
  connectUsb: ['Connect via USB', 'USB로 연결', '透過 USB 連接'],
  connectBluetooth: ['Connect via Bluetooth', 'Bluetooth로 연결', '透過藍牙連接'],
  selectLedger: ['Select your Ledger', 'Ledger를 선택하세요', '請選擇您的 Ledger'],
  selectLedgerDialog: [
    'Select your Ledger in the browser dialog',
    '브라우저 대화 상자에서 Ledger를 선택하세요',
    '請在瀏覽器對話框中選擇您的 Ledger'
  ],
  selectLedgerBluetooth: [
    'Select your Ledger over Bluetooth',
    'Bluetooth로 연결할 Ledger를 선택하세요',
    '請透過藍牙選擇您的 Ledger'
  ],
  connectingApp: [
    'Connecting to the {app} app…',
    '{app} 앱에 연결하는 중…',
    '正在連接 {app} 應用程式…'
  ],
  readingAccounts: ['Reading accounts…', '계정 불러오는 중…', '正在讀取帳戶…'],
  unlockLedger: ['Unlock your Ledger', 'Ledger의 잠금을 해제하세요', '請解鎖您的 Ledger'],
  confirmApp: [
    'Confirm opening the {app} app on your Ledger',
    'Ledger에서 {app} 앱 열기를 승인하세요',
    '請在 Ledger 上確認開啟 {app} 應用程式'
  ],
  confirmAddress: [
    'Confirm the address on your Ledger',
    'Ledger에서 주소를 확인하세요',
    '請在 Ledger 上確認地址'
  ],
  allowAccess: [
    'Allow access on your Ledger',
    'Ledger에서 액세스를 허용하세요',
    '請在 Ledger 上允許存取'
  ],
  confirmWallet: [
    'Confirm the wallet on your Ledger',
    'Ledger에서 지갑을 확인하세요',
    '請在 Ledger 上確認錢包'
  ],
  checkLedger: ['Check your Ledger', 'Ledger를 확인하세요', '請查看您的 Ledger'],
  ledgerBusy: [
    'Your Ledger is busy with another screen. Close it on the device, then try again.',
    'Ledger에서 다른 화면을 닫은 후 다시 시도하세요.',
    '請先關閉 Ledger 上的其他畫面，再試一次。'
  ],
  ledgerDisconnected: [
    'Ledger disconnected. Reconnect and unlock it, then try again.',
    'Ledger 연결이 끊어졌습니다. 다시 연결하고 잠금을 해제한 다음 다시 시도하세요.',
    'Ledger 已中斷連線。請重新連接並解鎖後再試一次。'
  ],
  ledgerSameDeviceMissing: [
    'Could not find the same Ledger. Connect it again.',
    '같은 Ledger를 찾지 못했습니다. 다시 연결하세요.',
    '找不到同一台 Ledger。請重新連接。'
  ],
  ledgerAccountChanged: [
    'Ledger account changed. Select the account again.',
    'Ledger 계정이 변경되었습니다. 계정을 다시 선택하세요.',
    'Ledger 帳戶已變更。請重新選擇帳戶。'
  ],
  unlockLedgerRetry: [
    'Unlock your Ledger, then try again.',
    'Ledger 잠금을 해제한 다음 다시 시도하세요.',
    '請解鎖您的 Ledger，然後再試一次。'
  ],
  ledgerNoResponse: [
    'Your Ledger did not respond. Check the device, then try again.',
    'Ledger가 응답하지 않았습니다. 기기를 확인한 다음 다시 시도하세요.',
    'Ledger 沒有回應。請檢查裝置後再試一次。'
  ],
  openLedgerAppRetry: [
    'Open the {app} app on your Ledger, then try again.',
    'Ledger에서 {app} 앱을 연 다음 다시 시도하세요.',
    '請在 Ledger 上開啟 {app} 應用程式，然後再試一次。'
  ],
  ledgerImportFailed: [
    'Could not continue with this Ledger. Check the device, then try again.',
    '이 Ledger로 계속할 수 없습니다. 기기를 확인한 다음 다시 시도하세요.',
    '無法繼續使用此 Ledger。請檢查裝置後再試一次。'
  ],
  ledgerActionRefused: [
    'The action was cancelled on your Ledger. Try again and approve it on the device.',
    'Ledger에서 작업이 취소되었습니다. 다시 시도하고 기기에서 승인하세요.',
    '已在 Ledger 上取消此操作。請再試一次，並在裝置上核准。'
  ],
  ledgerAppMissing: [
    'The {app} app is not installed on this Ledger. Install it in Ledger Wallet, then try again.',
    '이 Ledger에 {app} 앱이 설치되어 있지 않습니다. Ledger Wallet에서 설치한 다음 다시 시도하세요.',
    '此 Ledger 尚未安裝 {app} 應用程式。請在 Ledger Wallet 中安裝後再試一次。'
  ],
  ledgerAppMissingGeneric: [
    'The app for this chain is not installed on this Ledger. Install it in Ledger Wallet, then try again.',
    '이 체인용 앱이 Ledger에 설치되어 있지 않습니다. Ledger Wallet에서 설치한 다음 다시 시도하세요.',
    '此鏈所需的應用程式尚未安裝在 Ledger 上。請在 Ledger Wallet 中安裝後再試一次。'
  ],
  ledgerLostStatus: [
    'Your Ledger did not finish this request. Unlock the device, keep the correct app open, and try again.',
    'Ledger가 이 요청을 완료하지 못했습니다. 기기 잠금을 해제하고 올바른 앱을 연 상태로 다시 시도하세요.',
    'Ledger 未完成此請求。請解鎖裝置、保持正確的應用程式開啟，然後再試一次。'
  ],
  ledgerLostStatusApp: [
    'The {app} app did not finish this request. Unlock your Ledger, keep {app} open, and try again.',
    '{app} 앱이 이 요청을 완료하지 못했습니다. Ledger 잠금을 해제하고 {app}을 연 상태로 다시 시도하세요.',
    '{app} 應用程式未完成此請求。請解鎖 Ledger、保持 {app} 開啟，然後再試一次。'
  ],
  nanoSUnsupported: [
    'Ledger Nano S is not supported by the Zcash app.',
    'Zcash 앱은 Ledger Nano S를 지원하지 않습니다.',
    'Zcash 應用程式不支援 Ledger Nano S。'
  ],
  selectAccount: ['Select an account', '계정 선택', '選擇帳戶'],
  accountNumber: ['Account {index}', '계정 {index}', '帳戶 {index}'],
  derivationMode: ['Derivation mode', '파생 방식', '衍生模式'],
  standard: ['Standard', '표준', '標準'],
  legacy: ['Legacy', '기존 방식', '舊版'],
  root: ['Ledger root', 'Ledger 루트', 'Ledger 根路徑'],
  previousPage: ['Previous', '이전', '上一頁'],
  nextPage: ['Next', '다음', '下一頁'],
  page: ['Page', '페이지', '頁碼'],
  go: ['Go', '이동', '前往'],
  pageRange: [
    'Enter a page from 1 to {max}.',
    '1~{max} 사이의 페이지 번호를 입력하세요.',
    '請輸入 1 到 {max} 之間的頁碼。'
  ],
  derivationPath: ['Derivation path', '파생 경로', '衍生路徑'],
  confirmPath: ['Confirm derivation path', '파생 경로 확인', '確認衍生路徑'],
  editPath: ['Edit derivation path', '파생 경로 편집', '編輯衍生路徑'],
  emptyPath: ['Enter a derivation path.', '파생 경로를 입력하세요.', '請輸入衍生路徑。'],
  invalidAccountField: [
    'Enter the account field as a canonical decimal integer.',
    '계정 필드에 앞에 0이 없는 십진 정수를 입력하세요.',
    '帳戶欄位請輸入不含前置零的十進位整數。'
  ],
  accountIndexRange: [
    'Enter an account index from 0 to {max}.',
    '0~{max} 사이의 계정 인덱스를 입력하세요.',
    '請輸入 0 到 {max} 之間的帳戶索引。'
  ],
  onlyThirdAndIndex: [
    'Only the third path field and the index can be changed.',
    '경로의 세 번째 필드와 인덱스만 변경할 수 있습니다.',
    '只能變更路徑的第三個欄位和索引。'
  ],
  onlyIndex: ['Only the index can be changed.', '인덱스만 변경할 수 있습니다.', '只能變更索引。'],
  onlyAccountIndex: [
    'Only the account index can be changed.',
    '계정 인덱스만 변경할 수 있습니다.',
    '只能變更帳戶索引。'
  ],
  index: ['Index', '인덱스', '索引'],
  increaseIndex: ['Increase index', '인덱스 증가', '增加索引'],
  decreaseIndex: ['Decrease index', '인덱스 감소', '減少索引'],
  loadingNear: ['Loading NEAR accounts', 'NEAR 계정 불러오는 중', '正在載入 NEAR 帳戶'],
  nearUnavailable: [
    'Named and bound NEAR accounts are unavailable.',
    '이름이 있거나 연결된 NEAR 계정을 불러올 수 없습니다.',
    '無法取得具名或綁定的 NEAR 帳戶。'
  ],
  unavailable: ['Unavailable', '사용 불가', '無法取得'],
  activityFound: ['Activity found', '활동 내역 있음', '有交易記錄'],
  balancesUnavailable: [
    'Some balances are unavailable',
    '일부 잔액을 불러올 수 없습니다',
    '無法取得部分餘額'
  ],
  syncOptions: ['Sync Optimization', '동기화 최적화', '同步最佳化'],
  restoreFromDate: ['Restore from sync date', '동기화 날짜부터 복원', '從同步日期還原'],
  syncFromBlock: [
    'Sync from block {height}',
    '블록 {height}부터 동기화',
    '從區塊 {height} 開始同步'
  ],

  connectKeystone: ['Connect Keystone', 'Keystone 연결', '連接 Keystone'],
  chooseNetworks: ['Choose your networks', '네트워크 선택', '選擇網路'],
  keystoneNetworks: ['Keystone networks', 'Keystone 네트워크', 'Keystone 網路'],
  evmNetworks: ['EVM networks', 'EVM 네트워크', 'EVM 網路'],
  multiChain: ['Multi-chain', '멀티체인', '多鏈'],
  bitcoinOnly: ['Bitcoin only', 'Bitcoin 전용', '僅限 Bitcoin'],
  firmware: ['{name} firmware', '{name} 펌웨어', '{name} 韌體'],
  supportedNetworks: [
    '{count} supported networks',
    '지원 네트워크 {count}개',
    '支援 {count} 個網路'
  ],
  oneMoreNetwork: [
    '1 additional supported network',
    '지원 네트워크 1개 더 있음',
    '另支援 1 個網路'
  ],
  moreNetworks: [
    '{count} additional supported networks',
    '지원 네트워크 {count}개 더 있음',
    '另支援 {count} 個網路'
  ],
  multiCoinGuide: [
    "Use Multi-Coin firmware, then scan your Keystone's account connection QR.",
    'Multi-Coin 펌웨어를 사용하고 Keystone의 계정 연결 QR 코드를 스캔하세요.',
    '請使用 Multi-Coin 韌體，再掃描 Keystone 上的帳戶連接 QR Code。'
  ],
  bitcoinGuide: [
    "Use Bitcoin-Only firmware, then scan your Keystone's Bitcoin account QR.",
    'Bitcoin-Only 펌웨어를 사용하고 Keystone의 Bitcoin 계정 QR 코드를 스캔하세요.',
    '請使用 Bitcoin-Only 韌體，再掃描 Keystone 上的 Bitcoin 帳戶 QR Code。'
  ],
  zcashGuide: [
    "Use Cypherpunk firmware {version} or newer, then scan your Keystone's Zcash connection QR.",
    'Cypherpunk 펌웨어 {version} 이상을 사용하고 Keystone의 Zcash 연결 QR 코드를 스캔하세요.',
    '請使用 Cypherpunk {version} 或更新版本的韌體，再掃描 Keystone 上的 Zcash 連接 QR Code。'
  ],
  instructions: ['Instructions', '연결 방법', '操作步驟'],
  unlockKeystone: [
    'Unlock your Keystone with {name} firmware',
    '{name} 펌웨어가 설치된 Keystone의 잠금을 해제하세요',
    '解鎖使用 {name} 韌體的 Keystone'
  ],
  tapMenu: ['Tap the menu icon', '메뉴 아이콘을 누르세요', '點選選單圖示'],
  tapConnect: [
    'Tap on Connect Software Wallet',
    '“Connect Software Wallet”을 누르세요',
    '點選「Connect Software Wallet」'
  ],
  showConnectionQr: [
    'Show the software wallet connection QR and scan it',
    '소프트웨어 지갑 연결 QR 코드를 표시하고 스캔하세요',
    '顯示並掃描軟體錢包連接 QR Code'
  ],
  selectBitcoin: [
    'Select Bitcoin and scan its account QR code',
    'Bitcoin을 선택하고 계정 QR 코드를 스캔하세요',
    '選擇 Bitcoin 並掃描帳戶 QR Code'
  ],
  selectZcash: [
    'Select Zcash and scan its QR code',
    'Zcash를 선택하고 QR 코드를 스캔하세요',
    '選擇 Zcash 並掃描 QR Code'
  ],
  readyToScan: ['Ready to Scan', '스캔 시작', '開始掃描'],
  scanZcash: [
    'Point the camera at the Zcash connection QR on your Keystone screen.',
    '카메라를 Keystone 화면의 Zcash 연결 QR 코드에 맞추세요.',
    '請將鏡頭對準 Keystone 螢幕上的 Zcash 連接 QR Code。'
  ],
  scanAccount: [
    'Point the camera at the account connection QR on your Keystone screen.',
    '카메라를 Keystone 화면의 계정 연결 QR 코드에 맞추세요.',
    '請將鏡頭對準 Keystone 螢幕上的帳戶連接 QR Code。'
  ],
  incompatibleQr: [
    'Unable to use this QR for the selected networks. Check the Keystone firmware and scan its account connection QR again.',
    '선택한 네트워크에서 이 QR 코드를 사용할 수 없습니다. Keystone 펌웨어를 확인하고 계정 연결 QR 코드를 다시 스캔하세요.',
    '此 QR Code 不適用於所選網路。請確認 Keystone 韌體，再重新掃描帳戶連接 QR Code。'
  ],
  keystoneDetected: ['Keystone Detected', 'Keystone 감지됨', '已偵測到 Keystone'],
  fingerprint: [
    'Device fingerprint: {fingerprint}',
    '기기 지문: {fingerprint}',
    '裝置指紋：{fingerprint}'
  ],
  accountDetected: ['1 account detected', '계정 1개 감지됨', '已偵測到 1 個帳戶'],
  accountsDetected: [
    '{count} accounts detected',
    '계정 {count}개 감지됨',
    '已偵測到 {count} 個帳戶'
  ],
  walletHistory: ['Wallet History', '지갑 거래 내역', '錢包交易記錄'],
  newWallet: ['Brand new wallet', '새 지갑', '全新錢包'],
  noTransactions: [
    'No previous transactions — sync from the current block',
    '이전 거래 내역 없이 현재 블록부터 동기화',
    '沒有過往交易，從目前區塊開始同步'
  ],
  existingWallet: ['Existing wallet with funds', '잔액이 있는 기존 지갑', '已有資金的錢包'],
  pickCreationDate: [
    'Pick the wallet creation date to scan past transactions',
    '과거 거래를 검색하려면 지갑을 만든 날짜를 선택하세요',
    '選擇錢包建立日期以掃描過往交易'
  ],
  verifyWalletsFailed: [
    'Unable to verify existing wallets',
    '기존 지갑을 확인할 수 없습니다',
    '無法驗證現有錢包'
  ],
  connectWallet: ['Connect Wallet', '지갑 연결', '連接錢包'],
  keystoneConnected: ['Keystone Connected', 'Keystone 연결 완료', '已連接 Keystone'],
  walletReady: [
    'Your hardware wallet is ready. Close this page and open Noir Wallet from the browser toolbar.',
    '하드웨어 지갑이 준비되었습니다. 이 페이지를 닫고 브라우저 도구 모음에서 Noir Wallet을 여세요.',
    '硬體錢包已就緒。請關閉此頁面，從瀏覽器工具列開啟 Noir Wallet。'
  ],

  keepQrVisible: [
    'Keep the QR in view — it cycles through {count} frames',
    'QR 코드가 화면 안에 계속 보이도록 하세요. 총 {count}개 프레임이 반복됩니다.',
    '請持續對準 QR Code，畫面會循環顯示 {count} 影格。'
  ],
  notKeystoneQr: [
    'Not a Keystone QR code',
    'Keystone QR 코드가 아닙니다',
    '這不是 Keystone QR Code'
  ],
  decodeFailed: [
    'Failed to decode QR sequence',
    '연속 QR 코드를 해독하지 못했습니다',
    '無法解碼 QR Code 序列'
  ],
  cameraDenied: ['Camera access denied', '카메라 접근이 거부되었습니다', '相機存取遭拒'],
  cameraUnavailable: ['Camera unavailable', '카메라를 사용할 수 없습니다', '無法使用相機'],
  allowCamera: [
    'Allow camera access for this extension in your browser settings, then reload this page.',
    '브라우저 설정에서 이 확장 프로그램의 카메라 접근을 허용한 후 페이지를 새로고침하세요.',
    '請在瀏覽器設定中允許此擴充功能使用相機，然後重新載入此頁面。'
  ],
  checkCamera: [
    'Could not start the camera. Make sure another app is not using it.',
    '카메라를 시작하지 못했습니다. 다른 앱에서 사용 중인지 확인하세요.',
    '無法啟動相機。請確認沒有其他應用程式正在使用相機。'
  ],
  scanning: ['Scanning… {progress}%', '스캔 중… {progress}%', '正在掃描… {progress}%'],

  signWith: ['Sign with {device}', '{device}로 서명', '使用 {device} 簽署'],
  authorizeConfidential: [
    'Authorize NEAR Confidential',
    'NEAR Confidential 승인',
    '授權 NEAR Confidential'
  ],
  authorizeTracking: [
    'Authorize Shield status tracking',
    'Shield 상태 추적 승인',
    '授權追蹤 Shield 狀態'
  ],
  clusterTransfer: [
    'Transfer {current}/{total}',
    '전송 {current}/{total}',
    '轉帳 {current}/{total}'
  ],
  loadingRequest: ['Loading signing request', '서명 요청 불러오는 중', '正在載入簽署請求'],
  loadRequestFailed: [
    'Unable to load the signing request',
    '서명 요청을 불러올 수 없습니다',
    '無法載入簽署請求'
  ],
  prepareFailed: ['Unable to prepare the transaction', '거래를 준비할 수 없습니다', '無法準備交易'],
  keystoneImportFailed: [
    'Unable to add the Keystone wallet',
    'Keystone 지갑을 추가할 수 없습니다',
    '無法新增 Keystone 錢包'
  ],
  requestExpired: [
    'Request expired. Review this action again.',
    '요청이 만료되었습니다. 이 작업을 다시 검토하세요.',
    '請求已過期。請重新檢閱此操作。'
  ],
  requestCancelled: [
    'Request cancelled. Review this action again.',
    '요청이 취소되었습니다. 이 작업을 다시 검토하세요.',
    '請求已取消。請重新檢閱此操作。'
  ],
  openApp: ['Open the {app} app', '{app} 앱을 여세요', '請開啟 {app} 應用程式'],
  openLedgerApp: [
    'Open the {app} app on your Ledger',
    'Ledger에서 {app} 앱을 여세요',
    '請在 Ledger 上開啟 {app} 應用程式'
  ],
  confirmLedger: [
    'Review and confirm on your Ledger',
    'Ledger에서 내용을 검토하고 확인하세요',
    '請在 Ledger 上檢閱並確認'
  ],
  noLedgerSelected: [
    'No Ledger was selected. Choose your device to continue.',
    'Ledger를 선택하지 않았습니다. 계속하려면 기기를 선택하세요.',
    '尚未選擇 Ledger。請選擇裝置以繼續。'
  ],
  reconnectLedger: [
    'Could not open the Ledger connection. Connect it again.',
    'Ledger에 연결하지 못했습니다. 다시 연결하세요.',
    '無法連接 Ledger。請重新連接。'
  ],
  ledgerSignFailed: [
    'Could not sign. Check your Ledger and try again.',
    '서명하지 못했습니다. Ledger를 확인하고 다시 시도하세요.',
    '無法簽署。請檢查 Ledger 後再試一次。'
  ],
  zeroAmount: [
    'Your Ledger will display a zero-amount transaction for this message signature.',
    '이 메시지에 서명할 때 Ledger에 금액이 0인 거래가 표시됩니다.',
    '簽署此訊息時，Ledger 會顯示一筆金額為零的交易。'
  ],
  signatureSubmitted: ['Signature submitted', '서명이 제출되었습니다', '已提交簽章'],
  followLedger: [
    'Follow the instructions on your Ledger',
    'Ledger의 안내를 따르세요',
    '請依照 Ledger 上的指示操作'
  ],
  approveLedger: [
    'Review and approve on your Ledger',
    'Ledger에서 내용을 검토하고 승인하세요',
    '請在 Ledger 上檢閱並核准'
  ],
  inputsChanged: [
    'Transparent inputs changed. Review the rebuilt transaction before signing.',
    '투명 입력이 변경되었습니다. 서명하기 전에 다시 생성된 거래를 검토하세요.',
    '透明輸入已變更。簽署前請檢閱重新建立的交易。'
  ],
  operationWith: [
    '{operation} with {device}',
    '{device}로 {operation}',
    '使用 {device} {operation}'
  ],
  shieldFunds: ['Shield transparent funds', '투명 자금을 Shield로 입금', '將透明資金轉入 Shield'],
  unshieldFunds: [
    'Unshield to the transparent address',
    '투명 주소로 Shield 출금',
    '從 Shield 轉出至透明地址'
  ],
  swapPair: ['Swap {from} → {to}', '{from} → {to} 스왑', '兌換 {from} → {to}'],
  requestedBy: ['Requested by', '요청자', '請求來源'],
  depositAddress: ['Deposit Address', '입금 주소', '存款地址'],
  onLedger: ['On Ledger', 'Ledger에 표시된 주소', 'Ledger 顯示的地址'],
  expiredTitle: ['Request expired', '요청 만료', '請求已過期'],
  expiredDescription: [
    'This signing request is no longer available. Close this page and start again from the wallet.',
    '이 서명 요청은 더 이상 사용할 수 없습니다. 이 페이지를 닫고 지갑에서 다시 시작하세요.',
    '此簽署請求已失效。請關閉此頁面，從錢包重新開始。'
  ],
  preparingSwap: ['Preparing Ledger swap', 'Ledger 스왑 준비 중', '正在準備 Ledger 兌換'],
  building: ['Building transaction', '거래 생성 중', '正在建立交易'],
  authorizeEthereum: [
    'Follow any prompts to authorize with the Ethereum app.',
    '안내에 따라 Ethereum 앱에서 승인하세요.',
    '請依照提示使用 Ethereum 應用程式授權。'
  ],
  reviewKeystone: [
    'Scan with your Keystone, review the details on the device, then sign.',
    'Keystone으로 스캔하고 기기에서 세부 정보를 검토한 후 서명하세요.',
    '請使用 Keystone 掃描，在裝置上核對詳細資料後再簽署。'
  ],
  requireCypherpunk: [
    'Requires Cypherpunk firmware {version} or newer.',
    'Cypherpunk 펌웨어 {version} 이상이 필요합니다.',
    '需要 Cypherpunk {version} 或更新版本的韌體。'
  ],
  openLedgerZcash: [
    'Open the Ledger Zcash app {version} or newer.',
    'Ledger Zcash 앱 {version} 이상을 여세요.',
    '請開啟 {version} 或更新版本的 Ledger Zcash 應用程式。'
  ],
  requireLedgerZcash: [
    'Requires Ledger Zcash app {version} or newer.',
    'Ledger Zcash 앱 {version} 이상이 필요합니다.',
    '需要 {version} 或更新版本的 Ledger Zcash 應用程式。'
  ],
  signUsb: ['Sign via USB', 'USB로 서명', '透過 USB 簽署'],
  signBluetooth: ['Sign via Bluetooth', 'Bluetooth로 서명', '透過藍牙簽署'],
  getSignature: [
    'On your Keystone, tap "Get Signature" and scan the QR code it displays.',
    'Keystone에서 “Get Signature”를 누르고 표시되는 QR 코드를 스캔하세요.',
    '在 Keystone 上點選「Get Signature」，然後掃描顯示的 QR Code。'
  ],
  backToQr: ['Back to QR Code', 'QR 코드로 돌아가기', '返回 QR Code'],
  finalizing: ['Finalizing transaction', '거래 마무리 중', '正在完成交易'],
  cannotSign: [
    'Cannot Sign with {device}',
    '{device}로 서명할 수 없습니다',
    '無法使用 {device} 簽署'
  ],
  checkActivity: [
    'Check Activity before trying again.',
    '다시 시도하기 전에 활동 내역을 확인하세요.',
    '再次嘗試前請先查看交易紀錄。'
  ],

  signBitcoin: [
    'Sign Bitcoin with Keystone',
    'Keystone으로 Bitcoin 서명',
    '使用 Keystone 簽署 Bitcoin 交易'
  ],
  loadingChainRequest: [
    'Loading {chain} signing request',
    '{chain} 서명 요청 불러오는 중',
    '正在載入 {chain} 簽署請求'
  ],
  unavailableTitle: ['Request unavailable', '요청을 사용할 수 없습니다', '請求無法使用'],
  invalidSignatureRequest: [
    'This signing request expired or was cancelled. Review the action again in Noir Wallet.',
    '서명 요청이 만료되었거나 취소되었습니다. Noir Wallet에서 작업을 다시 검토하세요.',
    '簽署請求已過期或已取消。請在 Noir Wallet 中重新檢閱此操作。'
  ],
  invalidTransferRequest: [
    'This {chain} signing request expired, was cancelled, or belongs to another Wallet. Start a new send from Noir Wallet.',
    '{chain} 서명 요청이 만료되었거나 취소되었거나 다른 지갑의 요청입니다. Noir Wallet에서 새 전송을 시작하세요.',
    '此 {chain} 簽署請求已過期、已取消或屬於其他錢包。請從 Noir Wallet 重新發起轉帳。'
  ],
  approved: ['Approved in Noir Wallet', 'Noir Wallet에서 승인됨', '已在 Noir Wallet 核准'],
  verifyMessage: [
    'Scan this request and verify the message on Keystone before signing.',
    '요청을 스캔하고 서명하기 전에 Keystone에서 메시지를 확인하세요.',
    '請掃描此請求，簽署前請在 Keystone 上核對訊息。'
  ],
  verifyBitcoin: [
    'Scan this PSBT with Keystone. Verify the recipient, amount, and fee again on the device before signing.',
    'Keystone으로 이 PSBT를 스캔하세요. 서명하기 전에 기기에서 받는 사람, 금액, 수수료를 다시 확인하세요.',
    '請使用 Keystone 掃描此 PSBT。簽署前請在裝置上再次核對收款人、金額和手續費。'
  ],
  verifyTransfer: [
    'Scan this request with Keystone. Verify the recipient, amount, network, and fee again on the device before signing.',
    'Keystone으로 이 요청을 스캔하세요. 서명하기 전에 기기에서 받는 사람, 금액, 네트워크, 수수료를 다시 확인하세요.',
    '請使用 Keystone 掃描此請求。簽署前請在裝置上再次核對收款人、金額、網路和手續費。'
  ],
  scanSignedTransaction: ['Scan Signed Transaction', '서명된 거래 스캔', '掃描已簽署的交易'],
  scanSignature: ['Scan Signature', '서명 스캔', '掃描簽章'],
  scanResponse: [
    'Scan the signed {type} QR shown by Keystone.',
    'Keystone에 표시된 서명된 {type} QR 코드를 스캔하세요.',
    '請掃描 Keystone 顯示的已簽署 {type} QR Code。'
  ],
  verifyingSignature: ['Verifying signature', '서명 검증 중', '正在驗證簽章'],
  verifyingTransaction: [
    'Verifying signed transaction',
    '서명된 거래 검증 중',
    '正在驗證已簽署的交易'
  ],
  signature: ['Signature', '서명', '簽章'],
  received: ['Received from Keystone', 'Keystone에서 수신함', '已從 Keystone 收到'],
  messageSigned: ['Message signed', '메시지 서명 완료', '訊息已簽署'],
  transactionSigned: ['Transaction signed', '거래 서명 완료', '交易已簽署'],
  bitcoinSent: ['Bitcoin sent', 'Bitcoin 전송 완료', '已發送 Bitcoin'],
  transactionSent: ['Transaction sent', '거래 전송 완료', '交易已發送'],
  bitcoinBroadcast: [
    'The signed Bitcoin transaction was broadcast and is now awaiting confirmation.',
    '서명된 Bitcoin 거래가 전파되어 확인을 기다리고 있습니다.',
    '已廣播簽署完成的 Bitcoin 交易，正在等待確認。'
  ],
  transactionBroadcast: [
    'The signed transaction was broadcast on {network} and is now awaiting confirmation.',
    '서명된 거래가 {network}에 전파되어 확인을 기다리고 있습니다.',
    '已在 {network} 上廣播簽署完成的交易，正在等待確認。'
  ],
  returnToWallet: [
    'Return to Noir Wallet to continue.',
    'Noir Wallet으로 돌아가 계속하세요.',
    '請返回 Noir Wallet 繼續。'
  ],
  broadcastPending: [
    'The signed transaction is saved. Noir Wallet will retry broadcast when the network is available.',
    '서명된 거래가 저장되었습니다. 네트워크를 사용할 수 있게 되면 Noir Wallet이 다시 전파합니다.',
    '已儲存簽署完成的交易。網路恢復後，Noir Wallet 會重新嘗試廣播。'
  ],
  signingIncomplete: ['Signing not completed', '서명 미완료', '簽署未完成'],
  bitcoinFailed: [
    'The signed Bitcoin transaction could not be completed.',
    '서명된 Bitcoin 거래를 완료하지 못했습니다.',
    '無法完成已簽署的 Bitcoin 交易。'
  ],
  signatureMismatch: [
    'The signature did not match the approved request. Review this action again.',
    '서명이 승인된 요청과 일치하지 않습니다. 이 작업을 다시 검토하세요.',
    '簽章與已核准的請求不符。請重新檢閱此操作。'
  ],
  transferMismatch: [
    'The signature did not match the approved request or active Keystone Account. Start a new send.',
    '서명이 승인된 요청 또는 현재 Keystone 계정과 일치하지 않습니다. 새 전송을 시작하세요.',
    '簽章與已核准的請求或目前的 Keystone 帳戶不符。請重新發起轉帳。'
  ]
} as const satisfies MessageCatalog
