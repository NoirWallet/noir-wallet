import type { MessageCatalog } from '../translator'

export const ledgerApprovalMessages = {
  connectTitle: ['Connect your Ledger', 'Ledger를 연결하세요', '連接您的 Ledger'],
  connectIntro: ['To continue, make sure:', '계속하려면 다음을 확인하세요.', '若要繼續，請確認：'],
  connectUsb: [
    'Your Ledger is plugged in with a USB data cable.',
    'Ledger가 USB 데이터 케이블로 연결되어 있습니다.',
    '您的 Ledger 已用 USB 資料傳輸線接上。'
  ],
  connectRetryCable: [
    'Try another USB cable or port.',
    '다른 USB 케이블이나 포트를 사용해 보세요.',
    '請改用其他 USB 傳輸線或連接埠。'
  ],
  connectRestart: [
    'Restart the Ledger and try connecting again.',
    'Ledger를 다시 시작한 다음 연결을 다시 시도하세요.',
    '請重新啟動 Ledger，然後再次嘗試連接。'
  ],
  cantConnect: [
    "Can't connect your Ledger?",
    'Ledger에 연결할 수 없나요?',
    '無法連接您的 Ledger？'
  ],
  continue: ['Continue', '계속', '繼續'],
  reject: ['Reject', '거부', '拒絕'],
  connectLedger: ['Connect Ledger', 'Ledger 연결', '連接 Ledger'],
  reconnect: ['Reconnect and try again', '다시 연결하고 재시도', '重新連接並再試一次'],
  reviewOnDevice: [
    'Review and confirm on your Ledger',
    'Ledger에서 내용을 확인하고 승인하세요',
    '請在您的 Ledger 上檢閱並確認'
  ],
  signWithLedger: ['Sign with Ledger', 'Ledger로 서명', '使用 Ledger 簽署'],
  confirmUsingHardware: [
    'Confirm using your hardware wallet',
    '하드웨어 지갑에서 확인하세요',
    '請使用您的硬體錢包確認'
  ],
  statusConfirmed: ['Confirmed', '확인 완료', '已確認'],
  statusFailed: ['Failed', '실패', '失敗'],
  statusWaiting: ['Waiting for signature', '서명 대기 중', '等待簽署'],
  statusPending: ['Pending', '대기 중', '等待處理'],
  openAppAction: ['Open the {app} app', '{app} 앱 열기', '開啟 {app} 應用程式'],
  openAppRejected: [
    'The request to open the {app} app was rejected on your Ledger.',
    'Ledger에서 {app} 앱 열기 요청이 거부되었습니다.',
    '您的 Ledger 已拒絕開啟 {app} 應用程式的請求。'
  ],
  signingCouldNotStart: [
    'Ledger signing could not start',
    'Ledger 서명을 시작하지 못했습니다',
    '無法開始 Ledger 簽署'
  ],
  signingCancelled: [
    'Ledger signing was cancelled. Review this action again.',
    'Ledger 서명이 취소되었습니다. 이 작업을 다시 검토하세요.',
    'Ledger 簽署已取消。請再次檢閱這項操作。'
  ],
  unlockTitle: ['Unlock your Ledger', 'Ledger 잠금 해제', '解鎖您的 Ledger'],
  unlockBody: [
    'Unlock your Ledger with its PIN, then try again.',
    'PIN으로 Ledger 잠금을 해제한 다음 다시 시도하세요.',
    '請輸入 PIN 解鎖 Ledger，然後再試一次。'
  ],
  blindTitle: ['Turn on blind signing', '블라인드 서명 사용', '開啟盲簽'],
  blindBody: [
    "The {app} app is open. Turn on blind signing in that app's settings.",
    '{app} 앱이 열려 있습니다. 해당 앱 설정에서 블라인드 서명을 켜세요.',
    '{app} 應用程式已開啟。請在該應用程式的設定中開啟盲簽。'
  ],
  openAppTitle: ['Open the {app} app', '{app} 앱 열기', '開啟 {app} 應用程式'],
  openAppBody: [
    'Open the {app} app on your Ledger.',
    'Ledger에서 {app} 앱을 여세요.',
    '請在 Ledger 上開啟 {app} 應用程式。'
  ],
  installTitle: ['Install the {app} app', '{app} 앱 설치', '安裝 {app} 應用程式'],
  installBody: [
    'The {app} app is not installed. Install it in Ledger Wallet.',
    '{app} 앱이 설치되어 있지 않습니다. Ledger Wallet에서 설치하세요.',
    '尚未安裝 {app} 應用程式。請在 Ledger Wallet 中安裝。'
  ],
  busyTitle: ['Ledger is busy', 'Ledger가 사용 중입니다', 'Ledger 忙碌中'],
  busyBody: [
    'Your Ledger is busy with another screen. Close it on the device, then try again.',
    'Ledger에서 다른 화면을 닫은 후 다시 시도하세요.',
    '請先關閉 Ledger 上的其他畫面，再試一次。'
  ],
  multipleTitle: ['One Ledger at a time', '한 번에 Ledger 하나만', '一次連接一台 Ledger'],
  multipleBody: [
    'Leave one Ledger connected, then try again.',
    'Ledger를 하나만 연결한 상태로 다시 시도하세요.',
    '請只留下一台已連接的 Ledger，然後再試一次。'
  ],
  mismatchTitle: ['Wrong Ledger account', '잘못된 Ledger 계정', 'Ledger 帳戶不符'],
  mismatchBody: [
    'This Ledger is not the account being approved.',
    '이 Ledger는 승인하려는 계정이 아닙니다.',
    '這台 Ledger 不是正在核准的帳戶。'
  ],
  invalidDataTitle: [
    'Ledger rejected the data',
    'Ledger가 데이터를 거부했습니다',
    'Ledger 拒絕了這筆資料'
  ],
  invalidDataBody: [
    'The data was rejected, or the Ethereum app needs an update.',
    '데이터가 거부되었거나 Ethereum 앱을 업데이트해야 합니다.',
    '資料遭到拒絕，或需要更新 Ethereum 應用程式。'
  ],
  failedTitle: ['Ledger signing failed', 'Ledger 서명에 실패했습니다', 'Ledger 簽署失敗'],
  attentionTitle: ['Ledger needs attention', 'Ledger 확인이 필요합니다', 'Ledger 需要處理'],
  attentionBody: [
    'Open the {app} app on your Ledger.',
    'Ledger에서 {app} 앱을 여세요.',
    '請在 Ledger 上開啟 {app} 應用程式。'
  ]
} as const satisfies MessageCatalog
