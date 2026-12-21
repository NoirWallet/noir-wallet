import type { MessageCatalog } from '../translator'

export const votingMessages = {
  refreshRounds: ['Refresh voting rounds', '투표 목록 새로고침', '重新整理投票輪次'],
  loadingRounds: ['Loading voting rounds', '투표 목록 불러오는 중', '正在載入投票輪次'],
  noRounds: [
    'No voting rounds are available.',
    '현재 이용 가능한 투표가 없습니다.',
    '目前沒有可用的投票輪次。'
  ],
  active: ['active', '진행 중', '進行中'],
  voted: ['voted', '투표함', '已投票'],
  completed: ['completed', '완료', '已完成'],
  closed: ['closed', '종료', '已結束'],
  poll: ['Coinholder poll', '코인 보유자 투표', '持幣者投票'],
  roundUnavailable: [
    'Voting round is unavailable.',
    '이 투표에 접근할 수 없습니다.',
    '目前無法存取此輪投票。'
  ],
  refreshRound: ['Refresh round', '투표 새로고침', '重新整理此輪投票'],
  loadingPoll: ['Loading poll', '투표 불러오는 중', '正在載入投票'],
  ends: ['Ends {date}', '{date} 종료 예정', '截止時間：{date}'],
  ended: ['Ended {date}', '{date} 종료', '已於 {date} 結束'],
  snapshotBlock: ['Snapshot block {height}', '스냅샷 블록 {height}', '快照區塊 {height}'],
  pollDetails: ['Poll details', '투표 상세 정보', '投票詳情'],
  votingPower: ['Voting power', '투표권', '投票權重'],
  snapshotBalance: ['Balance at snapshot', '스냅샷 시점 잔액', '快照時的餘額'],
  lowSnapshotBalance: [
    'Balance at snapshot is below {minimum} ZEC.',
    '스냅샷 시점 잔액이 {minimum} ZEC 미만입니다.',
    '快照時的餘額低於 {minimum} ZEC。'
  ],
  lowVotingPower: [
    'Voting power is below {minimum} ZEC.',
    '투표권이 {minimum} ZEC 미만입니다.',
    '投票權重低於 {minimum} ZEC。'
  ],
  checkingPower: ['Checking voting power…', '투표권 확인 중…', '正在檢查投票權重…'],
  powerRegistered: [
    'Voting power registered: {count}/{total}',
    '투표권 등록: {count}/{total}',
    '已登記投票權重：{count}/{total}'
  ],
  votesConfirmed: [
    'Votes confirmed: {count}/{total}',
    '투표 확인: {count}/{total}',
    '已確認票數：{count}/{total}'
  ],
  sharesConfirmed: [
    'Vote shares confirmed: {count}/{total}',
    '투표 조각 확인: {count}/{total}',
    '已確認的選票分片：{count}/{total}'
  ],
  proposals: ['{count} proposals', '제안 {count}개', '{count} 項提案'],
  answered: ['{count}/{total} answered', '{count}/{total} 응답 완료', '已回答 {count}/{total}'],
  skipProposal: ['Skip this proposal', '이 제안 건너뛰기', '略過此提案'],
  chooseAtLeastOne: [
    'Choose an option for at least one proposal.',
    '최소 한 개의 제안에서 선택지를 골라 주세요.',
    '請至少為一項提案選擇一個選項。'
  ],
  resume: ['Resume vote', '투표 재개', '繼續投票'],
  submit: ['Submit vote', '투표 제출', '提交選票'],

  checkingPoll: ['Checking poll', '투표 확인 중', '正在檢查投票'],
  readyToVote: ['Ready to vote', '투표 가능', '可以投票'],
  powerPrepared: ['Voting power prepared', '투표권 준비 완료', '投票權重已就緒'],
  registeringPower: ['Registering voting power', '투표권 등록 중', '正在登記投票權重'],
  voteSaved: ['Vote saved', '투표 저장됨', '選票已儲存'],
  readyToSubmit: ['Ready to submit vote', '투표 제출 준비 완료', '可以提交選票'],
  confirmingVote: ['Confirming vote', '투표 확인 중', '正在確認選票'],
  voteSubmitted: ['Vote submitted', '투표 제출됨', '選票已提交'],
  voteConfirmed: ['Vote confirmed', '투표 확인 완료', '選票已確認'],
  noVotesSubmitted: ['No votes submitted', '제출된 투표 없음', '未提交任何選票'],
  notEligible: ['Not eligible', '투표 자격 없음', '不符合投票資格'],
  pollUnavailable: ['Poll unavailable', '투표 이용 불가', '投票無法使用'],
  pollEnded: ['Poll ended', '투표 종료', '投票已結束'],

  checkingVote: ['Checking vote…', '투표 확인 중…', '正在檢查選票…'],
  preparingPower: ['Preparing voting power…', '투표권 준비 중…', '正在準備投票權重…'],
  registering: ['Registering voting power…', '투표권 등록 중…', '正在登記投票權重…'],
  deliveringShares: [
    'Delivering encrypted vote shares…',
    '암호화된 투표 조각 전송 중…',
    '正在傳送加密的選票分片…'
  ],
  waitingFinal: ['Waiting for final confirmation…', '최종 확인 대기 중…', '正在等待最終確認…'],
  waitingConfirmation: ['Waiting for confirmation…', '확인 대기 중…', '正在等待確認…'],
  submitting: ['Submitting vote…', '투표 제출 중…', '正在提交選票…'],
  syncingTree: ['Syncing vote tree…', '투표 트리 동기화 중…', '正在同步投票樹…'],
  generatingPowerProof: [
    'Generating voting power proof…',
    '투표권 증명 생성 중…',
    '正在產生投票權重證明…'
  ],
  generatingProofs: ['Generating vote proofs…', '투표 증명 생성 중…', '正在產生投票證明…'],
  generatingProof: [
    'Generating vote proof {proof}/{total}…',
    '투표 증명 생성 중 {proof}/{total}…',
    '正在產生投票證明 {proof}/{total}…'
  ],
  broadcasting: [
    'Submitting to the voting network…',
    '투표 네트워크에 제출 중…',
    '正在提交至投票網路…'
  ],

  syncBusy: [
    'Zcash is syncing. Try again when sync finishes.',
    'Zcash 동기화 중입니다. 동기화가 완료되면 다시 시도하세요.',
    'Zcash 正在同步。請在同步完成後重試。'
  ],
  walletNotSynced: [
    'Zcash sync must finish before this vote can continue.',
    'Zcash 동기화가 완료되어야 투표를 계속할 수 있습니다.',
    'Zcash 同步完成後才能繼續投票。'
  ],
  accountNotEligible: [
    'This account is not eligible for the round.',
    '이 계정은 이번 투표에 참여할 자격이 없습니다.',
    '此帳戶不符合本輪投票資格。'
  ],
  roundExpired: ['This voting round has ended.', '이번 투표가 종료되었습니다.', '本輪投票已結束。'],
  networkMismatch: [
    'This round belongs to a different Zcash network.',
    '이 투표는 다른 Zcash 네트워크에서 진행됩니다.',
    '本輪投票屬於其他 Zcash 網路。'
  ],
  configFetchFailed: [
    'Voting information is unavailable. Try again later.',
    '투표 정보를 불러올 수 없습니다. 나중에 다시 시도하세요.',
    '無法取得投票資訊，請稍後再試。'
  ],
  configUntrusted: [
    'Voting information failed its authenticity check.',
    '투표 정보의 진위 확인에 실패했습니다.',
    '投票資訊未通過真實性驗證。'
  ],
  roundUnauthenticated: [
    'This voting round failed its authenticity check.',
    '이번 투표의 진위 확인에 실패했습니다.',
    '本輪投票未通過真實性驗證。'
  ],
  inProgress: [
    'A voting operation is already in progress.',
    '이미 투표 작업이 진행 중입니다.',
    '已有投票操作正在進行。'
  ],
  submissionUnknown: [
    'Submission status is unknown. Resume the round to check it.',
    '제출 상태를 알 수 없습니다. 투표를 재개하여 확인하세요.',
    '提交狀態不明。請繼續投票以確認狀態。'
  ],
  submissionRejected: [
    'The voting server rejected the submission.',
    '투표 서버가 제출을 거부했습니다.',
    '投票伺服器拒絕了此次提交。'
  ],
  snapshotMismatch: [
    'The voting snapshot could not be verified. Try again later.',
    '투표 스냅샷을 검증하지 못했습니다. 나중에 다시 시도하세요.',
    '無法驗證投票快照，請稍後再試。'
  ],
  proofFailed: [
    'The voting proof could not be prepared. Try again.',
    '투표 증명을 준비하지 못했습니다. 다시 시도하세요.',
    '無法準備投票證明，請重試。'
  ],
  persistenceFailed: [
    'Voting recovery state could not be saved. Reload the wallet.',
    '투표 복구 상태를 저장하지 못했습니다. 지갑을 다시 불러오세요.',
    '無法儲存投票復原狀態，請重新載入錢包。'
  ],
  recoveryConflict: [
    'The saved voting state could not be verified.',
    '저장된 투표 상태를 검증하지 못했습니다.',
    '無法驗證已儲存的投票狀態。'
  ],
  failed: [
    'Voting could not continue. Please try again.',
    '투표를 계속할 수 없습니다. 다시 시도하세요.',
    '無法繼續投票，請重試。'
  ]
} as const satisfies MessageCatalog
