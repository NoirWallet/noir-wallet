import type { MessageCatalog } from '../translator'

export const termsMessages = {
  lastUpdated: [
    'Last Updated: 4 December 2026',
    '최종 업데이트: 2026년 12월 4일',
    '最後更新：2026 年 12 月 4 日'
  ],
  introduction: [
    'These Terms of Use ("Terms") govern your access to and use of Noir Wallet, including our website, mobile application, software, interfaces, and related services. Noir Wallet is provided by Eureka Labs Ltd. By accessing or using Noir Wallet, you agree to these Terms.',
    '본 이용약관(이하 “약관”)은 당사 웹사이트, 모바일 앱, 소프트웨어, 인터페이스 및 관련 서비스를 포함한 Noir Wallet에 대한 귀하의 접근 및 이용에 적용됩니다. Noir Wallet은 Eureka Labs Ltd가 제공합니다. 귀하는 Noir Wallet에 접근하거나 이를 이용함으로써 본 약관에 동의합니다.',
    '本使用條款（下稱「本條款」）規範您對 Noir Wallet 的存取及使用，涵蓋我們的網站、行動應用程式、軟體、介面及相關服務。Noir Wallet 由 Eureka Labs Ltd 提供。您存取或使用 Noir Wallet，即表示您同意本條款。'
  ],
  aboutTitle: ['1. About Noir Wallet', '1. Noir Wallet 소개', '1. 關於 Noir Wallet'],
  about: [
    `Noir Wallet is a self-custodial crypto wallet designed to support privacy-preserving on-chain activity.

Noir Wallet may allow users to create, import, and manage self-custodial wallets; send, receive, and manage supported digital assets; use privacy-preserving wallet features; access shielded assets and shielded transactions; express privacy-related transaction intents; interact with NEAR Intents or other intent-based infrastructure; access ZECFi integrations; access cross-chain swaps, bridges, lending protocols, decentralized applications, and other third-party services.

Noir Wallet is software. We do not custody your assets, hold your private keys, control your transactions, guarantee transaction execution, or act as a bank, broker, exchange, financial adviser, investment adviser, or custodian.`,
    `Noir Wallet은 개인정보를 보호하는 온체인 활동을 지원하도록 설계된 자체 수탁형 암호화폐 지갑입니다.

사용자는 Noir Wallet을 통해 자체 수탁형 지갑을 만들고 가져오고 관리할 수 있으며, 지원되는 디지털 자산을 보내고 받고 관리할 수 있습니다. 또한 개인정보 보호 지갑 기능을 이용하고, 보호된 자산과 보호된 거래에 접근하고, 개인정보 보호와 관련된 거래 인텐트를 표현하고, NEAR Intents 또는 기타 인텐트 기반 인프라와 상호 작용하고, ZECFi 연동 기능을 이용하고, 크로스체인 스왑, 브리지, 대출 프로토콜, 탈중앙화 애플리케이션 및 기타 제3자 서비스를 이용할 수 있습니다.

Noir Wallet은 소프트웨어입니다. 당사는 귀하의 자산을 수탁하거나, 개인 키를 보관하거나, 거래를 통제하거나, 거래 실행을 보장하지 않으며 은행, 중개업자, 거래소, 금융 자문사, 투자 자문사 또는 수탁자 역할을 하지 않습니다.`,
    `Noir Wallet 是一款自託管加密貨幣錢包，旨在支援保護隱私的鏈上活動。

Noir Wallet 可讓使用者建立、匯入及管理自託管錢包；傳送、接收及管理支援的數位資產；使用保護隱私的錢包功能；存取隱私資產及隱私交易；表達與隱私相關的交易意圖；與 NEAR Intents 或其他以意圖為基礎的基礎設施互動；使用 ZECFi 整合功能；使用跨鏈兌換、跨鏈橋、借貸協議、去中心化應用程式及其他第三方服務。

Noir Wallet 是軟體。我們不會託管您的資產、保管您的私鑰、控制您的交易、保證交易執行，亦不擔任銀行、經紀商、交易所、財務顧問、投資顧問或託管人。`
  ],
  selfCustodyTitle: ['2. Self-Custody', '2. 자체 수탁', '2. 自託管'],
  selfCustody: [
    `Noir Wallet is always self-custodial.

You are solely responsible for your wallet, private keys, recovery phrase, seed phrase, passwords, devices, and any other credentials used to access your wallet or digital assets.

Eureka Labs Ltd cannot access, recover, reset, or restore your wallet, private keys, recovery phrase, or digital assets.

If you lose access to your recovery phrase, private key, device, or wallet credentials, you may permanently lose access to your digital assets.

Anyone with access to your recovery phrase or private key may be able to control your wallet and transfer your assets.

Noir Wallet will never ask you for your recovery phrase or private key.`,
    `Noir Wallet은 항상 자체 수탁 방식으로 운영됩니다.

귀하의 지갑, 개인 키, 비밀 복구 구문, 시드 구문, 비밀번호, 기기 및 지갑이나 디지털 자산에 접근하는 데 사용하는 기타 모든 인증 정보에 대한 책임은 전적으로 귀하에게 있습니다.

Eureka Labs Ltd는 귀하의 지갑, 개인 키, 비밀 복구 구문 또는 디지털 자산에 접근하거나 이를 복구, 재설정 또는 복원할 수 없습니다.

비밀 복구 구문, 개인 키, 기기 또는 지갑 인증 정보를 더 이상 사용할 수 없게 되면 디지털 자산에 영구적으로 접근할 수 없게 될 수 있습니다.

귀하의 비밀 복구 구문이나 개인 키에 접근할 수 있는 사람은 누구나 귀하의 지갑을 제어하고 자산을 전송할 수 있습니다.

Noir Wallet은 귀하에게 비밀 복구 구문이나 개인 키를 절대 요청하지 않습니다.`,
    `Noir Wallet 始終採用自託管模式。

您的錢包、私鑰、助記詞、種子短語、密碼、裝置，以及用於存取錢包或數位資產的任何其他憑證，均由您自行負全責。

Eureka Labs Ltd 無法存取、找回、重設或還原您的錢包、私鑰、助記詞或數位資產。

若您無法再取得或使用助記詞、私鑰、裝置或錢包憑證，您可能永遠無法再存取您的數位資產。

任何能取得您助記詞或私鑰的人，都可能控制您的錢包並轉走您的資產。

Noir Wallet 絕不會向您索取助記詞或私鑰。`
  ],
  walletAccessTitle: ['3. Wallet-Based Access', '3. 지갑을 통한 접근', '3. 透過錢包存取'],
  walletAccess: [
    `Noir Wallet is designed to be accessed through wallet-based interactions.

Noir Wallet does not require users to create an account with an email address, phone number, username, or password by default.

If you choose to contact us for support, participate in campaigns, or use optional third-party services, you may voluntarily provide additional information.`,
    `Noir Wallet은 지갑을 통한 상호 작용으로 접근하도록 설계되었습니다.

Noir Wallet은 기본적으로 사용자에게 이메일 주소, 전화번호, 사용자 이름 또는 비밀번호로 계정을 만들 것을 요구하지 않습니다.

고객 지원을 위해 당사에 문의하거나, 캠페인에 참여하거나, 선택 사항인 제3자 서비스를 이용하는 경우 귀하는 자발적으로 추가 정보를 제공할 수 있습니다.`,
    `Noir Wallet 的設計讓使用者可透過錢包互動來存取服務。

依預設，Noir Wallet 不要求使用者以電子郵件地址、電話號碼、使用者名稱或密碼建立帳戶。

若您選擇聯絡我們尋求支援、參與活動或使用非必要的第三方服務，您可以自願提供額外資訊。`
  ],
  privacyTitle: [
    '4. Privacy-Preserving Activity',
    '4. 개인정보를 보호하는 활동',
    '4. 保護隱私的活動'
  ],
  privacy: [
    `Noir Wallet is designed to support privacy-preserving activity, but we do not guarantee complete anonymity.

Privacy technologies may reduce data exposure, but they may not fully prevent analysis, tracing, inference, metadata collection, network-level monitoring, third-party tracking, or disclosure required by law.

Blockchain networks, RPC providers, indexers, app stores, device providers, infrastructure providers, routing partners, bridges, lending protocols, decentralized applications, or other third-party services may collect or process information according to their own policies.`,
    `Noir Wallet은 개인정보를 보호하는 활동을 지원하도록 설계되었지만 당사는 완전한 익명성을 보장하지 않습니다.

개인정보 보호 기술은 데이터 노출을 줄일 수 있지만 분석, 추적, 추론, 메타데이터 수집, 네트워크 수준의 모니터링, 제3자의 추적 또는 법률에 따른 의무적 공개를 완전히 방지하지는 못할 수 있습니다.

블록체인 네트워크, RPC 제공업체, 인덱서, 앱 스토어, 기기 제공업체, 인프라 제공업체, 라우팅 파트너, 브리지, 대출 프로토콜, 탈중앙화 애플리케이션 또는 기타 제3자 서비스는 각자의 정책에 따라 정보를 수집하거나 처리할 수 있습니다.`,
    `Noir Wallet 旨在支援保護隱私的活動，但我們不保證完全匿名。

隱私技術可減少資料暴露，但未必能完全避免分析、追溯、推論、中繼資料蒐集、網路層級監控、第三方追蹤或依法必須進行的揭露。

區塊鏈網路、RPC 提供者、索引服務、應用程式商店、裝置提供者、基礎設施提供者、路由合作夥伴、跨鏈橋、借貸協議、去中心化應用程式或其他第三方服務，可能依各自的政策蒐集或處理資訊。`
  ],
  dataCollectionTitle: [
    '5. Limited Data Collection',
    '5. 제한적인 데이터 수집',
    '5. 有限的資料蒐集'
  ],
  dataCollection: [
    `Noir Wallet is designed to minimize data collection.

We do not collect or store your private keys, recovery phrase, seed phrase, or password. We do not sell user personal data.

We may receive support messages and diagnostic logs you voluntarily share with us to help resolve issues with the Services.`,
    `Noir Wallet은 데이터 수집을 최소화하도록 설계되었습니다.

당사는 귀하의 개인 키, 비밀 복구 구문, 시드 구문 또는 비밀번호를 수집하거나 저장하지 않습니다. 당사는 사용자의 개인정보를 판매하지 않습니다.

당사는 서비스 관련 문제 해결을 위해 귀하가 자발적으로 공유하는 고객 지원 문의 메시지와 진단 로그를 받을 수 있습니다.`,
    `Noir Wallet 旨在盡量減少資料蒐集。

我們不會蒐集或儲存您的私鑰、助記詞、種子短語或密碼。我們不會出售使用者的個人資料。

我們可能會收到您為協助解決本服務相關問題而自願與我們分享的客服訊息及診斷記錄。`
  ],
  intentsTitle: [
    '6. Intents, Routing, and Third-Party Infrastructure',
    '6. 인텐트, 라우팅 및 제3자 인프라',
    '6. 意圖、路由與第三方基礎設施'
  ],
  intents: [
    `Noir Wallet may help users express transaction intents or route transactions through third-party infrastructure. These third-party services are not controlled by Eureka Labs Ltd.

You understand and agree that intents may fail, expire, or execute differently than expected; quotes, routes, prices, rates, fees, and estimated outputs may change; transactions may be delayed, rejected, reverted, or fail.

Your use of third-party services is at your own risk and may be subject to additional terms and privacy policies.`,
    `Noir Wallet은 사용자가 거래 인텐트를 표현하거나 제3자 인프라를 통해 거래를 라우팅하도록 지원할 수 있습니다. Eureka Labs Ltd는 이러한 제3자 서비스를 통제하지 않습니다.

귀하는 인텐트가 실패하거나 만료되거나 예상과 다르게 실행될 수 있고, 견적, 경로, 가격, 교환 비율, 수수료 및 예상 수령액이 변경될 수 있으며, 거래가 지연, 거부, 원상 복구되거나 실패할 수 있음을 이해하고 이에 동의합니다.

제3자 서비스 이용에 따른 위험은 귀하가 부담하며, 추가 약관 및 개인정보 처리방침이 적용될 수 있습니다.`,
    `Noir Wallet 可能協助使用者表達交易意圖，或透過第三方基礎設施為交易選擇路徑。這些第三方服務不受 Eureka Labs Ltd 控制。

您瞭解並同意，意圖可能失敗、過期或以不同於預期的方式執行；報價、路徑、價格、匯率、費用及預估收到的數量可能變動；交易可能延遲、遭拒、回復原狀或失敗。

使用第三方服務的風險由您自行承擔，且可能另有其他條款及隱私權政策適用。`
  ],
  assetRisksTitle: ['7. Digital Asset Risks', '7. 디지털 자산의 위험', '7. 數位資產風險'],
  assetRisks: [
    `Digital assets involve significant risk. By using Noir Wallet, you understand and accept that transactions may be irreversible; asset prices may be volatile; digital assets may lose value; blockchain networks may experience congestion, downtime, forks, bugs, attacks, or failures; smart contracts may contain vulnerabilities or be exploited; privacy-preserving technologies may not guarantee complete anonymity; you may lose some or all of your digital assets.

You are solely responsible for reviewing and evaluating any transaction, asset, protocol, route, intent, swap, bridge, lending position, or third-party service before using it.`,
    `디지털 자산에는 상당한 위험이 따릅니다. 귀하는 Noir Wallet을 이용함으로써 다음 사항을 이해하고 받아들입니다. 거래는 되돌릴 수 없는 경우가 있으며, 자산 가격은 급변할 수 있고, 디지털 자산의 가치가 하락할 수 있습니다. 블록체인 네트워크에서는 혼잡, 가동 중단, 포크, 버그, 공격 또는 장애가 발생할 수 있습니다. 스마트 계약에 취약점이 있거나 스마트 계약이 악용될 수 있습니다. 개인정보 보호 기술이 완전한 익명성을 보장하지 못할 수 있으며, 귀하는 디지털 자산의 일부 또는 전부를 잃을 수 있습니다.

거래, 자산, 프로토콜, 경로, 인텐트, 스왑, 브리지, 대출 포지션 또는 제3자 서비스를 이용하기 전에 이를 검토하고 평가할 책임은 전적으로 귀하에게 있습니다.`,
    `數位資產涉及重大風險。您使用 Noir Wallet，即表示您瞭解並接受以下情況：交易可能無法撤銷；資產價格可能劇烈波動；數位資產可能貶值；區塊鏈網路可能發生壅塞、停機、分叉、程式錯誤、攻擊或故障；智慧合約可能存在漏洞或遭到利用；隱私保護技術未必能保證完全匿名；您可能損失部分或全部數位資產。

在進行任何交易或使用任何資產、協議、路徑、意圖、兌換、跨鏈橋、借貸部位或第三方服務之前，您須自行負責審查及評估該項目。`
  ],
  adviceTitle: ['8. No Financial Advice', '8. 금융 자문 미제공', '8. 不提供財務建議'],
  advice: [
    `Noir Wallet does not provide financial, investment, legal, tax, trading, or accounting advice.

Any information shown in Noir Wallet is provided for informational purposes only. You are solely responsible for your own decisions and should consult qualified advisers where appropriate.`,
    `Noir Wallet은 금융, 투자, 법률, 세무, 거래 또는 회계 관련 자문을 제공하지 않습니다.

Noir Wallet에 표시되는 모든 정보는 오직 정보 제공을 위한 것입니다. 귀하의 결정에 대한 책임은 전적으로 귀하에게 있으며, 필요한 경우 자격을 갖춘 전문가와 상담하시기 바랍니다.`,
    `Noir Wallet 不提供財務、投資、法律、稅務、交易或會計方面的建議。

Noir Wallet 顯示的所有資訊僅供參考。您須對自己的決定負全責，並應在適當時諮詢具備資格的顧問。`
  ],
  feesTitle: ['9. Fees', '9. 수수료', '9. 費用'],
  fees: [
    `Noir Wallet may be free to download and use, but blockchain transactions and third-party services may require fees including network fees, gas fees, protocol fees, bridge fees, swap fees, and other third-party service fees.

Eureka Labs Ltd may charge or receive fees, spreads, affiliate fees, routing fees, or other compensation in connection with certain features. Where applicable, such fees will be displayed before you confirm a transaction.`,
    `Noir Wallet은 무료로 다운로드하여 이용할 수 있는 경우가 있으나, 블록체인 거래 및 제3자 서비스에는 네트워크 수수료, 가스비, 프로토콜 수수료, 브리지 수수료, 스왑 수수료 및 기타 제3자 서비스 수수료가 부과될 수 있습니다.

Eureka Labs Ltd는 특정 기능과 관련하여 수수료, 스프레드, 제휴 수수료, 라우팅 수수료 또는 기타 대가를 청구하거나 받을 수 있습니다. 해당하는 경우 이러한 수수료는 귀하가 거래를 확정하기 전에 표시됩니다.`,
    `Noir Wallet 可能提供免費下載及使用，但區塊鏈交易和第三方服務可能需要付費，包括網路費、Gas 費、協議費、跨鏈橋費、兌換費及其他第三方服務費。

Eureka Labs Ltd 可能就特定功能收取或取得手續費、價差、聯盟行銷費、路由費或其他報酬。如適用，這些費用會在您確認交易前顯示。`
  ],
  taxesTitle: ['10. Taxes', '10. 세금', '10. 稅務'],
  taxes: [
    `You are solely responsible for determining and paying any taxes, duties, or reporting obligations that may apply to your use of Noir Wallet, digital assets, transactions, or other on-chain activity. Eureka Labs Ltd does not provide tax advice.`,
    '귀하의 Noir Wallet 이용, 디지털 자산, 거래 또는 기타 온체인 활동에 적용될 수 있는 세금, 관세 및 신고 의무를 확인하고 해당 세금과 관세를 납부하며 신고 의무를 이행할 책임은 전적으로 귀하에게 있습니다. Eureka Labs Ltd는 세무 자문을 제공하지 않습니다.',
    '對於您使用 Noir Wallet 或數位資產、進行交易或從事其他鏈上活動時可能適用的任何稅款、關稅或申報義務，您須自行負責確認應繳稅費及應申報事項、繳納稅費並履行申報義務。Eureka Labs Ltd 不提供稅務建議。'
  ],
  acceptableUseTitle: ['11. Acceptable Use', '11. 허용되는 이용 범위', '11. 可接受的使用方式'],
  acceptableUse: [
    `You agree not to use Noir Wallet to violate any applicable law or regulation; engage in fraud, scams, theft, market manipulation, money laundering, terrorist financing, sanctions evasion, or other illegal activity; infringe the rights of Eureka Labs Ltd, other users, or third parties; attack, disrupt, or interfere with the Services; introduce malware, exploits, or harmful code.

We may restrict, suspend, or discontinue access to parts of the Services if we believe your use creates legal, regulatory, security, operational, or reputational risk.`,
    `귀하는 Noir Wallet을 이용하여 관련 법률이나 규정을 위반하거나, 사기, 기만, 절도, 시세 조종, 자금 세탁, 테러 자금 조달, 제재 회피 또는 기타 불법 활동에 관여하거나, Eureka Labs Ltd나 다른 사용자 또는 제3자의 권리를 침해하거나, 서비스를 공격하거나 중단시키거나 방해하거나, 악성 소프트웨어, 취약점 공격 코드 또는 유해한 코드를 유입시키지 않을 것에 동의합니다.

당사는 귀하의 이용으로 인해 법률, 규제, 보안, 운영 또는 평판과 관련된 위험이 발생한다고 판단하는 경우 서비스 일부에 대한 접근을 제한, 정지 또는 중단할 수 있습니다.`,
    `您同意不使用 Noir Wallet 從事以下行為：違反任何適用的法律或法規；從事詐欺、設局行騙、竊盜、操縱市場、洗錢、資助恐怖活動、規避制裁或其他非法活動；侵害 Eureka Labs Ltd、其他使用者或第三方的權利；攻擊、擾亂或干擾本服務；引入惡意軟體、漏洞利用程式或有害程式碼。

若我們認為您的使用行為會造成法律、監管、安全、營運或聲譽方面的風險，我們可能限制、暫停或終止您對部分服務的存取。`
  ],
  complianceTitle: ['12. Compliance and Sanctions', '12. 법규 준수 및 제재', '12. 法規遵循與制裁'],
  compliance: [
    `You are responsible for complying with all laws and regulations that apply to your use of Noir Wallet. You may not use Noir Wallet if you are subject to applicable sanctions or located in a jurisdiction where use of the Services is prohibited.`,
    '귀하는 Noir Wallet 이용에 적용되는 모든 법률과 규정을 준수할 책임이 있습니다. 귀하가 관련 제재의 대상이거나 서비스 이용이 금지된 관할 지역에 있는 경우 Noir Wallet을 이용할 수 없습니다.',
    '您有責任遵守所有適用於您使用 Noir Wallet 的法律及法規。若您受到適用的制裁，或身處禁止使用本服務的司法管轄區，您不得使用 Noir Wallet。'
  ],
  availabilityTitle: ['13. Service Availability', '13. 서비스 가용성', '13. 服務可用性'],
  availability: [
    `We may update, modify, suspend, restrict, or discontinue Noir Wallet or any part of the Services at any time. We do not guarantee that Noir Wallet will always be available, secure, accurate, uninterrupted, error-free, or compatible with every device, network, asset, protocol, or third-party service.`,
    '당사는 언제든지 Noir Wallet 또는 서비스의 일부를 업데이트, 변경, 일시 정지, 제한 또는 중단할 수 있습니다. 당사는 Noir Wallet이 항상 이용 가능하고, 안전하고, 정확하며, 중단이나 오류 없이 작동하거나 모든 기기, 네트워크, 자산, 프로토콜 또는 제3자 서비스와 호환된다고 보장하지 않습니다.',
    '我們可隨時更新、修改、暫停、限制或終止 Noir Wallet 或本服務的任何部分。我們不保證 Noir Wallet 始終可用、安全、準確、不間斷、無錯誤，或與所有裝置、網路、資產、協議或第三方服務相容。'
  ],
  intellectualPropertyTitle: ['14. Intellectual Property', '14. 지식재산권', '14. 智慧財產權'],
  intellectualProperty: [
    `Noir Wallet, including the name, brand, logo, website, app design, interface, software, content, and related materials, is owned by Eureka Labs Ltd or its licensors. Subject to these Terms, Eureka Labs Ltd grants you a limited, revocable, non-exclusive, non-transferable license to use the Services for personal or authorized business use.`,
    '명칭, 브랜드, 로고, 웹사이트, 앱 디자인, 인터페이스, 소프트웨어, 콘텐츠 및 관련 자료를 포함한 Noir Wallet은 Eureka Labs Ltd 또는 그 라이선스 제공자의 소유입니다. 본 약관에 따라 Eureka Labs Ltd는 귀하에게 개인적인 목적 또는 허가된 업무 목적으로 서비스를 이용할 수 있는 제한적이고 철회 가능하며 비독점적이고 양도할 수 없는 라이선스를 부여합니다.',
    'Noir Wallet（包括其名稱、品牌、標誌、網站、應用程式設計、介面、軟體、內容及相關資料）由 Eureka Labs Ltd 或其授權人所有。在遵守本條款的前提下，Eureka Labs Ltd 授予您有限、可撤銷、非專屬且不可轉讓的授權，讓您為個人或經授權的商業用途使用本服務。'
  ],
  disclaimerTitle: ['15. Disclaimer', '15. 면책 조항', '15. 免責聲明'],
  disclaimer: [
    `Noir Wallet is provided on an "as is" and "as available" basis. To the maximum extent permitted by law, Eureka Labs Ltd disclaims all warranties, whether express, implied, statutory, or otherwise, including warranties of merchantability, fitness for a particular purpose, title, non-infringement, security, accuracy, availability, and error-free operation.`,
    'Noir Wallet은 “있는 그대로” 그리고 “이용 가능한 상태로” 제공됩니다. Eureka Labs Ltd는 법률이 허용하는 최대 범위 내에서 상품성, 특정 목적에의 적합성, 권원, 비침해성, 보안, 정확성, 가용성 및 오류 없는 작동에 대한 보증을 포함하여 명시적, 묵시적, 법정 또는 기타 어떠한 보증도 하지 않습니다.',
    'Noir Wallet 依「現狀」及「現有可用狀態」提供。在法律允許的最大範圍內，Eureka Labs Ltd 不作任何明示、默示、法定或其他形式的保證，包括對適銷性、特定用途適用性、所有權、不侵權、安全性、準確性、可用性及無錯誤運作的保證。'
  ],
  liabilityTitle: ['16. Limitation of Liability', '16. 책임의 제한', '16. 責任限制'],
  liability: [
    `To the maximum extent permitted by law, Eureka Labs Ltd and its affiliates will not be liable for any indirect, incidental, special, consequential, punitive, exemplary, or lost-profit damages.

The total liability of Eureka Labs Ltd for any claim relating to the Services will not exceed the greater of (a) the amount you paid directly to Eureka Labs Ltd in the 12 months before the claim, or (b) USD $100.`,
    `법률이 허용하는 최대 범위 내에서 Eureka Labs Ltd와 그 계열사는 간접적, 부수적, 특별 또는 결과적 손해에 대한 배상, 징벌적 또는 본보기적 손해배상이나 이익 상실에 대한 배상 책임을 지지 않습니다.

서비스와 관련된 어떠한 청구에 대해서도 Eureka Labs Ltd의 총 책임 한도는 (a) 해당 청구 전 12개월 동안 귀하가 Eureka Labs Ltd에 직접 지급한 금액과 (b) 미화 100달러 중 더 큰 금액을 초과하지 않습니다.`,
    `在法律允許的最大範圍內，Eureka Labs Ltd 及其關係企業對任何間接、附帶、特殊、衍生性損害或利潤損失均不負賠償責任，亦不承擔任何懲罰性或示範性損害賠償責任。

對於與本服務相關的任何索賠，Eureka Labs Ltd 的責任總額不超過以下兩者中較高的金額：(a) 您在提出索賠前 12 個月內直接支付給 Eureka Labs Ltd 的金額，或 (b) 100 美元。`
  ],
  indemnityTitle: ['17. Indemnity', '17. 배상 및 면책', '17. 賠償與免責'],
  indemnity: [
    `You agree to defend, indemnify, and hold harmless Eureka Labs Ltd and its affiliates from any claims, damages, losses, liabilities, costs, and expenses arising from your use of the Services, your violation of these Terms, or your violation of any law or regulation.`,
    '귀하는 서비스 이용, 본 약관 위반 또는 법률이나 규정 위반으로 인해 발생하는 모든 청구, 손해, 손실, 책임, 비용 및 지출과 관련하여 Eureka Labs Ltd와 그 계열사를 위해 방어하고, 이들에게 배상하며, 이들이 피해를 입지 않도록 할 것에 동의합니다.',
    '對於因您使用本服務、違反本條款或違反任何法律或法規而產生的任何索賠、損害、損失、責任、費用及支出，您同意為 Eureka Labs Ltd 及其關係企業辯護、向其作出賠償並使其免受損害。'
  ],
  terminationTitle: ['18. Termination', '18. 이용 종료', '18. 終止'],
  termination: [
    `You may stop using Noir Wallet at any time. Eureka Labs Ltd may suspend, restrict, or terminate access to the Services at any time if we believe it is necessary for legal, regulatory, security, operational, compliance, or risk reasons.`,
    '귀하는 언제든지 Noir Wallet 이용을 중단할 수 있습니다. Eureka Labs Ltd는 법률, 규제, 보안, 운영, 규정 준수 또는 위험과 관련된 사유로 필요하다고 판단하는 경우 언제든지 서비스에 대한 접근을 일시 정지, 제한 또는 종료할 수 있습니다.',
    '您可隨時停止使用 Noir Wallet。若我們基於法律、監管、安全、營運、法規遵循或風險方面的考量而認為有必要，Eureka Labs Ltd 可隨時暫停、限制或終止您對本服務的存取。'
  ],
  changesTitle: ['19. Changes to These Terms', '19. 본 약관의 변경', '19. 本條款的變更'],
  changes: [
    `We may update these Terms from time to time. Your continued use of Noir Wallet after the updated Terms become effective means you accept the updated Terms.`,
    '당사는 수시로 본 약관을 개정할 수 있습니다. 개정된 약관의 효력이 발생한 후에도 Noir Wallet을 계속 이용하면 개정된 약관에 동의하는 것으로 봅니다.',
    '我們可能不時更新本條款。您在更新後的條款生效後繼續使用 Noir Wallet，即表示您接受更新後的條款。'
  ],
  governingLawTitle: ['20. Governing Law', '20. 준거법', '20. 準據法'],
  governingLaw: [
    `These Terms are governed by the laws of the British Virgin Islands, without regard to conflict of law principles.`,
    '본 약관에는 법률 충돌 원칙을 고려하지 않고 영국령 버진아일랜드의 법률이 적용됩니다.',
    '本條款以英屬維京群島法律為準據法，不考慮法律衝突原則。'
  ],
  disputesTitle: ['21. Disputes', '21. 분쟁', '21. 爭議'],
  disputes: [
    `Any dispute arising out of or relating to these Terms or the Services will be subject to the exclusive jurisdiction of the courts of the British Virgin Islands, unless applicable law requires otherwise.`,
    '관련 법률에서 달리 요구하지 않는 한, 본 약관 또는 서비스로 인해 발생하거나 이와 관련된 모든 분쟁에 대해서는 영국령 버진아일랜드 법원이 전속 관할권을 갖습니다.',
    '除非適用法律另有要求，因本條款或本服務所引起或與之相關的任何爭議，均由英屬維京群島法院專屬管轄。'
  ],
  contactTitle: ['22. Contact', '22. 문의', '22. 聯絡我們'],
  contact: [
    'If you have questions about these Terms, please contact us at:',
    '본 약관에 대해 궁금한 점이 있으시면 다음 연락처로 문의해 주세요.',
    '如對本條款有任何疑問，請透過以下方式與我們聯絡：'
  ],
  email: ['Email:', '이메일:', '電子郵件：'],
  website: ['Website:', '웹사이트:', '網站：']
} as const satisfies MessageCatalog
