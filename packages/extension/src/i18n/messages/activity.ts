import type { MessageCatalog } from '../translator'

export const activityMessages = {
  feeShortfall: [
    'Not enough funds for the network fee.',
    '네트워크 수수료를 낼 잔액이 부족합니다.',
    '餘額不足以支付網路手續費。'
  ],
  recoveryUnavailable: [
    'Unable to continue recovery. Check the transaction queue again.',
    '복구를 계속할 수 없습니다. 거래 대기열을 다시 확인하세요.',
    '無法繼續復原，請重新檢查交易佇列。'
  ],
  queueChanged: [
    'The transaction queue changed. Check it again.',
    '거래 대기열이 변경되었습니다. 다시 확인하세요.',
    '交易佇列已變更，請重新檢查。'
  ],
  recoveryChanged: [
    'The recovery review changed. Check the transaction queue again.',
    '복구 내용이 변경되었습니다. 거래 대기열을 다시 확인하세요.',
    '復原內容已變更，請重新檢查交易佇列。'
  ],
  recoveryExpired: [
    'The review expired. Check the transaction queue again.',
    '검토 시간이 만료되었습니다. 거래 대기열을 다시 확인하세요.',
    '確認已逾時，請重新檢查交易佇列。'
  ],
  broadcast: ['Transaction broadcast.', '거래를 전파했습니다.', '已廣播交易。'],
  waitingBroadcast: [
    'Transaction is still waiting to be broadcast.',
    '거래 전파를 기다리는 중입니다.',
    '交易仍在等待廣播。'
  ],
  recoveryBroadcast: [
    'Recovery transaction broadcast.',
    '복구 거래를 전파했습니다.',
    '已廣播復原交易。'
  ],
  recoveryWaiting: [
    'Recovery transaction is waiting to be broadcast.',
    '복구 거래 전파를 기다리는 중입니다.',
    '復原交易正在等待廣播。'
  ],
  recoveryNotNeeded: [
    'No nonce recovery needed.',
    '논스 복구가 필요하지 않습니다.',
    '無需復原 nonce。'
  ],
  title: ['Multichain activity', '멀티체인 활동', '多鏈交易紀錄'],
  all: ['All status', '모든 상태', '所有狀態'],
  pending: ['Pending', '대기 중', '等待處理'],
  completed: ['Completed', '완료', '已完成'],
  failed: ['Failed', '실패', '失敗'],
  refunded: ['Refunded', '환불됨', '已退款'],
  replaced: ['Replaced', '대체됨', '已替換'],
  reconfirming: ['Reconfirming', '재확인 중', '重新確認中'],
  filterStatus: [
    'Filter activity by status: {status}',
    '활동 상태 필터: {status}',
    '依狀態篩選交易紀錄：{status}'
  ],
  filterNetwork: ['Filter activity by network', '네트워크별 활동 필터링', '依網路篩選交易紀錄'],
  clearAsset: [
    'Clear activity asset filter',
    '활동 자산 필터 지우기',
    '清除交易紀錄的資產篩選條件'
  ],
  clearFilter: ['Clear filter', '필터 지우기', '清除篩選條件'],
  today: ['Today', '오늘', '今天'],
  yesterday: ['Yesterday', '어제', '昨天'],
  empty: ['No activity yet', '아직 활동이 없습니다', '尚無交易紀錄'],
  noMatch: ['No matching activity', '조건에 맞는 활동이 없습니다', '沒有符合條件的交易紀錄'],
  noAssetActivity: [
    'No activity for this asset',
    '이 자산의 활동이 없습니다',
    '此資產尚無交易紀錄'
  ],
  detected: ['Transaction detected', '거래 감지됨', '已偵測到交易'],
  stale: [
    'Zcash history is out of date',
    'Zcash 거래 내역이 최신 상태가 아닙니다',
    'Zcash 交易紀錄尚未更新'
  ],
  zcashExplorer: ['View Zcash explorer', 'Zcash 블록 탐색기에서 보기', '在 Zcash 區塊鏈瀏覽器查看'],
  explorer: ['More on explorer', '블록 탐색기에서 더 보기', '在區塊鏈瀏覽器查看更多'],
  loadMore: ['Load more', '더 불러오기', '載入更多'],
  partial: ['Partially completed', '일부 완료', '部分完成'],
  finalizing: ['Finalizing', '최종 처리 중', '正在完成交易'],
  confirmations: [
    'Finalizing · {count} confirmations',
    '최종 처리 중 · 확인 {count}회',
    '正在完成交易 · 已確認 {count} 次'
  ],
  waitingIntents: ['Waiting for Intents', 'Intents 대기 중', '正在等待 Intents'],
  waitingRelay: ['Waiting for relay', '중계 대기 중', '正在等待中繼'],
  sourceSubmitted: ['Source submitted', '출발지 거래 제출됨', '來源端交易已提交'],
  transactionActivity: ['Transaction activity', '거래 내역', '交易紀錄'],
  sourcePending: ['Source transaction pending', '출발지 거래 대기 중', '來源端交易等待處理'],
  sourceConfirmed: ['Source confirmed', '출발지 거래 확인 완료', '來源端交易已確認'],
  destinationProcessing: ['Destination processing', '도착지에서 처리 중', '目的端處理中'],
  restartFromShield: [
    'Your funds are in your Shield account. Start a new transfer from Shield.',
    '자금은 Shield 계정에 있습니다. Shield에서 새 이체를 시작하세요.',
    '資金已在您的 Shield 帳戶中。請從 Shield 重新發起轉帳。'
  ],
  stillInShield: [
    'Your funds are still in your Shield account.',
    '자금은 여전히 Shield 계정에 있습니다.',
    '資金仍在您的 Shield 帳戶中。'
  ],
  returnedToShield: [
    'Your funds were returned to your Shield account.',
    '자금이 Shield 계정으로 반환되었습니다.',
    '資金已退回您的 Shield 帳戶。'
  ],
  refundToShield: [
    'Any refund will go to your Shield account.',
    '환불이 진행되면 Shield 계정으로 입금됩니다.',
    '如有退款，款項將退回您的 Shield 帳戶。'
  ],
  partialRefundToShield: [
    'The refunded portion was returned to your Shield account.',
    '환불된 금액은 Shield 계정으로 반환되었습니다.',
    '退款部分已退回您的 Shield 帳戶。'
  ],
  destinationConfirming: ['Destination confirming', '도착지 거래 확인 중', '目的端交易確認中'],
  destinationSent: ['Destination sent', '도착지 거래 전송됨', '目的端交易已發送'],
  processingIntents: ['Intents processing', 'Intents 처리 중', 'Intents 處理中'],
  processingCrossChain: ['Cross-chain processing', '크로스체인 거래 처리 중', '跨鏈交易處理中'],
  depositConfirming: ['Deposit confirming', '입금 확인 중', '存入交易確認中'],
  orderSubmitted: ['Order submitted', '주문 제출됨', '訂單已提交'],
  notStarted: ['Not started', '시작 전', '尚未開始'],
  sent: ['Sent', '보낸 내역', '已發送'],
  received: ['Received', '받은 내역', '已接收'],
  transfer: ['Transfer', '이체', '轉帳'],
  shielded: ['Shielded', 'Shield로 이동', '已轉入 Shield'],
  swapped: ['Swapped', '스왑 내역', '已兌換'],
  supplied: ['Supplied', '예치 내역', '已存入'],
  withdrawn: ['Withdrawn', '출금 내역', '已提領'],
  claimed: ['Claimed', '수령 내역', '已領取'],
  borrowed: ['Borrowed', '대출 내역', '已借入'],
  repaid: ['Repaid', '상환 내역', '已還款'],
  approve: ['Approve', '승인', '授權'],
  cancelTransaction: ['Cancel transaction', '거래 취소', '取消交易'],
  contract: ['Contract interaction', '컨트랙트 상호작용', '合約互動'],
  contractCall: ['Contract call', '컨트랙트 호출', '合約呼叫'],
  toShield: ['To shield', 'Shield로', '轉入 Shield'],
  sendToShield: ['Send to shield', 'Shield로 전송', '發送至 Shield'],
  incognitoDeposit: ['Incognito Deposit', 'Incognito 입금', '存入 Incognito'],
  privately: ['Privately', '비공개 전송', '私密發送'],
  networks: ['From {from} to {to}', '{from} → {to}', '從 {from} 到 {to}'],
  supply: ['Supply', '예치', '存入'],
  claim: ['Claim', '수령', '領取'],
  borrow: ['Borrow', '대출', '借入'],
  repay: ['Repay', '상환', '還款'],
  onchain: ['On-chain interaction', '온체인 상호작용', '鏈上互動'],
  userRejected: ['Cancelled by you', '직접 취소함', '您已取消'],
  invalid: ['Invalid transaction', '유효하지 않은 거래', '無效的交易'],
  expired: ['Approval expired', '승인 만료', '核准已過期'],
  dropped: ['Dropped before confirmation', '확인 전에 네트워크에서 삭제됨', '確認前已被網路捨棄'],
  reverted: [
    'Reverted on network',
    '네트워크에서 거래 실행이 취소됨',
    '交易執行失敗，狀態變更已撤銷'
  ],
  relayFailed: ['Relay failed', '중계 실패', '中繼失敗'],
  integrityFailed: ['Integrity check failed', '무결성 검사 실패', '完整性檢查失敗'],
  unknown: ['Unable to determine the result', '결과를 확인할 수 없습니다', '無法判定交易結果'],
  timeout: ['Confirmation timed out', '확인 시간 초과', '等待確認逾時'],
  miningExpired: ['Expired before it was mined', '블록에 포함되기 전에 만료됨', '納入區塊前已過期'],
  replacedByConfirmed: [
    'Replaced by a confirmed transaction',
    '확인된 거래로 대체됨',
    '已由另一筆確認完成的交易替換'
  ],
  check: ['Check status', '상태 확인', '檢查狀態'],
  continueSwap: ['Continue Swap', '스왑 계속', '繼續兌換'],
  readyAgain: [
    'Your transfer is ready to send again.',
    '이제 다시 전송할 수 있습니다.',
    '現在可以重新發送這筆轉帳。'
  ],
  checkTransfer: [
    'Check whether your transfer went through.',
    '전송이 완료되었는지 확인하세요.',
    '請確認轉帳是否成功。'
  ],
  switchAccount: [
    'Switch to this Account to check the transfer.',
    '이 계정으로 전환하여 전송 상태를 확인하세요.',
    '請切換到此帳戶以查看轉帳狀態。'
  ],
  resumeFailed: [
    'Could not resume the transfer. Check its status before trying again.',
    '이체를 재개하지 못했습니다. 다시 시도하기 전에 상태를 확인하세요.',
    '無法繼續轉帳，請先檢查狀態再重試。'
  ],
  noUpdate: [
    'No update yet. Check again later.',
    '아직 업데이트가 없습니다. 나중에 다시 확인하세요.',
    '尚無更新，請稍後再查看。'
  ],
  unavailable: [
    'Transfer status is unavailable. Check again later.',
    '이체 상태를 확인할 수 없습니다. 나중에 다시 확인하세요.',
    '無法取得轉帳狀態，請稍後再查看。'
  ],
  toAddress: ['To {address}', '받는 주소: {address}', '收款地址：{address}'],
  returned: ['Returned {symbol}', '{symbol} 반환됨', '已退回 {symbol}'],
  details: ['View {title} details', '{title} 세부 정보 보기', '查看「{title}」詳情'],
  networkDetails: [
    'View {title} details on {network}',
    '{network}에서 {title} 세부 정보 보기',
    '查看 {network} 上的「{title}」詳情'
  ],
  privacy: ['Privacy', '개인정보 보호', '隱私'],
  method: ['Method', '방식', '方式'],
  memo: ['Memo', '메모', '備註'],
  route: ['Route', '경로', '路徑'],
  direction: ['Direction', '방향', '方向'],
  external: ['External', '외부', '外部'],
  recipientReceives: ['Recipient receives', '받는 수량', '收款人收到的數量'],
  expected: ['Expected receive', '예상 수령 수량', '預計收到'],
  refund: ['Refund', '환불', '退款'],
  replacementHash: ['Replacement Hash', '대체 거래 해시', '替代交易雜湊'],
  referenceCopied: ['Reference copied', '참조 정보 복사 완료', '已複製參考資訊'],
  depositAddress: ['Deposit address', '입금 주소', '存入地址'],
  replacement: ['Replacement', '대체 거래', '替代交易'],
  speedUp: ['Speed Up', '속도 높이기', '加速'],
  needsAttention: ['Needs attention', '확인 필요', '需要注意'],
  loadFailed: [
    'Unable to load this transaction',
    '이 거래를 불러올 수 없습니다',
    '無法載入此筆交易'
  ],
  reopenSpeedUp: [
    'Account changed. Reopen Speed Up.',
    '계정이 변경되었습니다. 속도 높이기를 다시 여세요.',
    '帳戶已變更，請重新開啟加速功能。'
  ],
  cannotVerify: [
    'Unable to verify this transaction',
    '이 거래를 검증할 수 없습니다',
    '無法驗證這筆交易'
  ],
  cannotSpeedUp: [
    'This transaction is no longer eligible for Speed Up',
    '더 이상 이 거래의 속도를 높일 수 없습니다',
    '此筆交易已無法加速'
  ]
} as const satisfies MessageCatalog
