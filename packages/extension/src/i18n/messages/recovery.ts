import type { MessageCatalog } from '../translator'

export const recoveryMessages = {
  phraseBackupReminder: [
    'Recovery phrase backup reminder',
    '비밀 복구 구문 백업 알림',
    '助記詞備份提醒'
  ],
  backUpPhraseFor: [
    'Back up the recovery phrase for “{wallet}”.',
    '“{wallet}”의 비밀 복구 구문을 백업하세요.',
    '請備份「{wallet}」的助記詞。'
  ],
  backUp: ['Back up', '백업하기', '備份'],
  backup: ['Back up recovery phrase', '비밀 복구 구문 백업', '備份助記詞'],
  view: ['View recovery phrase', '비밀 복구 구문 보기', '查看助記詞'],
  reveal: ['Reveal recovery phrase', '비밀 복구 구문 표시', '顯示助記詞'],
  walletUnavailable: ['Wallet unavailable.', '지갑을 사용할 수 없습니다.', '錢包無法使用。'],
  sharingRisk: [
    'Make sure no one can see your screen before you reveal your recovery phrase.',
    '비밀 복구 구문을 표시하기 전에 다른 사람이 화면을 볼 수 없는지 확인하세요.',
    '顯示助記詞前，請確認沒有人能看到您的畫面。'
  ],
  neverShare: [
    'Never share your recovery phrase. Anyone who has it can take your funds.',
    '비밀 복구 구문은 누구에게도 공유하지 마세요. 비밀 복구 구문을 아는 사람은 자산을 가져갈 수 있습니다.',
    '切勿分享助記詞。任何取得助記詞的人都能轉走您的資產。'
  ],
  passwordLabel: ['Password', '비밀번호', '密碼'],
  passwordRequired: ['Please enter your password', '비밀번호를 입력해 주세요.', '請輸入密碼。'],
  revealFailed: [
    'Could not load the recovery phrase.',
    '비밀 복구 구문을 불러오지 못했습니다.',
    '無法載入助記詞。'
  ],
  unlockToReveal: ['Unlock to reveal', '잠금 해제 후 보기', '解鎖並查看'],
  confirmBackup: ['Confirm backup', '백업 확인', '確認備份'],
  prepareBackup: ['Preparing backup check', '백업 확인 준비 중', '準備確認備份'],
  wordNumber: ['Word {number}', '{number}번째 단어', '第 {number} 個單字'],
  continue: ['Continue', '계속', '繼續']
} as const satisfies MessageCatalog
