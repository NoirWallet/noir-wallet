import type { MessageCatalog } from '../translator'

export const nearAccessKeyMessages = {
  accessKeys: ['Access keys', '액세스 키', '存取金鑰'],
  privateKeyManagement: ['Private Key Management', '개인 키 관리', '私鑰管理'],
  addNewAccessKey: ['Add New Access Key', '새 액세스 키 추가', '新增存取金鑰'],
  addNewAccessKeyBody: [
    'NEAR now supports ML-DSA-65, a post-quantum signature to quantum attacks.',
    'NEAR는 이제 양자 공격에 대응하는 포스트 양자 서명 ML-DSA-65를 지원합니다.',
    'NEAR 現已支援 ML-DSA-65，這是可抵禦量子攻擊的後量子簽章。'
  ],
  addAction: ['Add', '추가', '新增'],
  addKnownAccessKey: ['Add Known Access Key', '알려진 액세스 키 추가', '新增已知存取金鑰'],
  addKnownAccessKeyBody: [
    'Import an existing access key that is already on-chain but not yet known to Noir.',
    '이미 체인에 있지만 Noir가 아직 알지 못하는 액세스 키를 가져옵니다.',
    '匯入已在鏈上、但 Noir 尚未識別的存取金鑰。'
  ],
  importAction: ['Import', '가져오기', '匯入'],
  primaryKey: ['Primary Key', '기본 키', '主要金鑰'],
  setAsPrimaryKey: ['Set as Primary Key', '기본 키로 설정', '設為主要金鑰'],
  seedPhrase: ['Seed Phrase', '시드 문구', '助記詞'],
  publicKeyLabel: ['Public key', '공개 키', '公鑰'],
  keyNumber: ['Key #{n}', '키 #{n}', '金鑰 #{n}'],
  editKeyLabel: ['Edit key label', '키 이름 편집', '編輯金鑰名稱'],
  keyLabel: ['Key label', '키 이름', '金鑰名稱'],
  accessKeyLabel: ['Access Key Label', '액세스 키 이름', '存取金鑰名稱'],
  accessKeyLabelPlaceholder: [
    'Enter a label for this access key',
    '이 액세스 키의 이름을 입력하세요',
    '輸入此存取金鑰的名稱'
  ],
  saveLabel: ['Save', '저장', '儲存'],
  fullAccessKeys: ['Full access keys', '전체 액세스 키', '完整存取金鑰'],
  importAKey: ['Import a key', '키 가져오기', '匯入一把金鑰'],
  addKey: ['Add key', '키 추가', '新增金鑰'],
  switchKey: ['Switch key', '키 전환', '切換金鑰'],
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
  savedIt: ["I've saved them", '저장했습니다', '我已保存'],
  keyAdded: ['Key added', '키를 추가했습니다', '已新增金鑰'],
  setAsPrimary: ['Set as primary', '기본 키로 설정', '設為主要金鑰'],
  done: ['Done', '완료', '完成'],
  revealPrivateKey: ['Reveal private key', '개인 키 표시', '顯示私鑰'],
  revealSecret: ['Reveal secret', '비밀 표시', '顯示機密'],
  hideSecret: ['Hide secret', '비밀 숨기기', '隱藏機密'],
  copyPrivateKey: ['Copy private key', '개인 키 복사', '複製私鑰'],
  exportPrivateKey: ['Export private key', '개인 키 내보내기', '匯出私鑰'],
  revoke: ['Revoke', '해지', '撤銷'],
  revokeConfirmBody: [
    'Are you sure you want to remove this access key from your NEAR account?',
    '이 액세스 키를 NEAR 계정에서 제거하시겠습니까?',
    '確定要從 NEAR 帳戶移除此存取金鑰嗎？'
  ],
  revokeConfirmWarning: [
    'Be sure that this access key is not linked to any recovery methods you still want to use. They will no longer work.',
    '계속 사용하려는 복구 수단에 이 액세스 키가 연결되어 있지 않은지 확인하세요. 제거하면 더 이상 작동하지 않습니다.',
    '請確認這把金鑰沒有連到你之後還想使用的恢復方式。移除後那些方式將無法使用。'
  ],
  revokeAckPhrase: [
    'I understand that removing this key means its recovery phrase can no longer be used to import this account.',
    '이 키를 제거하면 연결된 복구 문구로 이 계정을 다시 가져올 수 없다는 점을 이해했습니다.',
    '我了解移除此金鑰後，其恢復助記詞將無法再用於匯入此帳戶。'
  ],
  revokeAckPhraseSibling: [
    'I understand that removing this key revokes only this key. Its recovery phrase can still import this account through the other key.',
    '이 키만 제거되며, 복구 문구는 다른 키로 이 계정을 계속 가져올 수 있다는 점을 이해했습니다.',
    '我了解這只會移除此金鑰。其恢復助記詞仍可透過另一把金鑰匯入此帳戶。'
  ],
  revokeAckPrivateKey: [
    'I understand that removing this key means this private key can no longer be used to import this account.',
    '이 키를 제거하면 이 개인 키로 이 계정을 다시 가져올 수 없다는 점을 이해했습니다.',
    '我了解移除此金鑰後，此私鑰將無法再用於匯入此帳戶。'
  ],
  removeKey: ['Remove Key', '키 제거', '移除金鑰'],
  primaryUnavailable: [
    'This account needs an existing full-access key on this device to add a key.',
    '키를 추가하려면 이 기기에 있는 기존 전체 액세스 키가 필요합니다.',
    '新增金鑰前，此帳戶需要一把已在此裝置上的完整存取金鑰來簽名。'
  ],
  noFullAccessSigningKey: [
    'This device has no full-access key on this NEAR account that can sign.',
    '이 기기에는 이 NEAR 계정에서 서명할 수 있는 전체 액세스 키가 없습니다.',
    '此裝置沒有可在這個 NEAR 帳戶上簽名的完整存取金鑰。'
  ],
  confirmationExpired: [
    'This confirmation expired. Generate the key again.',
    '이 확인이 만료되었습니다. 키를 다시 생성하세요.',
    '此確認已過期。請重新產生金鑰。'
  ],
  addingKey: ['Adding key', '키를 추가하는 중', '正在新增金鑰'],
  confirmingOnNear: ['Confirming on NEAR', 'NEAR에서 확인 중', '正在 NEAR 上確認'],
  continue: ['Continue', '계속', '繼續'],
  next: ['Next', '다음', '下一步'],
  importKey: ['Import key', '키 가져오기', '匯入金鑰'],
  cancel: ['Cancel', '취소', '取消'],
  confirm: ['Confirm', '확인', '確認'],
  retry: ['Retry', '다시 시도', '重試'],
  insufficientNearAdd: [
    'Insufficient NEAR balance. This account cannot add a key.',
    'NEAR 잔액이 부족하여 키를 추가할 수 없습니다.',
    'NEAR 餘額不足，無法新增金鑰。'
  ],
  insufficientNearRevoke: [
    'Insufficient NEAR balance. This account cannot revoke this key.',
    'NEAR 잔액이 부족하여 이 키를 해지할 수 없습니다.',
    'NEAR 餘額不足，無法撤銷此金鑰。'
  ],
  insufficientNearSetPrimary: [
    'Insufficient NEAR balance. This account cannot set this key as primary.',
    'NEAR 잔액이 부족하여 이 키를 기본 키로 설정할 수 없습니다.',
    'NEAR 餘額不足，無法將此金鑰設為主要金鑰。'
  ],
  hardwareReadOnly: [
    'This hardware wallet cannot add a quantum-resistant key yet',
    '이 하드웨어 지갑에서는 아직 양자 내성 키를 추가할 수 없습니다',
    '此硬體錢包暫時無法新增抗量子金鑰'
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
  walletPassword: ['Wallet password', '지갑 비밀번호', '錢包密碼'],
  privateKey: ['Private Key', '개인 키', '私鑰'],
  privateKeyDrawerTitle: ['Private key', '개인 키', '私鑰'],
  publicKey: ['Public Key', '공개 키', '公鑰'],
  secretPhrase: ['Secret Phrase', '복구 문구', '助記詞'],
  secretRecoveryPhrase: ['Secret Recovery Phrase', '비밀 복구 문구', '秘密恢復助記詞'],
  confirmRecoveryPhrase: ['Confirm Recovery Phrase', '복구 문구 확인', '確認恢復助記詞'],
  generateNewKey: ['Generate New Key', '새 키 생성', '產生新金鑰'],
  generateNewKeyBody: [
    'Create a new recovery phrase for this wallet',
    '이 지갑의 새 복구 문구를 만듭니다',
    '為此錢包建立新的恢復助記詞'
  ],
  hardwareKey: ['Hardware key', '하드웨어 키', '硬體金鑰'],
  hardwareKeyBody: ['Use a hardware device', '하드웨어 기기를 사용합니다', '使用硬體裝置'],
  schemeEd25519Recommended: ['ed25519 (Recommended)', 'ed25519 (권장)', 'ed25519（推薦）'],
  schemeEd25519Body: [
    'Standard NEAR key with seed phrase recovery',
    '시드 문구로 복구할 수 있는 표준 NEAR 키입니다',
    '可使用助記詞恢復的標準 NEAR 金鑰'
  ],
  schemeMlDsaBody: [
    'Post-quantum key with 24-word seed phrase recovery',
    '24개 단어 시드 문구로 복구할 수 있는 포스트 양자 키입니다',
    '可使用 24 個單字助記詞恢復的後量子金鑰'
  ],
  selectPhraseWords: [
    'Select the {first} and {second} words.',
    '{first}번째와 {second}번째 단어를 선택하세요.',
    '請選擇第 {first} 和第 {second} 個單字。'
  ],
  selectedWords: ['Selected words:', '선택한 단어:', '已選擇的單字：'],
  wordPosition: ['{position}', '{position}번째', '第 {position} 個'],
  privateKeyWarning: [
    'Be very careful where you store or share this key. Anyone who has access to it can take over this wallet account.',
    '이 키를 저장하거나 공유하는 위치에 매우 주의하세요. 이 키를 가진 사람은 이 지갑 계정을 가져갈 수 있습니다.',
    '請特別小心存放或分享此金鑰的位置。任何取得此金鑰的人都能接管此錢包帳戶。'
  ],
  phraseWarning: [
    'Save these words to a password manager, or write them down and store in a secure place. Do not share them with anyone.',
    '이 단어를 비밀번호 관리자에 저장하거나 적어 안전한 곳에 보관하세요. 누구와도 공유하지 마세요.',
    '請把這些單字存入密碼管理工具，或抄下來放在安全的地方。不要與任何人分享。'
  ],
  requestFailed: ['Could not complete this request', '요청을 완료할 수 없습니다', '無法完成此請求'],
  renameFailed: [
    'Could not save the key name',
    '키 이름을 저장하지 못했습니다',
    '無法儲存金鑰名稱'
  ],
  addedWithoutName: [
    'Key added, but its name was not saved. Rename it in Access Keys.',
    '키가 추가되었지만 이름은 저장되지 않았습니다. 액세스 키에서 이름을 변경하세요.',
    '已新增金鑰，但未儲存名稱。請在存取金鑰中重新命名。'
  ],
  openLedgerFailed: [
    'Could not open the Ledger tab',
    'Ledger 탭을 열지 못했습니다',
    '無法開啟 Ledger 分頁'
  ],
  signingFailed: [
    'Could not sign this NEAR key change.',
    '이 NEAR 키 변경에 서명할 수 없습니다.',
    '無法簽署此 NEAR 金鑰變更。'
  ],
  rpcFailed: [
    'NEAR is temporarily unavailable.',
    'NEAR를 일시적으로 사용할 수 없습니다.',
    'NEAR 暫時無法使用。'
  ],
  confirmationMismatch: [
    'Those words do not match',
    '입력한 단어가 일치하지 않습니다',
    '這些單字不相符'
  ],
  importWarning: [
    'Only a full-access key that is already on this account can be imported.',
    '이 계정에 이미 있는 전체 액세스 키만 가져올 수 있습니다.',
    '只能匯入已經在此帳戶上的完整存取金鑰。'
  ],
  exportWarning: [
    'Never share this private key. Anyone with it can permanently move the assets for this account.',
    '이 개인 키를 절대 공유하지 마세요. 이 키를 가진 사람은 이 계정의 자산을 영구적으로 옮길 수 있습니다.',
    '切勿分享此私鑰。持有此私鑰的人可以永久移轉此帳戶的資產。'
  ],
  backupWarningTitle: [
    'Write down these 24 words',
    '이 24개 단어를 적어 두세요',
    '請寫下這 24 個單字'
  ],
  backupWarningBody: [
    'Anyone with these words can move this account. Noir cannot show them again.',
    '이 단어를 가진 사람은 이 계정을 옮길 수 있습니다. Noir는 이 단어를 다시 보여 주지 않습니다.',
    '持有這些單字的人可以移轉此帳戶。Noir 無法再次顯示這些單字。'
  ],
  peaReadOnly: [
    'This account cannot add a quantum-resistant key',
    '이 계정에서는 양자 내성 키를 추가할 수 없습니다',
    '此帳戶無法新增抗量子金鑰'
  ],
  seedUsedByAnotherAccount: [
    "This wallet's key is already a full-access key on another account, so this add uses a new 24-word phrase.",
    '이 지갑의 키는 이미 다른 계정의 전체 액세스 키입니다. 새 24단어 문구로 추가합니다.',
    '此錢包的金鑰已是另一個帳戶的完整存取金鑰，因此這次會使用新的 24 個單字助記詞。'
  ],
  otherWalletPrimaryWarning: [
    'Another wallet uses this key as its primary key.',
    '다른 지갑이 이 키를 기본 키로 사용하고 있습니다.',
    '另一個錢包把此金鑰設為主要金鑰。'
  ],
  revokeReasonPrimary: [
    'Set another key as primary before revoking this one',
    '이 키를 해지하기 전에 다른 키를 기본 키로 설정하세요',
    '撤銷此金鑰前，請先將另一把金鑰設為主要金鑰'
  ],
  revokeReasonLastKey: [
    'Keep at least one key this wallet can sign',
    '이 지갑이 서명할 수 있는 키를 하나 이상 남겨 두세요',
    '請至少保留一把此錢包可以簽名的金鑰'
  ],
  revokeReasonHashOnly: [
    'This key cannot be revoked without its full public key',
    '전체 공개 키가 없으면 이 키를 해지할 수 없습니다',
    '沒有完整公鑰時無法撤銷此金鑰'
  ],
  revokeReasonUnsupported: [
    'This key cannot be revoked from this wallet',
    '이 지갑에서는 이 키를 해지할 수 없습니다',
    '此錢包無法撤銷這把金鑰'
  ],
  revokeImportedKey: [
    'The private key used to import this wallet cannot be deleted',
    '지갑을 가져올 때 사용한 개인 키는 삭제할 수 없습니다',
    '無法刪除匯入錢包時使用的私鑰'
  ],
  reopenToContinue: [
    'Reopen this page to continue.',
    '계속하려면 이 페이지를 다시 여세요.',
    '請重新開啟此頁面以繼續。'
  ],
  copy: ['Copy', '복사', '複製'],
  privateKeyOrSeed: ['Private Key / Seed Phrase', '개인 키 / 시드 문구', '私鑰 / 助記詞'],
  privateKeyOrSeedBody: [
    'Paste a private key or a 12/24-word phrase for a key already on this account.',
    '이 계정에 이미 있는 키의 개인 키 또는 12/24단어 문구를 붙여 넣으세요.',
    '貼上已在此帳戶上的金鑰私鑰，或 12/24 個單字助記詞。'
  ],
  importMaterialPlaceholder: [
    'ed25519:... or ml-dsa-65:... or a 12/24-word phrase',
    'ed25519:... 또는 ml-dsa-65:... 또는 12/24단어 문구',
    'ed25519:... 或 ml-dsa-65:... 或 12/24 個單字助記詞'
  ],
  connectLedger: ['Connect Ledger', 'Ledger 연결', '連接 Ledger'],
  connectingLedger: ['Connecting Ledger', 'Ledger 연결 중', '正在連接 Ledger'],
  continueInLedgerTab: [
    'Continue in the browser tab to connect your Ledger.',
    'Ledger를 연결하려면 브라우저 탭에서 계속 진행하세요.',
    '請在瀏覽器分頁中繼續連接 Ledger。'
  ],
  ledgerRequestExpired: [
    'This Ledger request expired. Close this tab and try again from the wallet.',
    '이 Ledger 요청이 만료되었습니다. 이 탭을 닫고 지갑에서 다시 시도하세요.',
    '此 Ledger 請求已過期。請關閉此分頁，並從錢包再試一次。'
  ],
  hdPath: ['HD path', 'HD 경로', 'HD 路徑'],
  derivationIndex: ['Index', '인덱스', '索引'],
  invalidDerivationPath: [
    'Enter a valid NEAR derivation path.',
    '유효한 NEAR 파생 경로를 입력하세요.',
    '請輸入有效的 NEAR 衍生路徑。'
  ]
} as const satisfies MessageCatalog
