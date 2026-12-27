import type { MessageCatalog } from '../translator'

export const settingsMessages = {
  settings: ['Settings', '설정', '設定'],
  general: ['General', '일반', '一般'],
  addressBook: ['Address Book', '주소록', '通訊錄'],
  tasks: ['Tasks', '작업', '任務'],
  taskAuthorizations: ['Task Authorizations', '작업 권한', '任務授權'],
  dappConnections: ['DApp Connections', '디앱 연결', 'DApp 連線'],
  securityPrivacy: ['Security & Privacy', '보안 및 개인정보 보호', '安全與隱私'],
  networks: ['Networks', '네트워크', '網路'],
  defaultEvmWallet: ['Default EVM Wallet', '기본 EVM 지갑', '預設 EVM 錢包'],
  developerSettings: ['Developer Settings', '개발자 설정', '開發者設定'],
  voting: ['Zcash voting', 'Zcash 투표', 'Zcash 投票'],
  help: ['Help', '도움말', '說明'],
  checkForUpdates: ['Check for updates', '업데이트 확인', '檢查更新'],
  about: ['About', '정보', '關於'],
  checkingForUpdates: ['Checking for updates…', '업데이트 확인 중…', '正在檢查更新…'],
  checkAgain: ['Check again', '다시 확인', '再次檢查'],
  updateWaiting: [
    'Waiting for Chrome to make the update available.',
    'Chrome에서 업데이트를 제공할 때까지 기다리는 중입니다.',
    '正在等待 Chrome 提供更新。'
  ],
  updatePreparing: ['Preparing the update…', '업데이트 준비 중…', '正在準備更新…'],
  updateCheckThrottled: [
    'Please wait before checking again.',
    '잠시 후 다시 확인하세요.',
    '請稍候再檢查。'
  ],
  updateCheckFailed: [
    'Couldn’t check for updates.',
    '업데이트를 확인하지 못했습니다.',
    '無法檢查更新。'
  ],
  updateAvailable: ['Update available', '업데이트 가능', '有可用的更新'],
  whatsNew: ["What's new", '업데이트 내용', '更新內容'],
  loadingUpdate: ['Loading update information', '업데이트 정보 불러오는 중', '正在載入更新資訊'],
  versionReady: [
    'Version {version} is ready',
    '{version} 버전으로 업데이트 가능',
    '可更新至 {version} 版'
  ],
  finishBeforeRestart: [
    'Finish any transaction before restarting.',
    '진행 중인 거래를 모두 완료한 후 다시 시작하세요.',
    '重新啟動前，請先完成所有進行中的交易。'
  ],
  restart: ['Restart now', '지금 다시 시작', '立即重新啟動'],
  restartingForUpdate: [
    'Restarting Noir Wallet…',
    'Noir Wallet 다시 시작 중…',
    '正在重新啟動 Noir Wallet…'
  ],
  upToDate: [
    'Noir Wallet is up to date',
    'Noir Wallet이 최신 버전입니다',
    'Noir Wallet 已是最新版本'
  ],
  currentVersion: [
    'You’re using version {version}.',
    '현재 {version} 버전을 사용 중입니다.',
    '您目前使用的是 {version} 版。'
  ],
  updateUnavailable: [
    'The requested extension update is no longer available.',
    '요청한 확장 프로그램 업데이트를 더 이상 사용할 수 없습니다.',
    '此擴充功能更新已無法使用。'
  ],
  updateFailed: [
    'The update could not start.',
    '업데이트를 시작하지 못했습니다.',
    '無法啟動更新。'
  ],
  lockWallet: ['Lock Wallet', '지갑 잠그기', '鎖定錢包'],
  autoLock: ['Auto-lock Timer', '자동 잠금 시간', '自動鎖定時間'],
  taskPauseAfter: ['Pause a late task after', '작업 일시 중지 기준 시간', '任務延遲多久後暫停'],
  taskPauseDescription: [
    'A task step running this late stops the task until you continue it or return it to Shield',
    '작업 단계가 이만큼 지연되면 작업을 다시 시작하거나 자금을 Shield로 돌려보낼 때까지 작업이 일시 중지됩니다.',
    '任務步驟延遲達此時間時，任務會暫停，直到您繼續執行或將資金退回 Shield。'
  ],
  theme: ['Theme (Coming soon)', '테마 (출시 예정)', '主題（即將推出）'],
  light: ['Light', '라이트', '淺色'],
  dark: ['Dark', '다크', '深色'],
  system: ['System', '시스템', '跟隨系統'],
  language: ['Language', '언어', '語言'],
  followBrowser: ['Follow browser', '브라우저 언어 사용', '跟隨瀏覽器'],
  languageSaveFailed: [
    'Could not change the language. Try again.',
    '언어를 변경하지 못했습니다. 다시 시도해 주세요.',
    '無法變更語言。請重試。'
  ],
  version: ['Version {version}', '버전 {version}', '版本 {version}'],
  walletDescription: [
    'A privacy-first multi-chain wallet built for security and ease of use',
    '개인정보 보호를 최우선으로 하는 안전하고 사용하기 쉬운 멀티체인 지갑',
    '重視隱私、安全易用的多鏈錢包'
  ],
  license: ['License', '라이선스', '授權條款'],
  build: ['Build', '빌드 일시', '建置時間'],
  copyright: [
    '© {year} Noir Wallet. All rights reserved.',
    '© {year} Noir Wallet. 모든 권리 보유.',
    '© {year} Noir Wallet。保留所有權利。'
  ],
  logsDownloaded: ['Logs downloaded', '로그 다운로드 완료', '已下載記錄'],
  logEntryExported: [
    '{count} diagnostic entry exported',
    '진단 로그 {count}건을 내보냈습니다.',
    '已匯出 {count} 筆診斷記錄'
  ],
  logEntriesExported: [
    '{count} diagnostic entries exported',
    '진단 로그 {count}건을 내보냈습니다.',
    '已匯出 {count} 筆診斷記錄'
  ],
  downloadFailed: ['Download failed', '다운로드 실패', '下載失敗'],
  logExportTimeout: [
    'Log export timed out. Try again.',
    '로그 내보내기 시간이 초과되었습니다. 다시 시도해 주세요.',
    '匯出記錄逾時，請重試。'
  ],
  logExportFailed: [
    'Could not export diagnostic logs',
    '진단 로그를 내보내지 못했습니다.',
    '無法匯出診斷記錄'
  ],
  logDescription: [
    'Download recent technical logs to help Noir Support investigate an issue.',
    'Noir Support에서 문제를 조사할 수 있도록 최근 기술 로그를 다운로드하세요.',
    '下載近期的技術記錄，協助 Noir Support 調查問題。'
  ],
  logPrivacy: [
    'Logs stay on this device and never include recovery phrases, private keys, passwords, addresses, balances, or transaction amounts. The most recent {count} entries are kept.',
    '로그는 이 기기에만 저장되며 비밀 복구 구문, 개인 키, 비밀번호, 주소, 잔액, 거래 금액은 포함되지 않습니다. 최근 {count}건만 보관합니다.',
    '記錄僅儲存在此裝置上，絕不包含助記詞、私鑰、密碼、地址、餘額或交易金額。僅保留最近 {count} 筆記錄。'
  ],
  preparing: ['Preparing', '준비 중', '準備中'],
  downloadLogs: ['Download Logs', '로그 다운로드', '下載記錄'],
  support: ['Support', '고객 지원', '客服支援'],
  security: ['Security', '보안', '安全'],
  privacy: ['Privacy', '개인정보 보호', '隱私'],
  privacyPolicy: ['Privacy policy', '개인정보 처리방침', '隱私權政策'],
  broadcastSettings: [
    'Zcash private broadcast settings',
    'Zcash 비공개 전송 설정',
    'Zcash 隱私廣播設定'
  ],
  privateBroadcast: ['Zcash Private Broadcast', 'Zcash 비공개 전송', 'Zcash 隱私廣播'],
  zeroIndexerNodes: ['ZeroIndexer nodes', 'ZeroIndexer 노드', 'ZeroIndexer 節點'],
  broadcastLoadFailed: [
    'Could not load private broadcast preference',
    '비공개 전송 설정을 불러오지 못했습니다.',
    '無法載入隱私廣播設定'
  ],
  broadcastUpdateFailed: [
    'Could not update private broadcast preference',
    '비공개 전송 설정을 변경하지 못했습니다.',
    '無法更新隱私廣播設定'
  ],
  changePassword: ['Change Password', '비밀번호 변경', '變更密碼'],
  currentPassword: ['Current Password', '현재 비밀번호', '目前的密碼'],
  newPassword: ['New Password', '새 비밀번호', '新密碼'],
  confirmNewPassword: ['Confirm New Password', '새 비밀번호 확인', '確認新密碼'],
  currentPasswordRequired: [
    'Current password is required',
    '현재 비밀번호를 입력하세요.',
    '請輸入目前的密碼'
  ],
  passwordsMismatch: [
    'New password and confirm password do not match',
    '입력한 새 비밀번호가 서로 일치하지 않습니다.',
    '兩次輸入的新密碼不一致'
  ],
  passwordTooShort: [
    'Password must be at least {min} characters',
    '비밀번호는 {min}자 이상이어야 합니다.',
    '密碼至少須有 {min} 個字元'
  ],
  passwordTooLong: [
    'Password must be no more than {max} characters',
    '비밀번호는 {max}자 이하여야 합니다.',
    '密碼不得超過 {max} 個字元'
  ],
  passwordWhitespace: [
    'Password cannot contain only whitespace',
    '비밀번호는 공백만으로 구성할 수 없습니다.',
    '密碼不能只有空白字元'
  ],
  incorrectPassword: [
    'Incorrect password. Please try again.',
    '비밀번호가 올바르지 않습니다. 다시 시도해 주세요.',
    '密碼錯誤，請重試。'
  ],
  requestFailed: [
    'This request could not be completed.',
    '요청을 완료하지 못했습니다.',
    '無法完成此請求。'
  ],
  askEveryTime: ['Ask every time', '매번 묻기', '每次詢問'],
  useNoirWallet: ['Use Noir Wallet', 'Noir Wallet 사용', '使用 Noir Wallet'],
  useOtherWallet: ['Use another wallet', '다른 지갑 사용', '使用其他錢包'],
  walletPreferenceLoadFailed: [
    'Could not load your wallet preference',
    '기본 지갑 설정을 불러오지 못했습니다.',
    '無法載入預設錢包設定'
  ],
  walletPreferenceSaveFailed: [
    'Could not save your wallet preference',
    '기본 지갑 설정을 저장하지 못했습니다.',
    '無法儲存預設錢包設定'
  ],
  reloadWebsites: [
    'Reload open websites to apply.',
    '변경 사항을 적용하려면 열려 있는 웹사이트를 새로고침하세요.',
    '請重新載入已開啟的網站以套用設定。'
  ],
  testnetMode: ['Testnet Mode', '테스트넷 모드', '測試網模式'],
  active: ['ACTIVE', '사용 중', '已啟用'],
  testnetDescription: [
    'Show only test networks across Zcash, EVM, Bitcoin, and supported chains.',
    'Zcash, EVM, Bitcoin 및 기타 지원 체인의 테스트넷만 표시합니다.',
    '僅顯示 Zcash、EVM、Bitcoin 及其他支援鏈的測試網。'
  ],
  enableTestnet: ['Enable Testnet Mode?', '테스트넷 모드를 켤까요?', '啟用測試網模式？'],
  returnToMainnet: ['Return to Mainnet?', '메인넷으로 돌아갈까요?', '切回主網？'],
  enableTestnetDescription: [
    'Noir Wallet will lock and restart. Only test networks, test balances, and test activity will be visible. Test assets have no real value.',
    'Noir Wallet이 잠긴 후 다시 시작됩니다. 테스트넷과 테스트 잔액 및 활동만 표시됩니다. 테스트 자산은 실제 가치가 없습니다.',
    'Noir Wallet 將鎖定並重新啟動。您只會看到測試網及其餘額與活動。測試資產沒有實際價值。'
  ],
  returnToMainnetDescription: [
    'Noir Wallet will lock and restart. Only main networks, balances, and activity will be visible.',
    'Noir Wallet이 잠긴 후 다시 시작됩니다. 메인넷과 해당 잔액 및 활동만 표시됩니다.',
    'Noir Wallet 將鎖定並重新啟動。您只會看到主網及其餘額與活動。'
  ],
  enableAndRestart: ['Enable & Restart', '켜고 다시 시작', '啟用並重新啟動'],
  switchAndRestart: ['Switch & Restart', '전환 후 다시 시작', '切換並重新啟動'],
  networkSwitchUnavailable: ['Network switch unavailable', '네트워크 전환 불가', '無法切換網路'],
  networkSwitchFailed: [
    'Network mode could not be switched.',
    '네트워크 모드를 전환하지 못했습니다.',
    '無法切換網路模式。'
  ],
  taskFunding: ['Task Funding', '작업 자금 지원', '任務資金'],
  taskFundingDescription: [
    'Fund task addresses from Shield by hand to test funding and returns. Real tasks start on a site you connect to.',
    'Shield에서 작업 주소로 직접 자금을 보내 입금과 반환을 테스트하세요. 실제 작업은 지갑을 연결한 사이트에서 시작합니다.',
    '從 Shield 手動將資金轉入任務地址，測試資金轉入與退回。實際任務會在您連線的網站上啟動。'
  ],
  networkSwitchWarning: [
    'Switching networks cancels unsigned approvals, disconnects dApps, locks the wallet, and restarts the extension. Mainnet and testnet balances and activity remain isolated. Keystone accounts may need to reconnect a firmware export for the target network.',
    '네트워크를 전환하면 서명하지 않은 승인 요청이 취소되고 디앱 연결이 해제되며 지갑이 잠긴 후 확장 프로그램이 다시 시작됩니다. 메인넷과 테스트넷의 잔액 및 활동은 별도로 유지됩니다. Keystone 계정은 대상 네트워크용으로 펌웨어에서 내보낸 데이터를 다시 연결해야 할 수 있습니다.',
    '切換網路會取消尚未簽署的核准請求、中斷 dApp 連線、鎖定錢包並重新啟動擴充功能。主網和測試網的餘額與活動會保持分離。Keystone 帳戶可能需要使用韌體匯出的目標網路資料重新連線。'
  ],
  loadingRecipients: [
    'Loading saved recipients',
    '저장된 수신자를 불러오는 중',
    '正在載入已儲存的收款人'
  ],
  recipientsLoadFailed: [
    'Could not load saved recipients',
    '저장된 수신자를 불러오지 못했습니다.',
    '無法載入已儲存的收款人'
  ],
  contactNetwork: ['{network} network', '{network} 네트워크', '{network} 網路'],
  contactActions: ['Actions for {name}', '{name} 연락처 메뉴', '「{name}」的操作選單'],
  deleteAddress: ['Delete address', '주소 삭제', '刪除地址'],
  addAddress: ['Add address', '주소 추가', '新增地址'],
  renameContact: ['Rename contact', '연락처 이름 변경', '重新命名聯絡人'],
  renameContactDescription: [
    'Change the local contact name.',
    '이 기기에 저장된 연락처 이름을 변경합니다.',
    '變更此裝置上的聯絡人名稱。'
  ],
  contactName: ['Contact name', '연락처 이름', '聯絡人名稱'],
  deleteContact: ['Delete Contact?', '연락처를 삭제할까요?', '刪除聯絡人？'],
  deleteContactDescription: [
    '{name} will be removed from your local Address Book.',
    '이 기기의 주소록에서 ‘{name}’ 연락처가 삭제됩니다.',
    '將從此裝置的通訊錄中移除「{name}」。'
  ],
  addressAlreadySaved: [
    'This address is already saved on this network',
    '이 네트워크에 이미 저장된 주소입니다.',
    '此地址已儲存在這個網路上'
  ],
  addressSaveFailed: ['Unable to save address', '주소를 저장하지 못했습니다.', '無法儲存地址'],
  saveRecipientAddress: ['Save a recipient address', '받는 주소 저장', '儲存收款地址'],
  name: ['Name', '이름', '名稱'],
  invalidAddress: [
    'Enter a valid address for a supported network',
    '지원하는 네트워크의 유효한 주소를 입력하세요.',
    '請輸入支援網路的有效地址'
  ],
  evmNetworks: ['Ethereum & EVM networks', 'Ethereum 및 EVM 네트워크', 'Ethereum 與 EVM 網路'],
  allEvmNetworks: ['All EVM networks', '모든 EVM 네트워크', '所有 EVM 網路'],
  saveAddress: ['Save address', '주소 저장', '儲存地址'],
  contactSaveFailed: [
    'Contact could not be saved',
    '연락처를 저장하지 못했습니다.',
    '無法儲存聯絡人'
  ],
  contactLimit: [
    'Address Book supports up to {max} contacts',
    '주소록에는 연락처를 최대 {max}개까지 저장할 수 있습니다.',
    '通訊錄最多可儲存 {max} 位聯絡人'
  ],
  contactNameInvalid: [
    'Contact name must contain 1-{max} characters',
    '연락처 이름은 1~{max}자여야 합니다.',
    '聯絡人名稱須為 1 至 {max} 個字元'
  ],
  invalidEvmContact: ['Invalid EVM contact', '유효하지 않은 EVM 연락처입니다.', 'EVM 聯絡人無效'],
  enterName: ['Enter a name', '이름을 입력하세요', '請輸入名稱'],
  saveToAddressBook: ['Save to Address Book', '주소록에 저장', '儲存至通訊錄'],
  contactSaved: ['Contact saved', '연락처 저장 완료', '已儲存聯絡人'],
  saveRecipient: ['Save recipient?', '수신자를 저장할까요?', '儲存收款人？']
} as const satisfies MessageCatalog

export function settingsPasswordError(message: string) {
  if (message === settingsMessages.incorrectPassword[0])
    return { key: 'settings.incorrectPassword' } as const
  if (message === settingsMessages.requestFailed[0])
    return { key: 'settings.requestFailed' } as const
  return message
}
