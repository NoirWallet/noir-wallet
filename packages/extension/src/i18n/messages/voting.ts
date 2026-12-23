import type { MessageCatalog } from '../translator'

export const votingMessages = {
  refreshRounds: ['Refresh voting rounds', '투표 목록 새로고침', '重新整理投票輪次'],
  loadingRounds: ['Loading voting rounds', '투표 목록 불러오는 중', '正在載入投票輪次'],
  noRounds: [
    'No voting rounds are available.',
    '현재 이용 가능한 투표가 없습니다.',
    '目前沒有可用的投票輪次。'
  ],
  active: ['Active', '진행 중', '進行中'],
  voting: ['Voting', '투표 중', '投票中'],
  unverified: ['Unknown', '미확인', '未確認'],
  voted: ['Voted', '투표함', '已投票'],
  completed: ['Completed', '완료', '已完成'],
  closed: ['Closed', '종료', '已結束'],
  tallying: ['Tallying', '집계 중', '計票中'],
  viewResults: ['View results', '결과 보기', '查看結果'],
  poll: ['Coinholder poll', '코인 보유자 투표', '持幣者投票'],
  roundUnavailable: [
    'Voting round is unavailable.',
    '이 투표에 접근할 수 없습니다.',
    '目前無法存取此輪投票。'
  ],
  refreshRound: ['Refresh round', '투표 새로고침', '重新整理此輪投票'],
  loadingPoll: ['Loading poll', '투표 불러오는 중', '正在載入投票'],
  ends: ['Ends {date}', '{date} 종료 예정', '截止時間：{date}'],
  ended: ['Closed {date}', '{date} 종료', '已於 {date} 結束'],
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
  votesConfirmed: [
    '{count}/{total} votes confirmed',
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
  reviewAnswers: ['Review answers', '응답 검토', '檢查回答'],
  skipTitle: ['Skip unanswered proposals?', '미응답 제안을 건너뛸까요?', '略過未回答的提案？'],
  skipDescription: [
    "You haven't answered {count} of {total} proposals. Skipped proposals won't be submitted.",
    '제안 {total}개 중 {count}개에 응답하지 않았습니다. 건너뛴 제안은 제출되지 않습니다.',
    '共 {total} 項提案，尚有 {count} 項未回答。略過的提案不會送出。'
  ],
  continueReview: ['Continue to review', '검토하기', '繼續檢查'],
  keepVoting: ['Keep voting', '계속 투표하기', '繼續投票'],
  reviewVote: ['Review vote', '투표 검토', '檢查選票'],
  selected: ['Selected', '선택함', '已選擇'],
  skipped: ['Skipped', '건너뜀', '已略過'],
  skippedProposals: [
    'Skipped proposals ({count})',
    '건너뛴 제안 ({count})',
    '略過的提案（{count}）'
  ],
  showDetails: ['Show details', '상세 보기', '顯示詳細資訊'],
  submittingVotes: ['Submitting votes', '투표 제출 중', '正在提交選票'],
  preparing: ['Preparing voting power', '투표권 준비 중', '正在準備投票權重'],
  casting: ['Casting votes', '투표 중', '正在投票'],
  finalizing: ['Finalizing submission', '제출 마무리 중', '正在完成提交'],
  checkAgain: ['Check again', '다시 확인', '再次檢查'],
  checkStatus: ['Check status', '상태 확인', '檢查狀態'],
  refresh: ['Refresh', '새로고침', '重新整理'],
  backToVote: ['Back to vote', '투표로 돌아가기', '返回投票'],
  viewVotes: ['View your votes', '내 투표 보기', '查看我的選票'],
  yourVotes: ['Your votes', '내 투표', '我的選票'],
  paused: [
    'Voting paused. Continue to check your vote.',
    '진행 상황이 업데이트되지 않았습니다. 투표를 재개해 상태를 확인하세요.',
    '暫無新進度。請繼續投票以查看狀態。'
  ],
  submit: ['Submit vote', '투표 제출', '提交選票'],

  voteSubmitted: ['Vote submitted', '투표 제출됨', '選票已提交'],
  voteConfirmed: ['Vote confirmed', '투표 확인 완료', '選票已確認'],
  noVotesSubmitted: ['No votes submitted', '제출된 투표 없음', '未提交任何選票'],

  checkingVote: ['Checking vote…', '투표 확인 중…', '正在檢查選票…'],
  preparingPower: ['Preparing voting power…', '투표권 준비 중…', '正在準備投票權重…'],
  registering: ['Registering voting power…', '투표권 등록 중…', '正在登記投票權重…'],
  deliveringShares: [
    'Delivering shares…',
    '암호화된 투표 조각 전송 중…',
    '正在傳送加密的選票分片…'
  ],
  confirmingShares: ['Confirming vote shares…', '투표 조각 확인 중…', '正在確認選票分片…'],
  waitingFinal: ['Waiting for final confirmation…', '최종 확인 대기 중…', '正在等待最終確認…'],
  waitingConfirmation: ['Waiting for confirmation…', '확인 대기 중…', '正在等待確認…'],
  submitting: ['Submitting vote…', '투표 제출 중…', '正在提交選票…'],
  syncingTree: ['Syncing vote tree…', '투표 트리 동기화 중…', '正在同步投票樹…'],
  generatingPowerProof: [
    'Generating voting power proof…',
    '투표권 증명 생성 중…',
    '正在產生投票權重證明…'
  ],
  generatingProofs: ['Generating proofs…', '투표 증명 생성 중…', '正在產生投票證明…'],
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
  walletNotSynced: ['Wallet sync required', '지갑 동기화 필요', '需要同步錢包'],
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
  submissionUnknown: ['Submission not confirmed', '제출 미확인', '尚未確認提交結果'],
  submissionRejected: ['Submission rejected', '제출 거부됨', '提交遭拒'],
  powerAlreadyUsed: ['Used', '사용됨', '已使用'],
  usedPower: ['Voting power already used', '이미 사용한 투표권입니다.', '投票權重已使用'],
  unknownStatus: ['Vote status unknown', '투표 상태 미확인', '投票狀態不明'],
  snapshotUnavailable: ['Snapshot unavailable', '스냅샷을 불러올 수 없습니다.', '無法取得快照'],
  pirQueryFailed: [
    "Couldn't query the voting snapshot.",
    '투표 스냅샷을 조회할 수 없습니다.',
    '無法查詢投票快照。'
  ],
  snapshotMismatch: [
    "Couldn't verify the voting snapshot.",
    '투표 스냅샷을 검증하지 못했습니다.',
    '無法驗證投票快照。'
  ],
  proofFailed: [
    "Couldn't generate voting proofs.",
    '투표 증명을 생성하지 못했습니다.',
    '無法產生投票證明。'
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
