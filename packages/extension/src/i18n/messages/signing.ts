import type { MessageCatalog } from '../translator'

export const signingMessages = {
  rejected: [
    'You rejected the signature. Review this action again.',
    '서명을 거절했습니다. 이 작업을 다시 검토하세요.',
    '您已拒絕簽署。請重新檢閱此操作。'
  ],
  ledgerConfirmationTimedOut: [
    'Ledger confirmation timed out. Finish or reject the request on your Ledger, then review this action again.',
    'Ledger 확인 시간이 초과되었습니다. Ledger에서 요청을 완료하거나 거부한 뒤 이 작업을 다시 검토하세요.',
    'Ledger 確認已逾時。請在 Ledger 上完成或拒絕該請求，然後重新檢閱此操作。'
  ],
  reviewExpired: [
    'The review expired. Review this action again.',
    '검토가 만료되었습니다. 이 작업을 다시 검토하세요.',
    '檢閱已過期。請重新檢閱此操作。'
  ],
  contractCreation: ['Contract creation', '컨트랙트 생성', '建立合約'],
  contractCreationDetail: [
    'This transaction creates a contract instead of calling an existing address.',
    '이 거래는 기존 주소를 호출하는 대신 새 컨트랙트를 생성합니다.',
    '這筆交易會建立新合約，而不是呼叫現有地址。'
  ],
  externalInput: ['External Bitcoin input', '외부 Bitcoin 입력', '外部 Bitcoin 輸入'],
  externalInputDetail: [
    'At least one input is not owned by the signing account.',
    '서명 계정이 소유하지 않은 입력이 하나 이상 있습니다.',
    '至少有一筆輸入不屬於簽署帳戶。'
  ],
  missingChainBinding: ['Missing chain binding', '체인 지정 누락', '未綁定區塊鏈'],
  missingChainBindingDetail: [
    'The signed content does not uniquely bind the intended chain.',
    '서명할 내용이 대상 체인에만 한정되지 않습니다.',
    '簽署內容並未唯一綁定至目標區塊鏈。'
  ],
  nonDefaultSighash: ['Non-default signature rules', '기본값과 다른 서명 규칙', '非預設簽署規則'],
  nonDefaultSighashDetail: [
    'At least one Bitcoin input uses a non-default sighash type.',
    '하나 이상의 Bitcoin 입력이 기본값과 다른 sighash 유형을 사용합니다.',
    '至少有一筆 Bitcoin 輸入使用非預設的 sighash 類型。'
  ],
  unknownOutput: ['Unknown Bitcoin output', '알 수 없는 Bitcoin 출력', '未知的 Bitcoin 輸出'],
  unknownOutputDetail: [
    'An output could not be verified as a recipient or change output.',
    '수취인에게 보내는 출력인지 거스름돈 출력인지 확인할 수 없는 출력이 있습니다.',
    '有一筆輸出無法確認是收款人輸出還是找零輸出。'
  ],
  unrecognizedCall: ['Unknown contract call', '알 수 없는 컨트랙트 호출', '未知的合約呼叫'],
  unrecognizedCallDetail: [
    'The contract method could not be decoded. Noir Wallet will not sign it.',
    '컨트랙트 메서드를 해석할 수 없습니다. Noir Wallet은 이 요청에 서명하지 않습니다.',
    '無法解碼合約方法。Noir Wallet 不會簽署此請求。'
  ],
  reviewCall: [
    'The contract method could not be decoded. Verify the destination and full calldata before continuing.',
    '컨트랙트 메서드를 해석할 수 없습니다. 계속하기 전에 대상 주소와 전체 호출 데이터를 확인하세요.',
    '無法解碼合約方法。繼續前請核對目標地址和完整的呼叫資料。'
  ],
  unrecognizedInstruction: [
    'Unknown Solana instruction',
    '알 수 없는 Solana 명령',
    '未知的 Solana 指令'
  ],
  unrecognizedInstructionDetail: [
    'An instruction could not be decoded. Verify its program, accounts, and raw data.',
    '명령을 해석할 수 없습니다. 해당 프로그램, 계정 및 원본 데이터를 확인하세요.',
    '無法解碼指令。請核對其程式、帳戶和原始資料。'
  ],
  simulationFailed: ['Simulation failed', '시뮬레이션 실패', '模擬失敗'],
  simulationFailedDetail: [
    'The network could not simulate this transaction successfully. It may fail or still charge a fee.',
    '네트워크에서 이 거래를 시뮬레이션하지 못했습니다. 거래가 실패할 수 있으며 실패해도 수수료가 부과될 수 있습니다.',
    '網路未能成功模擬這筆交易。交易可能失敗，即使失敗也可能收取手續費。'
  ],
  unrecognizedAction: ['Unknown NEAR action', '알 수 없는 NEAR 작업', '未知的 NEAR 操作'],
  unrecognizedActionDetail: [
    'An action could not be decoded. Noir Wallet will not sign it.',
    '작업을 해석할 수 없습니다. Noir Wallet은 이 요청에 서명하지 않습니다.',
    '無法解碼操作。Noir Wallet 不會簽署此請求。'
  ],
  activePermission: ['TRON active permission', 'TRON 활성 권한', 'TRON 主動權限'],
  activePermissionDetail: [
    'This uses an active permission. Its operations, keys, weights, and threshold must be verified before signing.',
    '활성 권한을 사용합니다. 서명 전에 허용된 작업, 키, 가중치 및 임곗값을 확인해야 합니다.',
    '此請求使用主動權限。簽署前必須核對允許的操作、金鑰、權重和門檻值。'
  ],
  ownerSignerMismatch: ['Owner and signer differ', '소유자와 서명자 불일치', '擁有者與簽署者不符'],
  ownerSignerMismatchDetail: [
    'The TRON contract owner is different from the selected signing address.',
    'TRON 컨트랙트 소유자가 선택한 서명 주소와 다릅니다.',
    'TRON 合約擁有者與所選的簽署地址不同。'
  ],
  multisign: ['Partially signed transaction', '일부 서명된 거래', '已部分簽署的交易'],
  multisignDetail: [
    'This TRON transaction already contains one or more signatures.',
    '이 TRON 거래에는 이미 하나 이상의 서명이 있습니다.',
    '這筆 TRON 交易已包含一或多個簽章。'
  ],
  tokenApproval: ['Token spending approval', '토큰 사용 승인', '代幣支出授權'],
  tokenApprovalDetail: [
    'This lets another address spend tokens from the owner account.',
    '다른 주소가 소유자 계정의 토큰을 사용할 수 있게 됩니다.',
    '這會允許其他地址動用擁有者帳戶中的代幣。'
  ],
  unlimitedTokenApproval: ['Unlimited token approval', '무제한 토큰 사용 승인', '無限額代幣授權'],
  unlimitedTokenApprovalDetail: [
    'The allowance is the maximum uint256 value and does not expire automatically.',
    '사용 한도가 uint256 최댓값이며 자동으로 만료되지 않습니다.',
    '授權額度為 uint256 的最大值，且不會自動到期。'
  ],
  authorityChange: ['Token authority change', '토큰 권한 변경', '變更代幣權限'],
  authorityChangeDetail: [
    'This gives control of a token account or mint to another address, or removes that control permanently.',
    '토큰 계정 또는 민트의 제어 권한을 다른 주소로 넘기거나 영구적으로 제거합니다.',
    '這會將代幣帳戶或鑄幣帳戶的控制權轉交給其他地址，或永久移除該控制權。'
  ],
  opaqueMessage: ['Opaque signed content', '직접 읽을 수 없는 서명 내용', '無法直接閱讀的簽署內容'],
  opaqueMessageDetail: [
    'The content is not plain UTF-8 text. Verify its digest and source carefully.',
    '내용이 일반 UTF-8 텍스트가 아닙니다. 해시 요약값과 출처를 주의 깊게 확인하세요.',
    '此內容不是 UTF-8 純文字。請仔細核對摘要和來源。'
  ],
  issueItem: [
    '{description} Item {number}.',
    '{description} 항목 {number}.',
    '{description}第 {number} 項。'
  ],
  request: ['Request', '요청', '請求'],
  schema: ['Schema', '스키마', '結構描述'],
  chainId: ['Chain ID', '체인 ID', '鏈 ID'],
  content: ['Content', '내용', '內容'],
  empty: ['(empty)', '(비어 있음)', '（空白）'],
  encoding: ['{label} encoding', '{label} 인코딩', '{label}編碼'],
  size: ['{label} size', '{label} 크기', '{label}大小'],
  byteCount: ['{count} bytes', '{count}바이트', '{count} 位元組'],
  yes: ['Yes', '예', '是'],
  no: ['No', '아니요', '否'],
  signer: ['Signer', '서명자', '簽署者'],
  owner: ['Owner', '소유자', '擁有者'],
  receiver: ['Receiver', '수신자', '接收方'],
  publicKey: ['Public key', '공개 키', '公鑰'],
  nonce: ['Nonce', '논스', 'Nonce'],
  rawAmount: ['Raw amount', '원시 수량', '原始數量'],
  permission: ['Permission', '권한', '權限'],
  contract: ['Contract', '컨트랙트', '合約'],
  contractData: ['Contract data', '컨트랙트 데이터', '合約資料'],
  calldata: ['Calldata', '호출 데이터', '呼叫資料'],
  selector: ['Method selector', '메서드 선택자', '方法選擇器'],
  shieldZcash: ['Shield Zcash', 'Zcash 보호', '屏蔽 Zcash'],
  sendZcash: ['Send Zcash', 'Zcash 보내기', '發送 Zcash'],
  shieldDetail: [
    'Moves transparent funds into the shielded pool.',
    '투명 자금을 보호 풀로 옮깁니다.',
    '將透明資金轉入屏蔽池。'
  ],
  fundingSource: ['Funding source', '자금 출처', '資金來源'],
  transparent: ['transparent', '투명', '透明'],
  shielded: ['shielded', '보호', '屏蔽'],
  transparentInputs: ['Transparent inputs', '투명 입력', '透明輸入'],
  shieldedInputs: ['Shielded inputs', '보호 입력', '屏蔽輸入'],
  transparentOutputs: ['Transparent outputs', '투명 출력', '透明輸出'],
  shieldedOutputs: ['Shielded outputs', '보호 출력', '屏蔽輸出'],
  recipients: ['Recipients ({count})', '수취인 ({count})', '收款人（{count}）'],
  zcashMessage: ['Sign Zcash message', 'Zcash 메시지 서명', '簽署 Zcash 訊息'],
  zcashMessageDetail: [
    'Signing proves control of this address and does not move funds.',
    '서명은 이 주소의 제어 권한을 증명하며 자금을 이동하지 않습니다.',
    '簽署可證明您掌控此地址，不會轉移資金。'
  ],
  createContract: ['Create contract', '컨트랙트 생성', '建立合約'],
  evmTransaction: ['Review EVM transaction', 'EVM 거래 검토', '檢閱 EVM 交易'],
  deployDetail: [
    'Deploys a new smart contract.',
    '새 스마트 컨트랙트를 배포합니다.',
    '部署新的智慧合約。'
  ],
  nativeValue: ['Native value', '네이티브 토큰 수량', '原生代幣數量'],
  maxFee: ['Maximum fee', '최대 수수료', '最高手續費'],
  execution: ['Execution', '실행 방식', '執行方式'],
  publicOnChain: ['Public on-chain', '온체인 공개', '鏈上公開'],
  gasLimit: ['Gas limit', '가스 한도', 'Gas 上限'],
  transactionType: ['Transaction type', '거래 유형', '交易類型'],
  gasPrice: ['Gas price', '가스 가격', 'Gas 價格'],
  maxGasFee: ['Max fee per gas', '가스당 최대 수수료', '每單位 Gas 的最高手續費'],
  priorityGasFee: ['Priority fee per gas', '가스당 우선 수수료', '每單位 Gas 的優先費'],
  calldataRequest: ['Calldata request', '호출 데이터 요청', '呼叫資料請求'],
  accessListEntries: ['Access list entries', '접근 목록 항목 수', '存取清單項目數'],
  requestedMethod: ['Requested method', '요청한 메서드', '請求的方法'],
  requestedSpender: ['Requested spender', '요청한 사용 권한자', '請求的支出方'],
  requestedAllowance: ['Requested allowance', '요청한 사용 한도', '請求的授權額度'],
  requestedRecipient: ['Requested recipient', '요청한 수취인', '請求的收款人'],
  requestedSender: ['Requested sender', '요청한 발신자', '請求的發送人'],
  requestedAmount: ['Requested amount', '요청 수량', '請求的數量'],
  evmMessage: ['Sign EVM message', 'EVM 메시지 서명', '簽署 EVM 訊息'],
  evmMessageDetail: [
    'A signature can authorize off-chain actions. It does not directly submit a transaction.',
    '서명으로 오프체인 작업을 승인할 수 있습니다. 서명 자체로 거래가 제출되지는 않습니다.',
    '簽署可授權鏈下操作，不會直接提交交易。'
  ],
  tokenTransferAuthorization: ['Token transfer authorization', '토큰 전송 승인', '代幣轉帳授權'],
  tokenAuthorization: ['Token authorization', '토큰 승인', '代幣授權'],
  signTypedData: ['Sign typed data', '구조화된 데이터 서명', '簽署型別化資料'],
  typedDataDetail: [
    'This signature may authorize off-chain or on-chain actions.',
    '이 서명으로 오프체인 또는 온체인 작업을 승인할 수 있습니다.',
    '此簽章可能授權鏈下或鏈上操作。'
  ],
  typedData: ['Typed data', '구조화된 데이터', '型別化資料'],
  primaryType: ['Primary type', '기본 유형', '主要型別'],
  digest: ['Digest', '해시 요약값', '摘要'],
  onSubmission: ['On submission', '제출 시', '提交時'],
  unixTime: ['Unix time {time}', '유닉스 시간 {time}', 'Unix 時間 {time}'],
  bitcoinTransaction: ['Sign Bitcoin transaction', 'Bitcoin 거래 서명', '簽署 Bitcoin 交易'],
  psbtVersion: ['PSBT version', 'PSBT 버전', 'PSBT 版本'],
  totalInput: ['Total input', '총 입력', '輸入總額'],
  totalOutput: ['Total output', '총 출력', '輸出總額'],
  signingInputs: ['Signing inputs', '서명할 입력', '待簽署的輸入'],
  outputs: ['Outputs ({count})', '출력 ({count})', '輸出（{count}）'],
  output: ['Output {number}', '출력 {number}', '輸出 {number}'],
  recipientOutput: ['recipient', '수취인', '收款人'],
  changeOutput: ['change', '거스름돈', '找零'],
  unknownOutputType: ['unknown', '알 수 없음', '未知'],
  script: ['Script', '스크립트', '指令碼'],
  inputs: ['Inputs ({count})', '입력 ({count})', '輸入（{count}）'],
  input: ['Input {number}', '입력 {number}', '輸入 {number}'],
  signingInput: ['signing-account', '서명 계정', '簽署帳戶'],
  external: ['external', '외부', '外部'],
  outpoint: ['Outpoint', '이전 출력 참조', '前筆輸出參照'],
  bitcoinMessage: ['Sign Bitcoin message', 'Bitcoin 메시지 서명', '簽署 Bitcoin 訊息'],
  bitcoinMessageDetail: [
    'BIP-322 proves control of the selected Bitcoin address.',
    'BIP-322는 선택한 Bitcoin 주소의 제어 권한을 증명합니다.',
    'BIP-322 可證明您掌控所選的 Bitcoin 地址。'
  ],
  solanaTransaction: ['Sign Solana transaction', 'Solana 거래 서명', '簽署 Solana 交易'],
  messageVersion: ['Message version', '메시지 버전', '訊息版本'],
  feePayer: ['Fee payer', '수수료 납부자', '手續費支付方'],
  recentBlockhash: ['Recent blockhash', '최근 블록 해시', '近期區塊雜湊'],
  requiredSigners: ['Required signers', '필수 서명자', '必要簽署者'],
  addressTableLookups: ['Address table lookups', '주소 테이블 조회 수', '地址表查詢數'],
  rpcFee: ['RPC total fee', 'RPC 총 수수료', 'RPC 總手續費'],
  unavailable: ['Unavailable', '확인 불가', '無法取得'],
  computeUnitLimit: ['Compute unit limit', '연산 단위 한도', '運算單位上限'],
  cuPrice: ['CU price', 'CU 가격', 'CU 單價'],
  maxPriorityFee: ['Max priority fee', '최대 우선 수수료', '最高優先費'],
  simulation: ['Simulation', '시뮬레이션', '模擬'],
  simulationNotRun: ['not-run', '미실행', '尚未執行'],
  simulationSuccess: ['succeeded', '성공', '成功'],
  simulationFailure: ['failed', '실패', '失敗'],
  simulatedUnits: ['Simulated units', '시뮬레이션 사용 단위', '模擬消耗單位'],
  instructions: ['Instructions ({count})', '명령 ({count})', '指令（{count}）'],
  instruction: ['Instruction {number}', '명령 {number}', '指令 {number}'],
  instructionData: ['Instruction data', '명령 데이터', '指令資料'],
  action: ['Action', '작업', '操作'],
  systemTransfer: ['System transfer', '시스템 전송', '系統轉帳'],
  splTransfer: ['SPL token transfer', 'SPL 토큰 전송', 'SPL 代幣轉帳'],
  source: ['Source', '출발지', '來源'],
  destination: ['Destination', '목적지', '目的地'],
  authority: ['Authority', '권한자', '權限持有者'],
  mint: ['Mint', '민트', '鑄幣帳戶'],
  createAssociatedAccount: [
    'Create associated token account if needed',
    '필요한 경우 연결된 토큰 계정 생성',
    '視需要建立關聯代幣帳戶'
  ],
  payer: ['Payer', '지불인', '付款方'],
  tokenAccount: ['Token account', '토큰 계정', '代幣帳戶'],
  approveDelegate: ['Approve token delegate', '토큰 대리인 승인', '授權代幣代理人'],
  delegate: ['Delegate', '대리인', '代理人'],
  changeAuthority: ['Change token authority', '토큰 권한 변경', '變更代幣權限'],
  target: ['Target', '대상', '目標'],
  authorityType: ['Authority type', '권한 유형', '權限類型'],
  mintTokens: ['Mint tokens', '토큰 발행', '鑄造代幣'],
  freezeAccount: ['Freeze account', '계정 동결', '凍結帳戶'],
  accountOwner: ['Account owner', '계정 소유자', '帳戶擁有者'],
  closeAccount: ['Close account', '계정 닫기', '關閉帳戶'],
  typeCode: ['Type {code}', '유형 {code}', '類型 {code}'],
  currentAuthority: ['Current authority', '현재 권한자', '目前權限持有者'],
  newAuthority: ['New authority', '새 권한자', '新權限持有者'],
  removed: ['None (removed)', '없음 (제거됨)', '無（已移除）'],
  closeTokenAccount: ['Close token account', '토큰 계정 닫기', '關閉代幣帳戶'],
  rentDestination: ['Rent destination', '임대료 반환 주소', '租金退還地址'],
  setUnitLimit: ['Set compute unit limit', '연산 단위 한도 설정', '設定運算單位上限'],
  units: ['Units', '단위 수', '單位數'],
  setUnitPrice: ['Set compute unit price', '연산 단위 가격 설정', '設定運算單位價格'],
  price: ['Price', '가격', '價格'],
  requestHeap: ['Request heap frame', '힙 프레임 요청', '請求堆積記憶體空間'],
  bytes: ['Bytes', '바이트 수', '位元組數'],
  setDataLimit: [
    'Set loaded account data limit',
    '불러올 계정 데이터 한도 설정',
    '設定載入的帳戶資料上限'
  ],
  requestUnits: [
    'Request compute units (legacy)',
    '연산 단위 요청 (이전 방식)',
    '請求運算單位（舊版）'
  ],
  additionalFee: ['Additional fee', '추가 수수료', '額外手續費'],
  unknownInstruction: ['Unknown instruction', '알 수 없는 명령', '未知指令'],
  solanaMessage: ['Sign Solana message', 'Solana 메시지 서명', '簽署 Solana 訊息'],
  solanaMessageDetail: [
    'Signing proves control of this account and does not submit a transaction.',
    '서명은 이 계정의 제어 권한을 증명하며 거래를 제출하지 않습니다.',
    '簽署可證明您掌控此帳戶，不會提交交易。'
  ],
  domain: ['Domain', '도메인', '網域'],
  nearTransaction: ['Sign NEAR transaction', 'NEAR 거래 서명', '簽署 NEAR 交易'],
  nearDelegateAction: ['Sign NEAR delegate actions', 'NEAR 위임 작업 서명', '簽署 NEAR 委託操作'],
  delegateActions: ['Delegate actions', '위임 작업', '委託操作'],
  delegateActionNumber: ['Delegate action {number}', '위임 작업 {number}', '委託操作 {number}'],
  maxBlockHeight: ['Max block height', '최대 블록 높이', '最大區塊高度'],
  blockHash: ['Block hash', '블록 해시', '區塊雜湊'],
  actions: ['Actions ({count})', '작업 ({count})', '操作（{count}）'],
  actionNumber: ['Action {number}', '작업 {number}', '操作 {number}'],
  createAccount: ['Create account', '계정 생성', '建立帳戶'],
  deployContract: ['Deploy contract', '컨트랙트 배포', '部署合約'],
  contractCode: ['Contract code', '컨트랙트 코드', '合約程式碼'],
  functionCall: ['Function call', '함수 호출', '函式呼叫'],
  gas: ['Gas', '가스', 'Gas'],
  deposit: ['Deposit', '예치금', '存入金額'],
  arguments: ['Arguments', '인수', '引數'],
  stake: ['Stake', '스테이킹', '質押'],
  validatorKey: ['Validator key', '검증자 키', '驗證者金鑰'],
  addKey: ['Add access key', '액세스 키 추가', '新增存取金鑰'],
  fullAccess: ['Full access', '모든 권한', '完整存取權'],
  allowance: ['Allowance', '사용 한도', '授權額度'],
  methods: ['Methods', '메서드', '方法'],
  allMethods: ['All methods', '모든 메서드', '所有方法'],
  deleteKey: ['Delete access key', '액세스 키 삭제', '刪除存取金鑰'],
  deleteAccount: ['Delete account', '계정 삭제', '刪除帳戶'],
  beneficiary: ['Beneficiary', '수익자', '受益人'],
  unknownTag: ['Unknown action tag {tag}', '알 수 없는 작업 태그 {tag}', '未知的操作標記 {tag}'],
  actionPayload: ['Action payload', '작업 데이터', '操作資料'],
  nearMessage: ['Sign NEP-413 message', 'NEP-413 메시지 서명', '簽署 NEP-413 訊息'],
  nearMessageDetail: [
    'This signature may authorize actions for the stated recipient.',
    '이 서명으로 지정된 수신자에게 작업 권한을 부여할 수 있습니다.',
    '此簽章可能授權指定的接收方執行操作。'
  ],
  callbackUrl: ['Callback URL', '콜백 URL', '回呼網址'],
  sendTrx: ['Send TRX', 'TRX 보내기', '發送 TRX'],
  sendTrc10: ['Send TRC-10 token', 'TRC-10 토큰 보내기', '發送 TRC-10 代幣'],
  trc10Transfer: ['TRC-10 transfer', 'TRC-10 전송', 'TRC-10 轉帳'],
  assetName: ['Asset name', '자산 이름', '資產名稱'],
  voteWitnesses: ['Vote for witnesses', '증인에게 투표', '投票給見證人'],
  voteDetail: [
    'Voting changes how this account allocates TRON Power.',
    '투표하면 이 계정의 TRON Power 배분이 변경됩니다.',
    '投票會變更此帳戶的 TRON Power 分配方式。'
  ],
  vote: ['Vote', '투표', '投票'],
  witnesses: ['Witnesses ({count})', '증인 ({count})', '見證人（{count}）'],
  witness: ['Witness {number}', '증인 {number}', '見證人 {number}'],
  votes: ['Votes {number}', '득표수 {number}', '票數 {number}'],
  trxCallValue: ['TRX call value', '호출 시 전송할 TRX', '呼叫時傳送的 TRX 數量'],
  tokenCallValue: ['Token call value', '호출 시 전송할 토큰 수량', '呼叫時傳送的代幣數量'],
  tokenId: ['Token ID', '토큰 ID', '代幣 ID'],
  sendTrc20: ['Send TRC-20 token', 'TRC-20 토큰 보내기', '發送 TRC-20 代幣'],
  rawAmountDetail: [
    'Token metadata is unavailable, so amounts are shown in raw units.',
    '토큰 메타데이터를 확인할 수 없어 수량을 원시 단위로 표시합니다.',
    '無法取得代幣中繼資料，因此以原始單位顯示數量。'
  ],
  trc20Transfer: ['TRC-20 transfer', 'TRC-20 전송', 'TRC-20 轉帳'],
  approveToken: ['Approve token spending', '토큰 사용 승인', '授權代幣支出'],
  approveTokenDetail: [
    'This changes how much of the token another address may spend.',
    '다른 주소가 사용할 수 있는 토큰 수량이 변경됩니다.',
    '這會變更其他地址可動用的代幣數量。'
  ],
  trc20Approval: ['TRC-20 approval', 'TRC-20 승인', 'TRC-20 授權'],
  rawAllowance: ['Raw allowance', '사용 한도 (원시 단위)', '授權額度（原始單位）'],
  transferApproved: ['Transfer approved tokens', '승인된 토큰 전송', '轉移已授權的代幣'],
  transferApprovedDetail: [
    'This spends an existing TRC-20 allowance.',
    '기존 TRC-20 사용 한도에서 차감됩니다.',
    '這會動用現有的 TRC-20 授權額度。'
  ],
  transferFrom: [
    'TRC-20 transferFrom',
    'TRC-20 대리 전송 (transferFrom)',
    'TRC-20 代轉（transferFrom）'
  ],
  tokenOwner: ['Token owner', '토큰 소유자', '代幣擁有者'],
  unknownSmartCall: [
    'Unknown smart contract call',
    '알 수 없는 스마트 컨트랙트 호출',
    '未知的智慧合約呼叫'
  ],
  unknownSmartCallDetail: [
    'Noir Wallet cannot explain this calldata and will not allow signing.',
    'Noir Wallet이 이 호출 데이터를 해석할 수 없어 서명을 허용하지 않습니다.',
    'Noir Wallet 無法解讀此呼叫資料，因此不允許簽署。'
  ],
  smartContract: ['Smart contract', '스마트 컨트랙트', '智慧合約'],
  freeze: ['Freeze TRX', 'TRX 동결', '凍結 TRX'],
  unfreeze: ['Unfreeze TRX', 'TRX 동결 해제', '解凍 TRX'],
  freezeDetail: [
    'Freezing TRX obtains network resources and may affect availability.',
    'TRX를 동결하면 네트워크 리소스를 얻으며 사용 가능한 TRX 수량이 달라질 수 있습니다.',
    '凍結 TRX 可取得網路資源，並可能影響可用餘額。'
  ],
  unfreezeDetail: [
    'Unfreezing TRX starts the protocol withdrawal process.',
    'TRX 동결을 해제하면 프로토콜의 출금 절차가 시작됩니다.',
    '解凍 TRX 會啟動協議的提領程序。'
  ],
  resourceAction: ['Resource action', '리소스 작업', '資源操作'],
  resource: ['Resource', '리소스', '資源'],
  bandwidth: ['bandwidth', '대역폭', '頻寬'],
  energy: ['energy', '에너지', '能量'],
  withdrawUnfrozen: ['Withdraw unfrozen TRX', '동결 해제된 TRX 출금', '提領已解凍的 TRX'],
  cancelUnfreezes: ['Cancel all unfreezes', '모든 동결 해제 취소', '取消所有解凍申請'],
  withdrawUnfrozenDetail: [
    'Withdraw every currently matured unfreeze balance.',
    '현재 출금 대기 기간이 끝난 동결 해제 잔액을 모두 출금합니다.',
    '提領目前已到期的所有解凍餘額。'
  ],
  cancelUnfreezesDetail: [
    'Cancel every pending unfreeze for this owner.',
    '이 소유자의 대기 중인 동결 해제 요청을 모두 취소합니다.',
    '取消此擁有者所有尚未完成的解凍申請。'
  ],
  delegateResources: ['Delegate resources', '리소스 위임', '委派資源'],
  delegateResourcesDetail: [
    "Give another address access to this account's TRON resources.",
    '다른 주소가 이 계정의 TRON 리소스를 사용하도록 허용합니다.',
    '允許其他地址使用此帳戶的 TRON 資源。'
  ],
  delegation: ['Delegation', '위임', '委派'],
  locked: ['Locked', '잠금 여부', '是否鎖定'],
  lockPeriod: ['Lock period', '잠금 기간', '鎖定期間'],
  undelegateResources: ['Undelegate resources', '리소스 위임 해제', '取消資源委派'],
  undelegateResourcesDetail: [
    'Remove delegated TRON resources from another address.',
    '다른 주소에 위임한 TRON 리소스를 회수합니다.',
    '收回委派給其他地址的 TRON 資源。'
  ],
  undelegation: ['Undelegation', '위임 해제', '取消委派'],
  tronAuthorization: ['TRON authorization', 'TRON 권한', 'TRON 授權'],
  contractOwner: ['Contract owner', '컨트랙트 소유자', '合約擁有者'],
  ownerPermission: ['Owner permission (0)', '소유자 권한 (0)', '擁有者權限（0）'],
  activePermissionId: ['Active permission ({id})', '활성 권한 ({id})', '主動權限（{id}）'],
  existingSigners: ['Existing signers', '기존 서명자', '已簽署者'],
  transactionDetails: ['Transaction details', '거래 세부 정보', '交易詳情'],
  transactionId: ['Transaction ID', '거래 ID', '交易 ID'],
  feeLimit: ['Fee limit', '수수료 한도', '手續費上限'],
  timestamp: ['Timestamp', '타임스탬프', '時間戳記'],
  expiration: ['Expiration', '만료 시각', '到期時間'],
  referenceBlock: ['Reference block', '참조 블록', '參照區塊'],
  referenceBytes: ['Reference bytes', '참조 바이트', '參照位元組'],
  referenceHash: ['Reference hash', '참조 해시', '參照雜湊'],
  rawData: ['Raw data', '원본 데이터', '原始資料'],
  tronMessage: ['Sign TRON message', 'TRON 메시지 서명', '簽署 TRON 訊息'],
  tronMessageDetail: [
    'Signing proves control of the address but does not submit a transaction.',
    '서명은 주소의 제어 권한을 증명하지만 거래를 제출하지는 않습니다.',
    '簽署可證明您掌控該地址，不會提交交易。'
  ],
  tronPrefix: ['TRON prefix', 'TRON 접두사', 'TRON 前綴'],
  signingHash: ['Signing hash', '서명 해시', '簽署雜湊']
} as const satisfies MessageCatalog
