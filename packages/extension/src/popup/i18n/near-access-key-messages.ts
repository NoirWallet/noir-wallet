import type { MessageCatalog } from './messages'

export const nearAccessKeyMessages = {
  accessKeys: ['Access keys', '액세스 키', '存取金鑰'],
  fullAccessKeys: ['Full access keys', '전체 액세스 키', '完整存取金鑰'],
  appKeys: ['App keys', '앱 키', '應用程式金鑰'],
  appKeysCount: ['App keys ({count})', '앱 키 ({count})', '應用程式金鑰 ({count})'],
  importAKey: ['Import a key', '키 가져오기', '匯入一把金鑰'],
  addKey: ['Add key', '키 추가', '新增金鑰'],
  primary: ['Primary', '기본', '主要'],
  notAdded: ['Not added', '추가되지 않음', '尚未加入'],
  notOnThisDevice: ['Not on this device', '이 기기에 없음', '不在此裝置上'],
  schemeEd25519: ['Ed25519', 'Ed25519', 'Ed25519'],
  schemeMlDsa65: ['ML-DSA-65', 'ML-DSA-65', 'ML-DSA-65'],
  sourceWalletPhrase: [
    "From this wallet's recovery phrase",
    '이 지갑의 복구 문구에서 만듭니다',
    '來自此錢包的助記詞'
  ],
  sourceNewPhrase: ['New 24-word recovery phrase', '새 24단어 복구 문구', '新的 24 個單字助記詞'],
  networkFee: ['Network fee', '네트워크 수수료', '網路費用'],
  storageDeposit: [
    'Storage deposit about 0.0008 NEAR, returned on revoke',
    '스토리지 보증금 약 0.0008 NEAR, 해지하면 반환됩니다',
    '儲存保證金約 0.0008 NEAR，撤銷時退回'
  ],
  savedIt: ["I've saved it", '저장했습니다', '我已保存'],
  keyAdded: ['Key added', '키를 추가했습니다', '已新增金鑰'],
  setAsPrimary: ['Set as primary', '기본 키로 설정', '設為主要金鑰'],
  done: ['Done', '완료', '完成'],
  revealPrivateKey: ['Reveal private key', '개인 키 표시', '顯示私鑰'],
  copyPrivateKey: ['Copy private key', '개인 키 복사', '複製私鑰'],
  exportPrivateKey: ['Export private key', '개인 키 내보내기', '匯出私鑰'],
  revoke: ['Revoke', '해지', '撤銷'],
  addingKey: ['Adding key', '키를 추가하는 중', '正在新增金鑰'],
  confirmingOnNear: ['Confirming on NEAR', 'NEAR에서 확인 중', '正在 NEAR 上確認'],
  continue: ['Continue', '계속', '繼續'],
  next: ['Next', '다음', '下一步'],
  importKey: ['Import key', '키 가져오기', '匯入金鑰'],
  cancel: ['Cancel', '취소', '取消'],
  confirm: ['Confirm', '확인', '確認'],
  retry: ['Retry', '다시 시도', '重試'],
  addNearToAddKey: [
    'Add NEAR to this account to add a key',
    '키를 추가하려면 이 계정에 NEAR를 넣으세요',
    '請向此帳戶存入 NEAR，才能新增金鑰'
  ],
  ledgerReadOnly: [
    'Ledger cannot add a quantum-resistant key yet',
    'Ledger에서는 아직 양자 내성 키를 추가할 수 없습니다',
    'Ledger 暫時無法新增抗量子金鑰'
  ],
  incorrectPassword: ['Incorrect password', '비밀번호가 올바르지 않습니다', '密碼錯誤'],
  setEd25519Primary: [
    'Set an Ed25519 key as primary to use this feature',
    '이 기능을 사용하려면 Ed25519 키를 기본 키로 설정하세요',
    '請將 Ed25519 金鑰設為主要金鑰，才能使用此功能'
  ],
  shieldIntentsUnavailable: [
    'Shield and Intents will be unavailable',
    'Shield와 Intents를 사용할 수 없게 됩니다',
    'Shield 與 Intents 將無法使用'
  ],
  quantumReadyChange: [
    'The security status will change to Quantum ready',
    '보안 상태가 양자 준비로 바뀝니다',
    '安全狀態將變為量子就緒'
  ],
  notAddedFee: [
    'Network fee and a storage deposit of about 0.0008 NEAR. This key must be added on-chain first.',
    '네트워크 수수료와 약 0.0008 NEAR의 스토리지 보증금이 필요합니다. 이 키를 먼저 체인에 추가해야 합니다.',
    '需支付網路費用，以及約 0.0008 NEAR 的儲存保證金。此金鑰必須先加入鏈上。'
  ],
  revokeRecoverPhrase: [
    "Recover with this wallet's recovery phrase",
    '이 지갑의 복구 문구로 복구할 수 있습니다',
    '可使用此錢包的助記詞恢復'
  ],
  revokeRecoverSavedWords: [
    'Recover with the 24 words you saved',
    '저장한 24개 단어로 복구할 수 있습니다',
    '可使用您保存的 24 個單字恢復'
  ],
  securityClassical: ['Classical', '클래식', '傳統'],
  securityQuantumReady: ['Quantum ready', '양자 준비', '量子就緒'],
  securityPostQuantum: ['Post-quantum protected', '포스트 양자 보호', '後量子保護'],
  keyNotForAccount: [
    'This key does not belong to this account',
    '이 키는 이 계정의 키가 아닙니다',
    '此金鑰不屬於這個帳戶'
  ],
  keyAlreadyAdded: [
    'This key is already added',
    '이 키는 이미 추가되어 있습니다',
    '此金鑰已經加入'
  ],
  invalidKeyFormat: ['Invalid key format', '키 형식이 올바르지 않습니다', '金鑰格式無效'],
  formatNearEd25519: ['near_ed25519', 'near_ed25519', 'near_ed25519'],
  formatNearMlDsa65: ['near_ml_dsa_65', 'near_ml_dsa_65', 'near_ml_dsa_65'],
  primaryKeyUpdated: ['Primary key updated', '기본 키를 업데이트했습니다', '已更新主要金鑰'],
  keyType: ['Key type', '키 유형', '金鑰類型'],
  enterPassword: ['Enter password', '비밀번호 입력', '輸入密碼'],
  walletPassword: ['Wallet password', '지갑 비밀번호', '錢包密碼']
} as const satisfies MessageCatalog
