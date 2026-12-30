import type { MessageCatalog } from '../translator'

export const onboardingMessages = {
  wallet: ['Wallet', '지갑', '錢包'],
  welcome: ['Welcome to Noir Wallet', 'Noir Wallet에 오신 것을 환영합니다', '歡迎使用 Noir Wallet'],
  createWalletButton: ['Create Wallet', '지갑 만들기', '建立錢包'],
  createWallet: ['Create wallet', '지갑 만들기', '建立錢包'],
  importWallet: ['Import wallet', '지갑 가져오기', '匯入錢包'],
  importWalletButton: ['Import Wallet', '지갑 가져오기', '匯入錢包'],
  connectHardwareWallet: ['Connect Hardware Wallet', '하드웨어 지갑 연결', '連接硬體錢包'],
  continue: ['Continue', '계속', '繼續'],
  next: ['Next', '다음', '下一步'],
  confirm: ['Confirm', '확인', '確認'],
  congratulations: ['Congratulations!', '축하합니다!', '恭喜！'],
  walletReady: ['Your wallet is ready.', '지갑이 준비되었습니다.', '您的錢包已準備就緒。'],
  gotIt: ['Got it', '알겠습니다', '知道了'],
  firstAccountName: ['First account name', '첫 번째 계정 이름', '第一個帳戶名稱'],
  accountName: ['Account name', '계정 이름', '帳戶名稱'],
  accountNameExample: ['Account 1', '계정 1', '帳戶 1'],
  accountNameInvalid: [
    'Account name must contain 1-{max} characters',
    '계정 이름은 1~{max}자여야 합니다',
    '帳戶名稱須包含 1 至 {max} 個字元'
  ],
  phraseLength: ['Recovery phrase length', '비밀 복구 구문 길이', '助記詞長度'],
  words: ['{count} words', '단어 {count}개', '{count} 個單字'],
  wordNumber: ['Word {number}', '{number}번째 단어', '第 {number} 個單字'],
  phraseRestoresAccounts: [
    'This recovery phrase restores the accounts created in this wallet.',
    '이 비밀 복구 구문으로 이 지갑에서 만든 계정을 복원할 수 있습니다.',
    '這組助記詞可用來還原在此錢包中建立的帳戶。'
  ],
  networks: ['Networks', '네트워크', '網路'],
  accountNetworks: ['Account networks', '계정 네트워크', '帳戶網路'],
  evmNetworks: ['Ethereum & EVM', '이더리움 및 EVM', '以太坊與 EVM'],
  networkAddress: ['{network} address', '{network} 주소', '{network} 地址'],
  loading: ['Loading…', '불러오는 중…', '載入中…'],
  zcashSyncWarning: [
    'Zcash synchronization takes time. Uncheck Zcash if you don’t need it now. You can add it later.',
    'Zcash 동기화에는 시간이 걸립니다. 지금 필요하지 않다면 선택을 해제하세요. 나중에 추가할 수 있습니다.',
    '同步 Zcash 需要一些時間。若目前不需要，可取消選取，日後再新增。'
  ],
  secureWallet: ['Secure your wallet', '지갑 보호하기', '保護您的錢包'],
  backupNextScreen: [
    "On the next screen, you'll see your {count}-word recovery phrase.",
    '다음 화면에서 단어 {count}개로 구성된 비밀 복구 구문을 확인할 수 있습니다.',
    '下一個畫面會顯示由 {count} 個單字組成的助記詞。'
  ],
  protectPhrase: ['Protect your recovery phrase', '비밀 복구 구문 보호하기', '保護您的助記詞'],
  storeSafely: ['Store it safely:', '안전하게 보관하세요:', '妥善保管：'],
  writeDown: [
    'Write it down in order and keep it in a safe place offline.',
    '비밀 복구 구문을 순서대로 적어 오프라인의 안전한 곳에 보관하세요.',
    '請依序抄寫，並存放在安全的離線場所。'
  ],
  neverShare: ['Never share it:', '절대 공유하지 마세요:', '絕對不要分享：'],
  phraseAccessWarning: [
    'Anyone with your recovery phrase can take your funds. Noir Wallet support will never ask for it.',
    '비밀 복구 구문을 아는 사람은 누구든 자산을 가져갈 수 있습니다. Noir Wallet 고객 지원팀은 비밀 복구 구문을 절대 요청하지 않습니다.',
    '任何取得助記詞的人都能轉走您的資產。Noir Wallet 客服絕不會索取助記詞。'
  ],
  startBackup: ['Start backup', '백업 시작', '開始備份'],
  viewPhrase: ['View recovery phrase', '비밀 복구 구문 보기', '查看助記詞'],
  loadingPhrase: ['Loading recovery phrase', '비밀 복구 구문을 불러오는 중', '正在載入助記詞'],
  savePhraseWarning: [
    'Write down all {count} words in order and keep them somewhere safe offline.',
    '단어 {count}개를 모두 순서대로 적어 오프라인의 안전한 곳에 보관하세요.',
    '請依序抄下全部 {count} 個單字，並妥善離線保管。'
  ],
  phraseSaved: [
    'I’ve backed up my recovery phrase',
    '비밀 복구 구문을 백업했습니다',
    '我已備份助記詞'
  ],
  confirmPhrase: ['Confirm Recovery Phrase', '비밀 복구 구문 확인', '確認助記詞'],
  selectPhraseWords: [
    'Select the {first} and {second} words.',
    '{first}번째와 {second}번째 단어를 선택하세요.',
    '請選擇第 {first} 和第 {second} 個單字。'
  ],
  selectedWords: ['Selected words:', '선택한 단어:', '已選擇的單字：'],
  phraseWordsMismatch: [
    'Selected words do not match. Please try again.',
    '선택한 단어가 일치하지 않습니다. 다시 시도하세요.',
    '所選單字不相符，請再試一次。'
  ],
  ordinal: ['{number}', '{number}번째', '第 {number} 個'],
  creatingWallet: ['Creating wallet...', '지갑을 만드는 중…', '正在建立錢包…'],
  creating: ['Creating...', '만드는 중…', '建立中…'],
  importPhrase: ['Import recovery phrase', '비밀 복구 구문 가져오기', '匯入助記詞'],
  enterPhrase: [
    'Enter all {count} words of your recovery phrase in order.',
    '비밀 복구 구문의 단어 {count}개를 순서대로 입력하세요.',
    '請依序輸入助記詞的 {count} 個單字。'
  ],
  exactWordCount: [
    'Recovery phrase must contain exactly {count} words.',
    '비밀 복구 구문은 정확히 {count}개의 단어로 구성되어야 합니다.',
    '助記詞必須正好包含 {count} 個單字。'
  ],
  invalidEnglishWords: [
    'Highlighted words are not in the BIP-39 English word list.',
    '표시된 단어는 BIP-39 영어 단어 목록에 없습니다.',
    '標示的單字不在 BIP-39 英文單字清單中。'
  ],
  invalidChecksum: [
    'Invalid recovery phrase. Check the words and their order.',
    '비밀 복구 구문이 올바르지 않습니다. 단어와 순서를 확인하세요.',
    '助記詞無效，請確認單字及順序。'
  ],
  importAccounts: ['Import Accounts', '계정 가져오기', '匯入帳戶'],
  foundAccount: ['We found 1 account', '계정 1개를 찾았습니다', '找到 1 個帳戶'],
  accountSelected: ['1 account selected', '계정 1개 선택됨', '已選擇 1 個帳戶'],
  noAccountsSelected: ['0 accounts selected', '선택된 계정 없음', '未選擇帳戶'],
  selectAccount: ['Select account', '계정 선택', '選擇帳戶'],
  addressesFailed: ['Could not load addresses.', '주소를 불러오지 못했습니다.', '無法載入地址。'],
  zcashSetup: ['Zcash account setup', 'Zcash 계정 설정', '設定 Zcash 帳戶'],
  zcashReceivedBefore: [
    'Have you used the Zcash account associated with this recovery phrase before?',
    '이 비밀 복구 구문에 연결된 Zcash 계정을 사용한 적이 있나요?',
    '您曾使用這組助記詞對應的 Zcash 帳戶嗎？'
  ],
  newZcashAccount: ['New Zcash Account', '새 Zcash 계정', '新的 Zcash 帳戶'],
  restoreZcashAccount: ['Restore Zcash Account', 'Zcash 계정 복원', '還原 Zcash 帳戶'],
  zcashBirthdayLookupPrivacy: [
    'To look for a Zcash birthday backup, the server sees your transparent address and IP address.',
    'Zcash 동기화 시작점 백업을 조회할 때 서버에 투명 주소와 IP 주소가 표시됩니다.',
    '查詢 Zcash 同步起點備份時，伺服器可見您的透明地址和 IP 位址。'
  ],
  zcashBirthdayRecovered: [
    'Wallet birthday recovered at block {height}.',
    '지갑 동기화 시작점을 블록 {height}(으)로 복구했습니다.',
    '已找回錢包同步起點，區塊高度為 {height}。'
  ],
  zcashHistoryStart: ['Zcash history start', 'Zcash 내역 시작 지점', 'Zcash 紀錄起點'],
  date: ['Date', '날짜', '日期'],
  blockHeight: ['Block height', '블록 높이', '區塊高度'],
  minimumHeight: ['At least {height}', '{height} 이상', '至少 {height}'],
  birthdayHeight: [
    'Zcash scan start block height',
    'Zcash 동기화 시작 블록 높이',
    'Zcash 同步起始區塊高度'
  ],
  recoveryStartDate: ['Recovery start date', '복구 시작일', '復原起始日期'],
  selectDate: ['Select date', '날짜 선택', '選擇日期'],
  previousMonth: ['Previous month', '이전 달', '上個月'],
  nextMonth: ['Next month', '다음 달', '下個月'],
  previousYear: ['Previous year', '이전 연도', '上一年'],
  nextYear: ['Next year', '다음 연도', '下一年'],
  previousYearRange: ['Previous year range', '이전 연도 범위', '上一組年份'],
  nextYearRange: ['Next year range', '다음 연도 범위', '下一組年份'],
  chooseMonth: ['Choose month, {month}', '월 선택, {month}', '選擇月份，{month}'],
  chooseYear: ['Choose year, {year}', '연도 선택, {year}년', '選擇年份，{year} 年'],
  invalidHeight: [
    'Enter a valid Zcash block height.',
    '유효한 Zcash 블록 높이를 입력하세요.',
    '請輸入有效的 Zcash 區塊高度。'
  ],
  heightTooLow: [
    'Enter a block height of at least {height}.',
    '블록 높이는 {height} 이상이어야 합니다.',
    '區塊高度必須為 {height} 或以上。'
  ],
  missingRecoveryDate: [
    'Select a date before your account’s first transaction.',
    '계정의 첫 거래보다 이전 날짜를 선택하세요.',
    '請選擇早於帳戶第一筆交易的日期。'
  ],
  createPassword: ['Create Password', '비밀번호 만들기', '建立密碼'],
  createPasswordDescription: [
    'This password unlocks Noir Wallet on this device. If you forget it, use your recovery phrase to restore your wallet.',
    '이 비밀번호는 이 기기의 Noir Wallet 잠금을 해제합니다. 비밀번호를 잊으면 비밀 복구 구문으로 지갑을 복원해야 합니다.',
    '此密碼用於解鎖這部裝置上的 Noir Wallet。若忘記密碼，請使用助記詞還原錢包。'
  ],
  importPasswordDescription: [
    'Set a password to unlock Noir Wallet on this device.',
    '이 기기의 Noir Wallet 잠금을 해제할 비밀번호를 설정하세요.',
    '請設定密碼，以解鎖這部裝置上的 Noir Wallet。'
  ],
  create: ['Create', '만들기', '建立'],
  password: ['Password', '비밀번호', '密碼'],
  currentPassword: ['Current Password', '현재 비밀번호', '目前的密碼'],
  newPassword: ['New Password', '새 비밀번호', '新密碼'],
  enterCurrentPassword: ['Enter current password', '현재 비밀번호 입력', '輸入目前的密碼'],
  enterNewPassword: ['Enter new password', '새 비밀번호 입력', '輸入新密碼'],
  passwordLength: ['{min}–{max} characters', '{min}~{max}자', '{min} 至 {max} 個字元'],
  tooShort: [
    'Password must be at least {min} characters',
    '비밀번호는 {min}자 이상이어야 합니다',
    '密碼至少須有 {min} 個字元'
  ],
  tooLong: [
    'Password must be no more than {max} characters',
    '비밀번호는 {max}자 이하여야 합니다',
    '密碼不得超過 {max} 個字元'
  ],
  whitespaceOnly: [
    'Password cannot contain only whitespace',
    '비밀번호에는 공백 이외의 문자가 필요합니다',
    '密碼不能只有空白字元'
  ],
  passwordInstructions: [
    'Spaces count toward password length and are kept exactly as entered.',
    '공백도 비밀번호 길이에 포함되며 입력한 그대로 유지됩니다.',
    '空格會計入密碼長度，並依照輸入原樣保留。'
  ],
  confirmPassword: ['Confirm Password', '비밀번호 확인', '確認密碼'],
  confirmPasswordPlaceholder: ['Confirm password', '비밀번호를 다시 입력하세요', '再次輸入密碼'],
  passwordsMismatch: [
    'Passwords do not match',
    '비밀번호가 일치하지 않습니다',
    '兩次輸入的密碼不一致'
  ],
  showPassword: ['Show password', '비밀번호 표시', '顯示密碼'],
  hidePassword: ['Hide password', '비밀번호 숨기기', '隱藏密碼'],
  strengthTooWeak: ['Too Weak', '너무 약함', '太弱'],
  strengthWeak: ['Weak', '약함', '弱'],
  strengthMedium: ['Medium', '보통', '中等'],
  strengthStrong: ['Strong', '강함', '強'],
  agreeToTerms: ['I agree to the {terms}', '{terms}에 동의합니다', '我同意{terms}'],
  termsOfUse: ['Terms of Use', '이용약관', '使用條款'],
  processing: ['Processing...', '처리 중…', '處理中…'],
  enterPasswordTitle: ['Enter your password', '비밀번호를 입력하세요', '請輸入您的密碼'],
  enterPassword: ['Enter Password', '비밀번호 입력', '輸入密碼'],
  emptyPassword: ['Please enter your password', '비밀번호를 입력하세요', '請輸入您的密碼'],
  unlock: ['Unlock', '잠금 해제', '解鎖'],
  forgotPassword: ['Forgot password?', '비밀번호를 잊으셨나요?', '忘記密碼？'],
  lockCountdown: [
    'Too many attempts. Try again in {seconds}s.',
    '시도 횟수가 너무 많습니다. {seconds}초 후에 다시 시도하세요.',
    '嘗試次數過多，請在 {seconds} 秒後重試。'
  ],
  lockedButton: ['Locked ({seconds}s)', '잠김({seconds}초)', '已鎖定（{seconds} 秒）'],
  incorrectPassword: ['Incorrect password', '비밀번호가 올바르지 않습니다', '密碼錯誤'],
  remainingAttempts: [
    'Incorrect password. {count} attempts remaining.',
    '비밀번호가 올바르지 않습니다. 남은 시도 횟수: {count}회.',
    '密碼錯誤，還可嘗試 {count} 次。'
  ],
  lastAttempt: [
    'Incorrect password. 1 attempt remaining.',
    '비밀번호가 올바르지 않습니다. 한 번 더 시도할 수 있습니다.',
    '密碼錯誤，還可嘗試 1 次。'
  ],
  missingCredential: [
    'Wallet access data is missing. Restore from your recovery phrase.',
    '지갑 접근 데이터가 없습니다. 비밀 복구 구문으로 복원하세요.',
    '缺少錢包存取資料，請使用助記詞還原。'
  ],
  invalidCredential: [
    'Wallet access data is damaged. Restore from your recovery phrase.',
    '지갑 접근 데이터가 손상되었습니다. 비밀 복구 구문으로 복원하세요.',
    '錢包存取資料已損毀，請使用助記詞還原。'
  ],
  retryUnlock: ['Try unlocking again.', '잠금 해제를 다시 시도하세요.', '請重新解鎖。'],
  resetWallet: ['Reset Wallet', '지갑 초기화', '重設錢包'],
  resetRestore: [
    'After resetting, you can import your software wallets with their recovery phrases or reconnect your hardware wallets.',
    '초기화한 후 비밀 복구 구문으로 소프트웨어 지갑을 다시 가져오거나 하드웨어 지갑을 다시 연결할 수 있습니다.',
    '重設後，您可以用助記詞重新匯入軟體錢包，或重新連接硬體錢包。'
  ],
  resetRemovesWallet: [
    'Resetting removes all wallets from Noir Wallet on this device.',
    '초기화하면 이 기기의 Noir Wallet에서 모든 지갑이 제거됩니다.',
    '重設會從這部裝置上的 Noir Wallet 移除所有錢包。'
  ],
  resetWarning: [
    'Before resetting, make sure you can restore each wallet.',
    '초기화하기 전에 모든 지갑을 복원할 수 있는지 확인하세요.',
    '重設前，請確認您能還原每個錢包。'
  ],
  resetFailed: [
    'Unable to reset wallet. Please try again.',
    '지갑을 초기화하지 못했습니다. 다시 시도하세요.',
    '無法重設錢包，請再試一次。'
  ],
  backUpNow: [
    'Secure your assets — back up your Secret Recovery Phrase now.',
    '자산을 보호하려면 비밀 복구 문구를 지금 백업하세요.',
    '立即備份秘密助記詞，保護您的資產。'
  ],
  walletAlreadyImported: [
    'This recovery phrase is already in the wallet.',
    '이 복구 구문은 이미 지갑에 있습니다.',
    '此恢復片語已在錢包中。'
  ],
  upgradeFailed: ['Wallet upgrade failed', '지갑 업그레이드 실패', '錢包升級失敗'],
  upgradeLocked: [
    'Noir Wallet could not finish upgrading this wallet. It will stay locked until the upgrade completes.',
    'Noir Wallet이 지갑 업그레이드를 완료하지 못했습니다. 업그레이드가 끝날 때까지 지갑은 잠긴 상태로 유지됩니다.',
    'Noir Wallet 無法完成錢包升級。升級完成前，錢包會保持鎖定。'
  ],
  upgradeAssurance: [
    'Your existing wallet data is still stored on this device. Noir Wallet will not open a partially upgraded wallet.',
    '기존 지갑 데이터는 이 기기에 그대로 보관되어 있습니다. Noir Wallet은 업그레이드가 완료되지 않은 지갑을 열지 않습니다.',
    '現有錢包資料仍保存在這部裝置上。Noir Wallet 不會開啟尚未完成升級的錢包。'
  ],
  nearAccountKindLabel: ['NEAR account', 'NEAR 계정', 'NEAR 帳戶'],
  nearSkip: ['Skip', '건너뛰기', '略過'],
  nearAccountKindNamed: [
    'A readable name like alice.near',
    'alice.near처럼 읽기 쉬운 이름',
    '像 alice.near 這樣可讀的名稱'
  ],
  nearAccountKindImplicit: ['A 64-character address', '64자 주소', '64 個字元的地址'],
  nearDiscoveryAccounts: ['NEAR accounts', 'NEAR 계정 목록', 'NEAR 帳戶清單'],
  nearImplicitAccount: ['Implicit', '암시적', '隱式'],
  nearAdded: ['Added', '추가됨', '已新增'],
  nearKeyEd25519: ['Ed25519', 'Ed25519', 'Ed25519'],
  nearKeyMlDsa65: ['ML-DSA-65', 'ML-DSA-65', 'ML-DSA-65'],
  nearDiscoveryTruncated: [
    'More than 32 accounts were found. Showing the first 32.',
    '계정을 32개보다 많이 찾았습니다. 앞의 32개만 표시합니다.',
    '找到超過 32 個帳戶，只顯示前 32 個。'
  ],
  nearMnemonicPrivateKeyImportWarning: [
    'This recovery phrase imports one NEAR account. To import more than one account, use private key import.',
    '이 복구 구문은 NEAR 계정을 하나만 가져옵니다. 둘 이상을 가져오려면 개인 키 가져오기를 사용하세요.',
    '此助記詞只能匯入一個 NEAR 帳戶。若要一次匯入多個帳戶，請使用私鑰匯入。'
  ],
  nearMnemonicAlreadyUsed: [
    '{wallet} already uses this recovery phrase. To import another account from it, delete that wallet or import the account with its private key.',
    '{wallet} 지갑이 이미 이 복구 구문을 사용합니다. 다른 계정을 가져오려면 해당 지갑을 삭제하거나 개인 키로 가져오세요.',
    '{wallet} 已使用這組助記詞。若要匯入其中的其他帳戶，請刪除該錢包，或改用私鑰匯入。'
  ],
  nearOpenImportedAccount: ['Open {account}', '{account} 지갑 열기', '進入 {account} 錢包'],
  nearDiscoveryEmptyMlDsa: [
    'No NEAR account uses this key.',
    '이 키를 쓰는 NEAR 계정이 없습니다.',
    '沒有 NEAR 帳戶使用這把金鑰。'
  ],
  nearDiscoveryEmptyEd25519: [
    'No named NEAR account was found.',
    '이름 있는 NEAR 계정을 찾지 못했습니다.',
    '找不到命名的 NEAR 帳戶。'
  ],
  nearDiscoveryEmptyPrivateKeyTitle: ['No Account Found', '계정을 찾을 수 없음', '找不到帳戶'],
  nearDiscoveryEmptyPrivateKey: [
    "Couldn't find any account linked to that private key.",
    '해당 개인 키에 연결된 계정을 찾지 못했습니다.',
    '找不到與該私鑰連結的帳戶。'
  ],
  nearCreateNamedAccount: ['Create Named account', '이름 있는 계정 만들기', '建立命名帳戶'],
  nearUseImplicitAccount: ['Use implicit account', '암시적 계정 사용', '使用隱式帳戶'],
  nearNameInvalid: [
    'Use 2 to 32 lowercase letters or numbers. Hyphens and underscores must sit between characters.',
    '소문자 또는 숫자 2자에서 32자를 사용하세요. 하이픈과 밑줄은 문자 사이에만 넣을 수 있습니다.',
    '請使用 2 到 32 個小寫字母或數字。連字號和底線只能放在字元之間。'
  ],
  nearNameAvailable: [
    '{account} is available.',
    '{account} 이름을 사용할 수 있습니다.',
    '{account} 可以使用。'
  ],
  nearNameTaken: ['Account name already exists', '계정 이름이 이미 존재합니다', '帳戶名稱已存在'],
  nearSuggestName: ['Suggest another name', '다른 이름 제안', '換一個名稱'],
  nearNameRejected: [
    'NEAR rejected this name.',
    'NEAR가 이 이름을 거부했습니다.',
    'NEAR 拒絕了這個名稱。'
  ],
  nearNameUnavailable: [
    'Account service is unavailable.',
    '계정 서비스를 사용할 수 없습니다.',
    '帳戶服務無法使用。'
  ],
  nearConfirmTimeout: [
    'Confirmation on NEAR timed out.',
    'NEAR 확인 시간이 초과되었습니다.',
    'NEAR 確認已逾時。'
  ],
  nearCreateAccount: ['Create account', '계정 만들기', '建立帳戶'],
  nearCreatingAccount: ['Creating account', '계정을 만드는 중', '正在建立帳戶'],
  nearConfirmingAccount: ['Confirming on NEAR', 'NEAR에서 확인 중', '正在 NEAR 上確認'],
  nearUseImplicitInstead: [
    'Use an implicit account instead',
    '대신 암시적 계정을 사용',
    '改用隱式帳戶'
  ],
  nearCheckingAvailability: [
    'Checking availability',
    '사용 가능 여부를 확인하는 중',
    '正在檢查名稱是否可用'
  ],
  nearBalanceUnavailable: ['Balance unavailable', '잔액을 사용할 수 없습니다', '餘額無法載入'],
  nearNamedAccountsUnavailable: [
    'Named accounts could not be loaded.',
    '이름 있는 계정을 불러오지 못했습니다.',
    '無法載入命名帳戶。'
  ],
  nearPhraseKeyRemoved: [
    "This recovery phrase's key was removed from this account and cannot be imported.",
    '이 복구 구문의 키가 이 계정에서 제거되어 가져올 수 없습니다.',
    '此助記詞的金鑰已從該帳戶移除，無法匯入。'
  ],
  nearPrivateKeyRemoved: [
    'This private key was removed from this account and cannot be imported.',
    '이 개인 키가 이 계정에서 제거되어 가져올 수 없습니다.',
    '此私鑰已從該帳戶移除，無法匯入。'
  ],
  nearKeyUnsupported: [
    'Set an Ed25519 key as primary to use Shield',
    'Shield를 사용하려면 Ed25519 키를 기본 키로 설정하세요',
    '請將 Ed25519 金鑰設為主要金鑰，才能使用 Shield'
  ],
  nearKeyUnsupportedSwitch: [
    'Set the Ed25519 key as primary to use Shield',
    'Shield를 사용하려면 Ed25519 키를 기본 키로 설정하세요',
    '請將 Ed25519 金鑰設為主要金鑰，才能使用 Shield'
  ]
} as const satisfies MessageCatalog
