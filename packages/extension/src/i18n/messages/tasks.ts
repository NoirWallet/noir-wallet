import type { MessageCatalog } from '../translator'

export const tasksMessages = {
  invalidFundingResponse: [
    'Could not verify the task funding details.',
    '작업 자금 내역을 확인하지 못했습니다.',
    '無法驗證任務資金詳情。'
  ],
  fundingFailed: [
    'Task funding request failed',
    '작업 자금 전송 요청에 실패했습니다',
    '任務注資請求失敗'
  ],
  addressRange: [
    'Use 1 to {max} task addresses',
    '작업 주소를 1~{max}개 사용하세요',
    '請使用 1 至 {max} 個任務地址'
  ],
  enterAmount: ['Enter an amount', '수량을 입력하세요', '請輸入數量'],
  enterGas: [
    'Enter SOL for fees per address',
    '주소별 수수료로 쓸 SOL 수량을 입력하세요',
    '請輸入各地址用於支付手續費的 SOL 數量'
  ],
  spreadRange: [
    'Spread deliveries over 1 to 50 minutes',
    '분할 전송 시간을 1~50분으로 설정하세요',
    '請將分批轉帳時間設為 1 至 50 分鐘'
  ],
  slippageRange: [
    'Use a slippage of 0% to 5%',
    '슬리피지를 0%~5%로 설정하세요',
    '請將滑價設為 0% 至 5%'
  ],
  spreadEstimate: [
    'About {minutes} min for {addresses}',
    '{addresses}에 약 {minutes}분 소요',
    '{addresses} 約需 {minutes} 分鐘'
  ],
  seconds: ['{seconds} s', '{seconds}초', '{seconds} 秒'],
  minutesSeconds: [
    '{minutes} min {seconds} s',
    '{minutes}분 {seconds}초',
    '{minutes} 分 {seconds} 秒'
  ],
  awaitingApproval: ['Awaiting approval', '승인 대기 중', '等待核准'],
  scheduled: ['Scheduled', '예약됨', '已排程'],
  retrying: ['Retrying', '재시도 중', '正在重試'],
  sending: ['Sending', '전송 중', '正在傳送'],
  inTransit: ['In transit', '전송 중', '轉帳途中'],
  arrived: ['Arrived', '입금 완료', '已到帳'],
  stayed: ['Stayed in Shield', 'Shield에 유지됨', '留在 Shield'],
  cancelled: ['Cancelled · stayed in Shield', '취소됨 · Shield에 유지됨', '已取消 · 留在 Shield'],
  locked: ['Token account locked', '토큰 계정 잠김', '代幣帳戶已鎖定'],
  unswappable: [
    'Token cannot be swapped back',
    '토큰을 원래 자산으로 교환할 수 없음',
    '代幣無法換回原幣種'
  ],
  belowMinimum: [
    'Balance below the deposit minimum',
    '잔액이 최소 입금액 미만',
    '餘額低於最低存入金額'
  ],
  refunded: ['Deposit refunded repeatedly', '입금액이 여러 번 환불됨', '存款已多次退還'],
  swapping: ['Swapping', '스왑 중', '兌換中'],
  trading: ['Trading', '거래 중', '交易中'],
  swappingBack: ['Swapping back', '원래 자산으로 교환 중', '正在換回原幣種'],
  closingAccounts: ['Closing token accounts', '토큰 계정 닫는 중', '正在關閉代幣帳戶'],
  approvingToken: ['Approving token', '토큰 사용 승인 중', '正在授權代幣'],
  swappingBnb: ['Swapping BNB into ZEC', 'BNB를 ZEC로 교환 중', '正在將 BNB 兌換成 ZEC'],
  swapped: ['Swapped', '스왑 완료', '已兌換'],
  swapQueued: ['Swap queued', '스왑 대기 중', '兌換已排入佇列'],
  preparing: ['Preparing', '준비 중', '準備中'],
  retiring: [
    'Back in Shield · retiring',
    'Shield로 반환 완료 · 주소 사용 종료 중',
    '已回到 Shield · 正在停用地址'
  ],
  retired: ['Retired', '사용 종료', '已停用'],
  waitingApproval: ['Waiting for approval', '승인 대기 중', '等待核准'],
  endingPending: [
    'Ending · returns once nothing is in flight',
    '종료 중 · 진행 중인 전송과 거래가 끝나면 반환',
    '結束中 · 待所有轉帳及交易完成後退回'
  ],
  pausedLate: ['Paused · a step ran late', '단계 지연으로 일시 중지됨', '已暫停 · 步驟延遲'],
  arriving: ['Funding arriving', '자금 입금 중', '資金到帳中'],
  funded: ['Funded', '입금 완료', '已注資'],
  partlyFunded: ['Partly funded', '일부 입금 완료', '已部分注資'],
  prepareFailed: ['Unable to prepare the review', '검토를 준비할 수 없습니다', '無法準備審核內容'],
  addressField: ['Number of task addresses (1–10)', '작업 주소 수(1~10개)', '任務地址數量（1–10）'],
  totalFromShield: [
    'Total from Shield ({symbol})',
    'Shield에서 보낼 총액({symbol})',
    '從 Shield 轉出的總額（{symbol}）'
  ],
  gasPerAddress: ['SOL for fees per address', '주소별 수수료용 SOL', '各地址用於支付手續費的 SOL'],
  delivery: ['Delivery', '전송 방식', '轉帳方式'],
  simultaneous: ['All at once', '한 번에 전송', '一次轉出'],
  spread: ['Spread out', '분할 전송', '分批轉出'],
  spreadMinutes: [
    'Spread over (minutes, keep the wallet unlocked)',
    '분할 전송 시간(분, 지갑 잠금 해제 유지)',
    '分批轉帳時間（分鐘，請保持錢包解鎖）'
  ],
  maxSlippage: ['Max slippage (%)', '최대 슬리피지(%)', '最大滑價（%）'],
  testing: ['Testing options', '테스트 옵션', '測試選項'],
  drill: ['Fallback drill', '대체 절차 연습', '備援演練'],
  drillDescription: [
    'Fallback drill: hold one delivery unsigned for 2 min, then send it again',
    '대체 절차 연습: 전송 한 건을 서명하지 않고 2분간 보류한 뒤 다시 전송합니다',
    '備援演練：將一筆轉帳保留在未簽署狀態 2 分鐘，再重新傳送'
  ],
  reviewFunding: ['Review funding', '입금 내역 검토', '檢查注資內容'],
  retryFailed: ['Retry failed', '재시도 실패', '重試失敗'],
  approvalFailed: ['Approval failed', '승인 실패', '核准失敗'],
  expired: ['Review expired', '검토 기한 만료', '審核已過期'],
  approveIn: ['Approve · {minutes} min', '승인 · {minutes}분', '核准 · {minutes} 分鐘'],
  discardFailed: ['Unable to discard', '폐기할 수 없습니다', '無法捨棄'],
  discard: ['Discard', '폐기', '捨棄'],
  swapFailed: ['Swap failed', '스왑 실패', '兌換失敗'],
  swapHalf: ['Swap half on each', '주소별 절반 스왑', '各地址兌換一半'],
  closeFailed: ['Unable to close', '종료할 수 없습니다', '無法結束'],
  measurements: ['Measurements', '측정 결과', '測量結果'],
  arrivalTime: ['Arrival time', '입금 소요 시간', '到帳時間'],
  friction: ['One-way friction', '편도 비용률', '單向損耗率'],
  smallestSplit: [
    'Smallest split within 0.60%',
    '비용률 0.60% 이내 최소 분할액',
    '損耗率在 0.60% 內的最小分筆金額'
  ],
  notReachable: ['Not reachable', '달성 불가', '無法達到'],
  copied: ['Report copied', '보고서를 복사했습니다', '已複製報告'],
  copyFailed: ['Unable to copy the report', '보고서를 복사할 수 없습니다', '無法複製報告'],
  copyReport: ['Copy report', '보고서 복사', '複製報告'],
  loadFundingFailed: [
    'Unable to load task funding',
    '작업 자금 정보를 불러올 수 없습니다',
    '無法載入任務資金'
  ],
  loadingFunding: ['Loading task funding', '작업 자금 정보 불러오는 중', '正在載入任務資金'],
  newRound: ['New funding round', '새 자금 전송', '新一輪注資'],
  terms: ['What you approve', '승인 내용', '核准內容'],
  covers: ['Covers', '승인 범위', '核准範圍'],
  includesTrading: [
    'This funding, then trading below',
    '이번 자금 전송 및 이후 아래 거래',
    '本次注資及後續的下列交易'
  ],
  fundingOnly: ['This funding only', '이번 자금 전송만', '僅限本次注資'],
  release: ['Release', '전송 시점', '撥款時間'],
  onceApproved: ['Once you approve', '승인 즉시', '核准後立即撥款'],
  spreadOver: [
    'Spread over about {duration}',
    '약 {duration}에 걸쳐 분할 전송',
    '約在 {duration} 內分批撥款'
  ],
  rightAway: ['Right away', '즉시', '立即'],
  ifLate: ['If {duration} late', '{duration} 지연 시', '若延遲 {duration}'],
  askAgain: ['Pauses and asks again', '일시 중지 후 승인 재요청', '暫停並再次請求核准'],
  approveBy: ['Approve by', '승인 기한', '核准期限'],
  thenTrades: ['Then trades without asking', '이후 별도 승인 없이 거래', '後續交易無需逐筆確認'],
  tradingTerms: [
    'Once the funding arrives, this site may trade {tokens} from these task addresses without asking each time: buys and sales the wallet builds itself on four.meme, Flap and PancakeSwap, paying with {pay}.',
    '자금이 도착하면 이 사이트는 매번 승인을 요청하지 않고 이 작업 주소에서 {tokens}을 거래할 수 있습니다. 지갑이 four.meme, Flap 및 PancakeSwap에서 직접 구성하는 매수와 매도 거래이며, {pay}로 결제합니다.',
    '資金到帳後，此網站可使用這些任務地址交易 {tokens}，無需逐筆確認。僅限錢包在 four.meme、Flap 和 PancakeSwap 上自行建立的買賣交易，並以 {pay} 支付。'
  ],
  permissionExpiry: [
    'When the permission ends, nothing moves, and you can allow trading again.',
    '권한이 만료되어도 자금은 이동하지 않으며 거래를 다시 허용할 수 있습니다.',
    '授權到期時資金不會移動，您可以再次授權交易。'
  ],
  leavesZcash: ['Leaves your Zcash account', 'Zcash 계정에서 출금', '從您的 Zcash 帳戶轉出'],
  zcashFee: ['Zcash network fee', 'Zcash 네트워크 수수료', 'Zcash 網路手續費'],
  estimatedOutput: ['Arrives as about', '예상 수령액', '預計收到'],
  minimumOutput: ['At least', '최소 수령액', '至少收到'],
  zcashSwap: [
    'Sent from your shielded ZEC. NEAR Intents swaps it into {symbol} and pays it straight to the task address, after a few Zcash blocks confirm it, usually several minutes. If the swap cannot be filled, the ZEC comes back to your Zcash account.',
    '보호된 ZEC 잔액에서 전송합니다. Zcash 블록이 몇 개 확정되면 NEAR Intents가 ZEC를 {symbol}로 교환해 작업 주소로 직접 보냅니다. 보통 몇 분이 걸립니다. 스왑이 체결되지 않으면 ZEC는 원래 Zcash 계정으로 반환됩니다.',
    '資金從您的隱私 ZEC 餘額轉出。經數個 Zcash 區塊確認後，NEAR Intents 會將 ZEC 兌換成 {symbol} 並直接轉入任務地址，通常需要幾分鐘。若兌換無法成交，ZEC 會退回您的 Zcash 帳戶。'
  ],
  zcashTrading: [
    'This task trades in ZEC: once the {symbol} arrives, the task address swaps it into bnbZEC on PancakeSwap, keeping a little {symbol} for gas.',
    '이 작업은 ZEC로 거래합니다. {symbol} 입금 후 작업 주소에서 가스비로 소량의 {symbol}만 남겨 두고 나머지를 PancakeSwap에서 bnbZEC로 교환합니다.',
    '此任務使用 ZEC 交易。{symbol} 到帳後，任務地址會保留少量 {symbol} 支付 Gas 費，並在 PancakeSwap 上將其餘部分兌換成 bnbZEC。'
  ],
  topUpTrading: [
    'The task address keeps trading while this is on its way.',
    '전송 중에도 작업 주소는 계속 거래합니다.',
    '資金轉入期間，任務地址會繼續交易。'
  ],
  returnsAsZec: [
    'When the task returns, its {symbol} goes into your Shield balance as ZEC.',
    '작업 자금을 반환할 때 {symbol}는 ZEC로 바뀌어 Shield 잔액에 입금됩니다.',
    '退回任務資金時，{symbol} 會轉為 ZEC，存入您的 Shield 餘額。'
  ],
  returnTask: ['Return task to Shield', '작업 자금을 Shield로 반환', '將任務資金退回 Shield'],
  withdrawTask: ['Withdraw task to Shield', '작업 자금을 Shield로 인출', '將任務資金提領至 Shield'],
  resumeTask: [
    'Continue funding a paused task',
    '일시 중지된 작업에 자금 전송 재개',
    '繼續為已暫停的任務注資'
  ],
  fundTaskAndTrade: [
    'Fund task and allow trading',
    '작업 자금 전송 및 거래 허용',
    '為任務注資並允許交易'
  ],
  topUpTask: ['Top up task from Zcash', 'Zcash에서 작업 자금 추가', '從 Zcash 為任務追加資金'],
  fundTaskZcash: ['Fund task from Zcash', 'Zcash에서 작업 자금 전송', '從 Zcash 為任務注資'],
  fundTaskShield: ['Fund task from Shield', 'Shield에서 작업 자금 전송', '從 Shield 為任務注資'],
  withdraw: ['Withdraw to Shield', 'Shield로 인출', '提領至 Shield'],
  resumeFunding: ['Continue funding', '자금 전송 재개', '繼續注資'],
  fundAndTrade: ['Fund and allow trading', '자금 전송 및 거래 허용', '注資並允許交易'],
  topUpZcash: ['Top up from Zcash', 'Zcash에서 추가 입금', '從 Zcash 追加資金'],
  fundZcash: ['Fund from Zcash', 'Zcash에서 입금', '從 Zcash 注資'],
  fundShield: ['Fund from Shield', 'Shield에서 입금', '從 Shield 注資'],
  reviewFundingRequest: [
    'Review this task funding request.',
    '이 작업의 자금 전송 요청을 확인하세요.',
    '請檢查此任務注資請求。'
  ],
  whatHappens: ['What happens', '진행 내용', '執行內容'],
  withdrawBalance: [
    'The {pay} on these addresses goes back into your Shield balance.',
    '이 주소의 {pay} 잔액이 Shield로 돌아갑니다.',
    '這些地址中的 {pay} 會回到您的 Shield 餘額。'
  ],
  withdrawZec: [
    'The {pay} on these addresses goes back into your Shield balance as ZEC, swapped through NEAR Intents.',
    '이 주소의 {pay} 잔액은 NEAR Intents를 통해 ZEC로 교환되어 Shield로 돌아갑니다.',
    '這些地址中的 {pay} 會透過 NEAR Intents 兌換成 ZEC，回到您的 Shield 餘額。'
  ],
  tokensStay: [
    'The tokens they bought stay on them, with a little BNB for the gas to sell them later.',
    '매수한 토큰은 나중에 매도할 때 가스비로 쓸 소량의 BNB와 함께 해당 주소에 남습니다.',
    '買入的代幣會留在原地址，並保留少量 BNB，供日後賣出時支付 Gas 費。'
  ],
  notRetired: [
    'The addresses are not retired: they trade again once the withdrawal lands, and can be topped up. Keep Noir Wallet unlocked until it finishes.',
    '주소 사용은 종료되지 않습니다. 인출 금액이 도착하면 거래를 재개하며 자금을 추가할 수도 있습니다. 완료될 때까지 Noir Wallet을 잠그지 마세요.',
    '這些地址不會停用。提領款項到帳後就會恢復交易，也可以追加資金。請保持 Noir Wallet 解鎖直到完成。'
  ],
  leavesShield: ['Leaves Shield', 'Shield에서 출금', '從 Shield 轉出'],
  directFromShield: [
    'Each task address receives its own amount straight from Shield. Your main address never sends to them.',
    '각 작업 주소는 배정된 금액을 Shield에서 직접 받습니다. 기본 주소에서는 작업 주소로 송금하지 않습니다.',
    '每個任務地址都會直接從 Shield 收到各自的金額。您的主要地址不會向這些地址轉帳。'
  ],
  shieldSwap: [
    'Shield swaps this ZEC into BNB through NEAR Intents on the way, so each task address receives BNB. When the task returns, its BNB goes back into Shield as ZEC.',
    'Shield가 전송 과정에서 NEAR Intents를 통해 이 ZEC를 BNB로 교환하므로 각 작업 주소는 BNB를 받습니다. 작업 자금을 반환할 때 BNB는 ZEC로 바뀌어 Shield로 돌아갑니다.',
    'Shield 會在轉帳途中透過 NEAR Intents 將這筆 ZEC 兌換成 BNB，因此各任務地址收到的是 BNB。退回任務資金時，BNB 會轉為 ZEC 回到 Shield。'
  ],
  shieldTrading: [
    'This task trades in ZEC: once its BNB arrives, each task address swaps it into bnbZEC on PancakeSwap, keeping a little BNB for gas, and swaps it back to BNB before it returns to Shield.',
    '이 작업은 ZEC로 거래합니다. 각 작업 주소는 BNB를 받으면 가스비로 소량의 BNB를 남겨 두고 나머지를 PancakeSwap에서 bnbZEC로 교환합니다. Shield로 반환하기 전에 다시 BNB로 교환합니다.',
    '此任務使用 ZEC 交易。各任務地址收到 BNB 後，會保留少量 BNB 支付 Gas 費，並在 PancakeSwap 上將其餘部分兌換成 bnbZEC，退回 Shield 前再換回 BNB。'
  ],
  foundOnChain: [
    'Noir Wallet found this task on chain and cannot see which tokens another device bought with it.',
    'Noir Wallet이 온체인에서 이 작업을 찾았지만 다른 기기에서 이 작업으로 어떤 토큰을 샀는지는 확인할 수 없습니다.',
    'Noir Wallet 在鏈上找到此任務，但無法得知其他裝置使用此任務買入了哪些代幣。'
  ],
  sellListed: [
    'The tokens below are sold back to BNB first; any other token stays on its address after it retires.',
    '아래 토큰을 먼저 매도해 BNB로 바꿉니다. 그 외 토큰은 주소 사용이 종료된 후에도 해당 주소에 남습니다.',
    '下列代幣會先賣回 BNB，其他所有代幣在地址停用後仍會留在原地址。'
  ],
  sellNone: [
    'No token is sold back: any token stays on its address after it retires.',
    '토큰은 매도하지 않습니다. 주소 사용이 종료된 후에도 모든 토큰이 해당 주소에 남습니다.',
    '不會賣出任何代幣。地址停用後，所有代幣仍會留在原地址。'
  ],
  allBnb: [
    'All BNB goes back into your Shield balance.',
    '모든 BNB가 Shield 잔액으로 돌아갑니다.',
    '所有 BNB 都會回到您的 Shield 餘額。'
  ],
  sellForZec: [
    'Every token on these addresses is sold back to BNB, and all BNB goes back into your Shield balance as ZEC, swapped through NEAR Intents.',
    '이 주소의 모든 토큰을 매도해 BNB로 바꾼 후 모든 BNB를 NEAR Intents를 통해 ZEC로 교환하여 Shield 잔액으로 반환합니다.',
    '這些地址中的所有代幣都會賣回 BNB，所有 BNB 都會透過 NEAR Intents 兌換成 ZEC，回到您的 Shield 餘額。'
  ],
  sellForBnb: [
    'Every token on these addresses is sold back to BNB, and all BNB goes back into your Shield balance.',
    '이 주소의 모든 토큰을 매도해 BNB로 바꾸고 모든 BNB를 Shield 잔액으로 반환합니다.',
    '這些地址中的所有代幣都會賣回 BNB，所有 BNB 都會回到您的 Shield 餘額。'
  ],
  sellForSol: [
    'Every token on these addresses is sold back to SOL, token accounts close, and all SOL goes back into your Shield balance.',
    '이 주소의 모든 토큰을 매도해 SOL로 바꾸고 토큰 계정을 닫은 뒤 모든 SOL을 Shield 잔액으로 반환합니다.',
    '這些地址中的所有代幣都會賣回 SOL，代幣帳戶會關閉，所有 SOL 都會回到您的 Shield 餘額。'
  ],
  retireEmpty: [
    'Each address retires once it is empty on chain.',
    '각 주소의 온체인 잔액이 없어지면 해당 주소의 사용이 종료됩니다.',
    '各地址的鏈上餘額歸零後就會停用。'
  ],
  soldFirst: ['Sold back first', '먼저 매도할 토큰', '優先賣回'],
  staggered: [
    'Task addresses return one at a time, each 1.5 to 3 minutes after the one before lands.',
    '작업 주소별로 자금을 반환하며, 앞선 반환이 완료된 후 1.5~3분 뒤에 다음 주소의 자금을 반환합니다.',
    '各任務地址會逐一退回資金，每筆到帳後隔 1.5 至 3 分鐘再退回下一筆。'
  ],
  marketWarning: [
    'Keep Noir Wallet unlocked until it finishes. Sales happen at the market price, and once a task address is retired it cannot trade again.',
    '완료될 때까지 Noir Wallet을 잠그지 마세요. 매도는 시장가로 진행되며 사용이 종료된 작업 주소로는 다시 거래할 수 없습니다.',
    '請保持 Noir Wallet 解鎖直到完成。代幣會按市價賣出，任務地址一旦停用就無法再交易。'
  ],
  invalidFunding: [
    'The task funding request is invalid or expired.',
    '작업 자금 전송 요청이 유효하지 않거나 만료되었습니다.',
    '任務注資請求無效或已過期。'
  ],
  authorize: ['Authorize', '권한 부여', '授權'],
  authorizeTask: ['Authorize task', '작업 권한 부여', '授權任務'],
  reviewAuthorization: [
    'Review this task authorization.',
    '이 작업의 권한을 확인하세요.',
    '請檢查此任務授權。'
  ],
  invalidAuthorization: [
    'The task authorization request is invalid or expired.',
    '작업 권한 요청이 유효하지 않거나 만료되었습니다.',
    '任務授權請求無效或已過期。'
  ],
  oneToken: ['one token', '토큰 1종', '1 種代幣'],
  tokenCount: ['{count} tokens', '토큰 {count}종', '{count} 種代幣'],
  allowTokens: [
    'Lets this site trade {tokens} from {addresses} without asking each time.',
    '이 사이트가 매번 승인을 요청하지 않고 {addresses}에서 {tokens}을 거래하도록 허용합니다.',
    '允許此網站使用 {addresses} 交易 {tokens}，無需逐筆確認。'
  ],
  allowAddresses: [
    'Lets this site use {addresses} without asking each time.',
    '이 사이트가 매번 승인을 요청하지 않고 {addresses}를 사용하도록 허용합니다.',
    '允許此網站使用 {addresses}，無需逐次確認。'
  ],
  afterExpiry: [
    'When it ends, nothing moves: the {native} and tokens stay in the task addresses until you return them to Shield, and you can allow trading again.',
    '권한이 만료되어도 자금은 이동하지 않습니다. {native} 및 토큰은 Shield로 돌려보낼 때까지 작업 주소에 남으며, 거래를 다시 허용할 수 있습니다.',
    '授權到期時資金不會移動。{native} 和代幣會留在任務地址中，直到您將其退回 Shield。您也可以再次授權交易。'
  ],
  limits: ['Limits for this task', '작업 한도', '任務限額'],
  buyLimit: ['Most {pay} the buys may spend', '최대 매수 한도({pay})', '買入最多可用的 {pay}'],
  solOut: ['SOL leaving the task', '작업에서 전송할 SOL', '從任務轉出的 SOL'],
  transferCap: ['Token (transfer cap)', '토큰(전송 한도)', '代幣（轉帳上限）'],
  tokensOut: ['Tokens leaving the task', '작업에서 전송할 토큰', '從任務轉出的代幣'],
  priorityFee: [
    'Max priority fee per transaction',
    '거래당 최대 우선 수수료',
    '每筆交易的優先費上限'
  ],
  trades: ['Trades without asking', '별도 승인 없이 거래', '無需逐筆確認的交易'],
  tradesDescription: [
    'Buys and sales the wallet builds itself on four.meme, Flap and PancakeSwap for the tokens listed above, paying with {pay} up to the {pay} limit.',
    '위 토큰에 대해 지갑이 four.meme, Flap 및 PancakeSwap에서 직접 구성한 매수 및 매도 거래입니다. {pay} 한도 내에서 {pay}로 결제합니다.',
    '錢包在 four.meme、Flap 和 PancakeSwap 上自行建立上述代幣的買賣交易，使用 {pay} 支付，且不超過 {pay} 限額。'
  ],
  salesRestriction: [
    'Sales only bring {pay} back to the same task address, and nothing can be sent to another address. Any other transaction still asks for your approval.',
    '매도 대금은 {pay}로 같은 작업 주소에만 반환되며, 다른 주소로는 아무것도 보낼 수 없습니다. 그 외 모든 거래는 여전히 승인이 필요합니다.',
    '賣出所得的 {pay} 只能退回同一個任務地址，任何資產都不能轉至其他地址。其他所有交易仍須經您核准。'
  ],
  signs: ['Signs without asking', '별도 승인 없이 서명', '無需逐筆確認的簽署'],
  signsDescription: [
    'SOL and token transfers, creating and closing token accounts, and fee settings for these task addresses.',
    '이 작업 주소의 SOL 및 토큰 전송, 토큰 계정 생성과 폐쇄, 수수료 설정이 포함됩니다.',
    '這些任務地址的 SOL 和代幣轉帳、建立及關閉代幣帳戶，以及手續費設定。'
  ],
  jupiter: [
    'Swaps the wallet builds through Jupiter for the tokens listed above, paying with SOL up to the SOL limit. Launches, other swaps and every other program still ask for your approval, as does anything beyond the limits above.',
    '지갑이 Jupiter를 통해 위 토큰의 스왑을 구성하고 SOL 한도 내에서 SOL로 결제합니다. 토큰 출시, 다른 스왑, 그 외 모든 프로그램과 위 한도를 초과하는 모든 작업은 여전히 승인이 필요합니다.',
    '錢包透過 Jupiter 建立上述代幣的兌換交易，使用 SOL 支付且不超過 SOL 限額。代幣發行、其他兌換、所有其他程式及任何超出上述限額的操作，仍須經您核准。'
  ],
  destinations: ['Funds may only go to', '자금 전송이 허용된 주소', '資金僅可轉至'],
  destinationsIntro: [
    'The task addresses below, plus:',
    '아래 작업 주소와 다음 주소:',
    '下方的任務地址，以及：'
  ],
  noDestinations: ['No other address', '다른 주소 없음', '沒有其他地址'],
  keyFile: ['Key file', '개인 키 파일', '私鑰檔案'],
  encrypt: ['Encrypt the file with a password', '비밀번호로 파일 암호화', '使用密碼加密檔案'],
  noEncryption: ["Don't encrypt", '암호화하지 않음', '不加密'],
  saveAgain: ['Save again', '다시 저장', '再次儲存'],
  exported: ['Keys exported', '개인 키 내보내기 완료', '已匯出私鑰'],
  downloaded: [
    'Saved to your downloads as {name}.',
    '다운로드 폴더에 {name} 파일로 저장했습니다.',
    '已儲存至下載資料夾，檔名為 {name}。'
  ],
  export: ['Export', '내보내기', '匯出'],
  exportKeys: ['Export keys', '개인 키 내보내기', '匯出私鑰'],
  reviewRequest: ['Review this request.', '이 요청을 확인하세요.', '請檢查此請求。'],
  keyWarning: [
    'Anyone with these keys can move everything on these addresses.',
    '이 개인 키를 가진 사람은 누구나 해당 주소의 모든 자산을 옮길 수 있습니다.',
    '任何持有這些私鑰的人都能轉走這些地址中的所有資產。'
  ],
  filePassword: ['File password', '파일 비밀번호', '檔案密碼'],
  confirmFilePassword: ['Confirm file password', '파일 비밀번호 확인', '確認檔案密碼'],
  minCharacters: ['At least {count} characters', '최소 {count}자', '至少 {count} 個字元'],
  tooShort: [
    'Use at least {count} characters.',
    '최소 {count}자를 입력하세요.',
    '請輸入至少 {count} 個字元。'
  ],
  mismatch: [
    'The passwords do not match.',
    '비밀번호가 일치하지 않습니다.',
    '兩次輸入的密碼不相符。'
  ],
  typeAgain: ['Type it again', '다시 입력하세요', '請再次輸入'],
  invalidExport: [
    'The key export request is invalid or expired.',
    '개인 키 내보내기 요청이 유효하지 않거나 만료되었습니다.',
    '私鑰匯出請求無效或已過期。'
  ],
  requestFailed: [
    'Noir Wallet could not finish the request.',
    'Noir Wallet이 요청을 완료하지 못했습니다.',
    'Noir Wallet 無法完成此請求。'
  ],
  task: ['Task #{number}', '작업 #{number}', '任務 #{number}'],
  address: ['Task address {number}', '작업 주소 {number}', '任務地址 {number}'],
  addresses: ['Task addresses', '작업 주소', '任務地址'],
  addressCountOne: ['{count} task address', '작업 주소 {count}개', '{count} 個任務地址'],
  addressCount: ['{count} task addresses', '작업 주소 {count}개', '{count} 個任務地址'],
  request: [
    'Task #{number} · {scene} · {addresses} on {chain}',
    '작업 #{number} · {scene} · {chain}의 {addresses}',
    '任務 #{number} · {scene} · {chain} 上的 {addresses}'
  ],
  perpetuals: ['Perpetuals', '무기한 선물', '永續合約'],
  lessThanMinute: ['Less than 1 min', '1분 미만', '不到 1 分鐘'],
  hoursShort: ['{hours} h', '{hours}시간', '{hours} 小時'],
  minute: ['{minutes} minute', '{minutes}분', '{minutes} 分鐘'],
  minutes: ['{minutes} minutes', '{minutes}분', '{minutes} 分鐘'],
  hour: ['{hours} hour', '{hours}시간', '{hours} 小時'],
  hours: ['{hours} hours', '{hours}시간', '{hours} 小時'],
  days: ['{days} days', '{days}일', '{days} 天'],
  tomorrow: ['tomorrow {time}', '내일 {time}', '明天 {time}'],
  revoke: ['Revoke', '철회', '撤銷'],
  revokeTask: ['Revoke task #{number}', '작업 #{number} 권한 철회', '撤銷任務 #{number} 的授權'],
  revokeTitle: [
    'Revoke task #{number}?',
    '작업 #{number} 권한을 철회할까요?',
    '要撤銷任務 #{number} 的授權嗎？'
  ],
  revokeMessage: [
    'The site can no longer trade with these task addresses, starting now. Nothing moves: any money stays in its task addresses until you return it to Shield from Tasks on Home.',
    '지금부터 이 사이트는 해당 작업 주소로 거래할 수 없습니다. 자금은 이동하지 않으며, 홈의 작업 메뉴에서 Shield로 돌려보낼 때까지 각 작업 주소에 남아 있습니다.',
    '該網站將立即失去使用這些任務地址交易的權限。資金不會移動，會留在各任務地址中，直到您從首頁的「任務」將資金退回 Shield。'
  ],
  revokeFailed: [
    'Unable to revoke task authorization',
    '작업 권한을 철회할 수 없습니다',
    '無法撤銷任務授權'
  ],
  timeLeft: ['Time left', '남은 시간', '剩餘時間'],
  spent: ['{symbol} spent', '사용한 {symbol}', '已使用的 {symbol}'],
  ofTotal: ['{amount} of {total}', '{amount} / {total}', '{amount} / {total}'],
  tradesWithoutAsking: [
    'Token traded without asking',
    '별도 승인 없이 거래하는 토큰',
    '免授權買賣的代幣'
  ],
  tokenSpent: ['Token spent', '사용한 토큰', '已使用的代幣'],
  rawUnits: ['raw units', '최소 단위', '最小單位'],
  loadingAuthorizations: [
    'Loading task authorizations',
    '작업 권한 불러오는 중',
    '正在載入任務授權'
  ],
  loadAuthorizationsFailed: [
    'Unable to load task authorizations',
    '작업 권한을 불러올 수 없습니다',
    '無法載入任務授權'
  ],
  staleAuthorizations: [
    'Task authorizations may be out of date',
    '작업 권한 정보가 최신이 아닐 수 있습니다',
    '任務授權可能不是最新狀態'
  ],
  noAuthorizations: [
    'No active task authorizations',
    '유효한 작업 권한이 없습니다',
    '目前沒有有效的任務授權'
  ],
  fundsOnWay: ['Funds on the way', '자금 전송 중', '資金轉入中'],
  holding: ['Holding', '보유 중', '持有中'],
  inFlight: ['Transaction in flight', '거래 처리 중', '交易處理中'],
  returning: ['Returning to Shield', 'Shield로 반환 중', '正在退回 Shield'],
  retiredEmpty: ['Empty · retired', '잔액 없음 · 사용 종료', '已清空 · 已停用'],
  attention: ['Needs attention', '확인 필요', '需要處理'],
  accountCloseFailed: [
    'A token account could not be closed. Try again from Settings → Task Funding.',
    '토큰 계정을 닫지 못했습니다. 설정 → 작업 자금 지원에서 다시 시도하세요.',
    '無法關閉代幣帳戶。請前往「設定」→「任務資金」再試一次。'
  ],
  saleFailed: [
    'A token here cannot be sold back. Try again later from Settings → Task Funding.',
    '이 주소의 토큰 중 되팔 수 없는 토큰이 있습니다. 나중에 설정 → 작업 자금 지원에서 다시 시도하세요.',
    '此地址有代幣無法賣回。請稍後前往「設定」→「任務資金」再試一次。'
  ],
  dust: [
    'What is left is below the Shield deposit minimum, so it stays on this task address.',
    '남은 금액이 Shield 최소 입금액보다 적어 이 작업 주소에 남습니다.',
    '餘額低於 Shield 的最低存入金額，因此會留在此任務地址。'
  ],
  refunds: [
    'Shield refunded the deposit several times; the money is back on this task address.',
    'Shield에서 입금액을 여러 번 환불하여 자금이 이 작업 주소로 돌아왔습니다.',
    'Shield 已多次退還這筆存款，資金已回到此任務地址。'
  ],
  returned: ['Returned to Shield', 'Shield로 반환 완료', '已退回 Shield'],
  paused: ['Paused', '일시 중지됨', '已暫停'],
  ending: ['Ending', '종료 중', '結束中'],
  fundingFromShield: ['Funding from Shield', 'Shield에서 자금 전송 중', '正在從 Shield 注資'],
  active: ['Active', '진행 중', '進行中'],
  fromSite: ['From {site}', '출처: {site}', '來自 {site}'],
  startedInWallet: ['Started in Noir Wallet', 'Noir Wallet에서 시작', '在 Noir Wallet 中啟動'],
  startedBySite: ['Started by a connected site', '연결된 사이트에서 시작', '由已連線的網站啟動'],
  startedAt: ['started {time}', '시작 시간: {time}', '開始時間：{time}'],
  finishAt: ['Should finish about {time}', '{time}경 완료 예정', '預計約 {time} 完成'],
  recovered: [
    'Noir Wallet restored this task from your recovery phrase.',
    'Noir Wallet이 복구 문구로 이 작업을 복원했습니다.',
    'Noir Wallet 已使用您的助記詞還原此任務。'
  ],
  late: [
    'A scheduled step ran {delay}late, most likely while Noir Wallet was locked, so the task paused.',
    '예약된 단계의 실행이 {delay}지연되어 작업이 일시 중지되었습니다. Noir Wallet이 잠겨 있었을 가능성이 큽니다.',
    '排定的步驟延遲{delay}才執行，很可能是因為 Noir Wallet 當時已鎖定，因此任務已暫停。'
  ],
  pauseChoice: [
    'Nothing moves until you continue it or return it to Shield.',
    '작업을 계속하거나 자금을 Shield로 돌려보낼 때까지 자금은 이동하지 않습니다.',
    '在您繼續執行任務或將資金退回 Shield 前，資金不會移動。'
  ],
  continueTitle: ['Continue this task?', '이 작업을 계속할까요?', '要繼續此任務嗎？'],
  continueRestored: [
    'Continuing moves nothing. The task can trade again once you allow a site to trade with it.',
    '계속해도 자금은 이동하지 않습니다. 사이트에 이 작업의 거래 권한을 부여하면 거래를 재개할 수 있습니다.',
    '繼續執行不會移動資金。您授權網站使用此任務交易後，任務就能恢復交易。'
  ],
  continueFundingMessage: [
    'The funding still in Shield leaves for {addresses} at new times from now, one address at a time, as you approved it. Keep Noir Wallet unlocked until it arrives.',
    'Shield에 남아 있는 자금은 승인하신 대로 지금부터 새로 정한 일정에 따라 {addresses}에 한 주소씩 전송됩니다. 자금이 도착할 때까지 Noir Wallet을 잠그지 마세요.',
    '仍在 Shield 中的資金將依照您的授權，從現在起按新排程逐一轉入 {addresses}。請保持 Noir Wallet 解鎖，直到資金到帳。'
  ],
  continueTrading: [
    'Continuing lets the task trade again. Nothing leaves Shield.',
    '계속하면 작업이 거래를 재개합니다. Shield에서 자금이 나가지 않습니다.',
    '繼續執行後，任務會恢復交易。Shield 不會轉出任何資金。'
  ],
  returnTitle: ['Return to Shield?', 'Shield로 돌려보낼까요?', '要退回 Shield 嗎？'],
  return: ['Return to Shield', 'Shield로 반환', '退回 Shield'],
  returnRecovered: [
    'Noir Wallet cannot see which tokens another device bought with this task, so it sells none here: any token stays on its address after it retires. To sell them first, return the batch from the Noir workbench and name them. All BNB goes to Shield.',
    'Noir Wallet은 다른 기기에서 이 작업으로 어떤 토큰을 샀는지 확인할 수 없어 여기서는 토큰을 매도하지 않습니다. 주소 사용이 종료된 후에도 모든 토큰은 해당 주소에 남습니다. 먼저 매도하려면 Noir 워크벤치에서 이 일괄 작업을 반환할 때 매도할 토큰을 지정하세요. 모든 BNB는 Shield로 반환됩니다.',
    'Noir Wallet 無法得知其他裝置使用此任務買入了哪些代幣，因此不會在此賣出任何代幣。地址停用後，所有代幣仍會留在原地址。若要先賣出，請從 Noir 工作台退回此批次並指定要賣出的代幣。所有 BNB 都會退回 Shield。'
  ],
  returnBnb: [
    'Every token is sold back to BNB at the market price, and all BNB goes to Shield.',
    '모든 토큰을 시장가로 매도해 BNB로 바꾸고 모든 BNB를 Shield로 반환합니다.',
    '所有代幣都會按市價賣回 BNB，所有 BNB 都會退回 Shield。'
  ],
  returnSol: [
    'Every token is sold back to SOL at the market price, token accounts close, and all SOL goes to Shield.',
    '모든 토큰을 시장가로 매도해 SOL로 바꾸고 토큰 계정을 닫은 뒤 모든 SOL을 Shield로 반환합니다.',
    '所有代幣都會按市價賣回 SOL，代幣帳戶會關閉，所有 SOL 都會退回 Shield。'
  ],
  returnTiming: [
    'The {count} task addresses return one at a time. Each waits 1.5 to 3 minutes after the one before lands, so this takes about {minutes} minutes and can take longer.',
    '작업 주소 {count}개에서 한 번에 하나씩 자금을 반환합니다. 앞선 반환이 완료된 후 1.5~3분을 기다리므로 약 {minutes}분이 걸리며 더 오래 걸릴 수도 있습니다.',
    '{count} 個任務地址會逐一退回資金。每筆到帳後會等待 1.5 至 3 分鐘再退回下一筆，因此約需 {minutes} 分鐘，也可能更久。'
  ],
  returnWarning: [
    'Keep Noir Wallet unlocked until it finishes. Each task address is then retired and cannot trade again; this cannot be undone. Fees are paid from the {native} on each task address.',
    '완료될 때까지 Noir Wallet을 잠그지 마세요. 완료 후 각 작업 주소는 영구적으로 사용이 종료되어 다시 거래할 수 없으며, 이 조치는 되돌릴 수 없습니다. 수수료는 각 작업 주소의 {native}에서 지불됩니다.',
    '請保持 Noir Wallet 解鎖直到完成。完成後，每個任務地址都會停用，無法再交易，此操作無法復原。手續費會從各任務地址的 {native} 中扣除。'
  ],
  returnsAt: ['Returns at {time}', '{time}에 반환', '於 {time} 退回'],
  balanceUnavailable: [
    'Balance unavailable right now.',
    '현재 잔액을 확인할 수 없습니다.',
    '目前無法取得餘額。'
  ],
  toShield: ['On its way to Shield', 'Shield로 전송 중', '正在轉入 Shield'],
  returnFailed: ['Unable to return to Shield', 'Shield로 반환할 수 없습니다', '無法退回 Shield'],
  continueFailed: ['Unable to continue the task', '작업을 계속할 수 없습니다', '無法繼續此任務'],
  sentFromShield: ['Sent from Shield', 'Shield에서 보낸 금액', '已從 Shield 轉出'],
  stillInShield: ['Still to leave Shield', 'Shield에서 보낼 잔액', '待從 Shield 轉出'],
  funding: ['Funding', '자금 전송', '注資'],
  backInShield: ['Back in Shield', 'Shield로 반환된 금액', '已回到 Shield'],
  tradingAllowed: ['Trading allowed', '거래 권한', '交易授權'],
  permissionEnded: ['ended; funds stay here', '만료됨 · 자금은 유지됨', '已結束，資金留在此處'],
  leftToSpend: ['Left to spend', '남은 한도', '剩餘可用額度'],
  ends: ['Ends', '종료 시간', '結束時間'],
  continuing: ['Continuing…', '재개 중…', '正在繼續…'],
  starting: ['Starting…', '시작 중…', '正在啟動…'],
  returnAll: ['Return all to Shield', '모두 Shield로 반환', '全部退回 Shield'],
  returnInProgress: [
    'Task addresses return one at a time, a few minutes apart, so they do not show up on chain together. Keep Noir Wallet unlocked until the last one has been sent to Shield.',
    '작업 주소가 온체인에 함께 나타나지 않도록 몇 분 간격으로 한 주소씩 자금을 반환합니다. 마지막 주소의 자금이 Shield로 전송될 때까지 Noir Wallet을 잠그지 마세요.',
    '為避免任務地址同時出現在鏈上，各地址會間隔幾分鐘逐一退回資金。請保持 Noir Wallet 解鎖，直到最後一筆資金已傳送至 Shield。'
  ],
  waitingToReturn: [
    'The return starts once the funding and transactions in flight land.',
    '진행 중인 자금 전송과 거래가 완료되면 반환이 시작됩니다.',
    '進行中的注資和交易完成後，就會開始退回資金。'
  ],
  overview: [
    'Each task uses new task addresses funded from Shield, with no transfer on chain between them and your main address. The money counts in your total, and you can return it to Shield at any time. The addresses are then retired.',
    '각 작업은 Shield에서 자금을 받는 새 작업 주소를 사용하며, 기본 주소와 작업 주소 사이에 온체인 전송은 없습니다. 자금은 총잔액에 포함되며 언제든지 Shield로 돌려보낼 수 있습니다. 반환 후에는 해당 주소의 사용이 종료됩니다.',
    '每個任務都使用由 Shield 注資的新任務地址，這些地址與您的主要地址之間沒有鏈上轉帳。資金會計入總餘額，您可以隨時將資金退回 Shield。退回後，這些地址就會停用。'
  ],
  loadingAddresses: ['Loading task addresses', '작업 주소 불러오는 중', '正在載入任務地址'],
  loadAddressesFailed: [
    'Could not load task addresses.',
    '작업 주소를 불러오지 못했습니다.',
    '無法載入任務地址。'
  ],
  noFunds: [
    'No task is holding money. Tasks start on a site you connect to.',
    '자금을 보유한 작업이 없습니다. 작업은 지갑을 연결한 사이트에서 시작합니다.',
    '目前沒有任務持有資金。任務會在您連線的網站上啟動。'
  ],
  recentReturns: ['Returned in the last 7 days', '최근 7일간 반환됨', '最近 7 天內已退回']
} as const satisfies MessageCatalog
