import { PRIVACY_WALLET, ZCASH_WALLET, type SeoPage } from '../seo'
import { Site, SiteFooter, SiteHeader } from './Site'
import { IMG, PHONES, type PhoneShot } from './content'
import { useReveals } from './motion'
import { GET_WALLET, docsLinkProps, walletLinkProps } from './walletStore'

const guide = `${docsLinkProps.href}wallet-guide`

interface WalletProduct {
  page: SeoPage
  image: PhoneShot
  alt: string
  intro: string
  action: string
  href: string
  section: string
  items: [title: string, description: string][]
  questions: [question: string, answer: string, label: string, href: string][]
}

const zcash: WalletProduct = {
  page: ZCASH_WALLET,
  image: PHONES.send,
  alt: 'Send and Receive in the Shield account in Noir Wallet',
  intro:
    'Send and receive shielded ZEC with Noir Wallet. Manage Zcash and Ethereum in one self-custodial Chrome extension.',
  action: 'Setup guide',
  href: `${guide}/install-and-setup`,
  section: 'Send and receive ZEC',
  items: [
    [
      'Receive',
      'Choose Receive, then ZEC and Zcash Shield. Share the full address or QR code with a sender who supports shielded addresses.'
    ],
    [
      'Shield',
      'Already have transparent ZEC? Use Shield to move it into the Zcash shielded pool. The original transparent source remains public.'
    ],
    [
      'Send',
      'Send from your shielded balance to a shielded address to protect both addresses and the amount on-chain. Check the destination and fee before confirming.'
    ]
  ],
  questions: [
    [
      'Does Noir Wallet support shielded ZEC?',
      'Yes. Zcash Shield holds native shielded ZEC. You can also use a transparent address for senders that do not support shielded payments.',
      'Zcash Shield guide',
      `${guide}/shielded-funds#zcash-shield`
    ],
    [
      'Can I use Zcash and Ethereum in one wallet?',
      'Yes. Manage ZEC, ETH and tokens on supported EVM networks in the same Chrome extension. Zcash shielding does not apply to ordinary Ethereum transfers.',
      'Compare privacy options',
      PRIVACY_WALLET.path
    ],
    [
      'Does Noir Wallet support Ledger and Keystone?',
      'Yes. Both support Zcash and eligible EVM operations. Keystone can sign supported shielded ZEC sends, but cannot spend transparent ZEC to shield it.',
      'Hardware wallet setup',
      `${guide}/install-and-setup#hardware-wallets`
    ]
  ]
}

const privacy: WalletProduct = {
  page: PRIVACY_WALLET,
  image: PHONES.hero,
  alt: 'Shield balance and privacy providers in Noir Wallet',
  intro:
    'Choose what to share with each payment. Use Noir Wallet in Chrome to send shielded ZEC or connect a separate address to EVM apps.',
  action: 'Wallet modes',
  href: `${guide}#wallet-modes`,
  section: 'What can others see?',
  items: [
    [
      'Public',
      'Use your usual address for transparent ZEC and standard EVM transfers. Anyone who knows the address can look up its public balance and activity.'
    ],
    [
      'Shield',
      'Pay between shielded Zcash addresses to keep addresses and amounts private on-chain. NEAR Confidential is a separate option for eligible assets on mainnet.'
    ],
    [
      'Incognito',
      'Connect a separate EVM address to a DeFi app instead of your main address. Its activity is still public, and a direct transfer can link the two addresses.'
    ]
  ],
  questions: [
    [
      'How does Noir Wallet protect my privacy?',
      'You choose the account, provider and destination. For a private ZEC payment, use Zcash Shield and check that the recipient supports shielded transfers.',
      'Explore the Zcash wallet',
      ZCASH_WALLET.path
    ],
    [
      'Are all transactions private?',
      'No. Shielding does not erase past activity. When you unshield to a transparent Zcash address, the destination and amount are public.',
      'How to shield and unshield',
      `${guide}/shielded-funds`
    ],
    [
      'Can I use DeFi without connecting my main address?',
      'Yes. Select + Incognito on a recovery phrase or imported EVM private key account. Check which address the app requests before approving the connection.',
      'Manage connected apps',
      `${guide}/dapps`
    ]
  ]
}

function ProductPage({ product }: { product: WalletProduct }) {
  useReveals()
  return (
    <>
      <SiteHeader base="/" />
      <main className="wallet-product wrap-n">
        <section className="wallet-intro">
          <img
            className="wallet-shot"
            src={product.image.src}
            alt={product.alt}
            width={product.image.width}
            height={product.image.height}
          />
          <h1>{product.page.heading}</h1>
          <p>{product.intro}</p>
          <div className="cta-row">
            <a className="btn" {...walletLinkProps}>
              <img className="btn-chrome" src={IMG.chrome} width={20} height={20} alt="" />
              {GET_WALLET}
            </a>
            <a className="wallet-link" href={product.href}>
              {product.action}
            </a>
          </div>
        </section>
        <section className="wallet-options">
          <h2>{product.section}</h2>
          <ul>
            {product.items.map(([title, description]) => (
              <li key={title}>
                <h3>{title}</h3>
                <p>{description}</p>
              </li>
            ))}
          </ul>
        </section>
        <section className="wallet-questions">
          <h2>Frequently asked questions</h2>
          <div>
            {product.questions.map(([question, answer, label, href]) => (
              <details key={question}>
                <summary>{question}</summary>
                <p>{answer}</p>
                <a className="wallet-link" href={href}>
                  {label}
                </a>
              </details>
            ))}
          </div>
        </section>
      </main>
      <SiteFooter statue={false} />
    </>
  )
}

export function WalletPage({ path }: { path: string }) {
  if (path === ZCASH_WALLET.path) return <ProductPage product={zcash} />
  if (path === PRIVACY_WALLET.path) return <ProductPage product={privacy} />
  return <Site />
}
