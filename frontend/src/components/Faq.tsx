import { CONTRACT_ADDRESS, STUDIO_URL, explorerAddress } from '../lib/config'

/**
 * Static FAQ — every answer is a verified fact from the contract source
 * (contracts/jokes_launchpad.py) or from Bang's on-chain test
 * (2026-12-11). No invented links: the only links are the repo, the
 * contract explorer, and the GenLayer docs/Studio that already exist.
 */
const ITEMS: { q: string; body: React.ReactNode }[] = [
  {
    q: 'How does the judging work?',
    body: (
      <>
        <p>
          An LLM judge runs <em>inside the contract</em>: when you submit a
          joke, validators each ask the LLM to score it, compare answers
          with an equivalence principle (same verdict, scores within 1
          point, same appropriateness, same substance of reason), and a
          deterministic gate re-derives the verdict from the agreed scores.
          The scores, verdict, and the judge&apos;s reason are stored
          on-chain with the joke — not in a backend database.
        </p>
        <p>
          Judging takes about a minute (~55 seconds observed) because
          validators have to reach consensus.
        </p>
      </>
    ),
  },
  {
    q: 'What does it take to pass the judge?',
    body: (
      <p>
        All three are required: <strong>Funniness ≥ 7 / 10</strong>,{' '}
        <strong>Originality ≥ 5 / 10</strong>, and{' '}
        <strong>Appropriateness: pass</strong>. Miss any one and the joke
        is rejected. The judge knows the classics — a recognised joke
        scores low on originality. The bar is written into the contract,
        not into this page.
      </p>
    ),
  },
  {
    q: 'My joke was APPROVED — why can’t I buy the token yet?',
    body: (
      <p>
        Approval is only step 2 of 3. Launching is a{' '}
        <strong>separate transaction</strong> (about 37 seconds to
        finalize, observed) — anyone can send it, not just the submitter.
        Until the launch transaction lands, the token does not exist yet
        and cannot be bought or sold. Look for the{' '}
        <strong>🚀 Launch token</strong> button on the approved joke card.
      </p>
    ),
  },
  {
    q: 'How does the bonding curve work?',
    body: (
      <>
        <p>
          Price per token at supply S:{' '}
          <code>0.000001 + 0.000000000001 × S GEN</code>. A buy of G GEN
          gets <code>G ÷ price(supply before)</code> tokens. A sell of T
          tokens refunds <code>T × price(supply − T)</code> — the price
          after your burn, slightly less per token than the spot price.
        </p>
        <p>
          There is <strong>no fee</strong> and <strong>no graduation</strong>:
          tokens trade on this same linear curve indefinitely. The reserve
          is all the GEN buyers paid in, minus all the GEN sellers took
          out — it stays in the contract and is exactly what pays the next
          seller.
        </p>
      </>
    ),
  },
  {
    q: 'Does a buy move the price while it executes?',
    body: (
      <p>
        No. A buy of <em>any size</em> executes entirely at the pre-trade
        price — there is no intra-trade slippage. The higher price applies
        to the <em>next</em> buyer, not to your tokens. The trade panel
        shows the price before → after so you can see the move your buy
        causes for everyone after you.
      </p>
    ),
  },
  {
    q: 'Can I always sell all my tokens?',
    body: (
      <>
        <p>
          <strong>Not always — and this is the one thing to know before
          you sell part of a position.</strong> Buys charge the
          pre-trade price for all tokens, so the reserve always lags the
          curve value of the outstanding supply. The first partial seller
          takes more than their share: selling 50,000 of 100,000 $GASLIT
          refunded 0.0525 GEN — more than half the 0.1 GEN reserve — and
          the remaining 50,000 could not be sold at all, because their
          formula refund (0.05 GEN) exceeded the 0.0475 GEN left in the
          reserve. The contract rejected that sell (tested on-chain).
        </p>
        <p>
          Selling <strong>100% at once refunds exactly</strong>. If you
          sell part, the trade panel shows how much of the remainder can
          still be sold and how much would be stranded — sell the rest
          only after a new buyer adds reserve.
        </p>
      </>
    ),
  },
  {
    q: 'How do I get test GEN?',
    body: (
      <>
        <p>
          In <a href={STUDIO_URL} target="_blank" rel="noreferrer">GenLayer Studio</a>,
          open the account selector (top right) and tap the{' '}
          <strong>💧</strong> button — the Studionet faucet is built into
          Studio. Note: testnet-faucet.genlayer.foundation is for the
          Bradbury/Asimov testnets, <strong>not</strong> Studionet.
        </p>
        <p>
          Each write (submit, launch, buy, sell) takes roughly 36–55
          seconds to finalize and costs a small consensus fee
          (~0.00008–0.00013 GEN observed).
        </p>
      </>
    ),
  },
  {
    q: 'Is it safe to paste a private key into the testnet-key box?',
    body: (
      <p>
        Only a <strong>testnet-only wallet</strong> — never a key that
        holds real funds, and never your main wallet. The key is stored in
        your browser&apos;s localStorage and used only to sign Studionet
        transactions from this browser. A browser wallet (Rabby / MetaMask)
        is the safer way to connect; the key box exists for testing
        without one.
      </p>
    ),
  },
  {
    q: 'What data is — and isn’t — on-chain?',
    body: (
      <p>
        On-chain: the joke text, token name/symbol, submitter address,
        scores, verdict, judge&apos;s reason, supply, reserve, and your
        token balance. <strong>Not</strong> stored: submission dates (the
        contract keeps no timestamps), transaction hashes, full trade
        history, or holder lists — those need an event indexer, which does
        not exist for this contract. The detail page shows what is real
        and says so where something is missing.
      </p>
    ),
  },
]

export default function Faq() {
  return (
    <section id="faq" className="panel faq-panel">
      <h2>Frequently asked questions</h2>
      <p className="muted">
        Answers are verified facts from the contract source and from live
        on-chain tests — nothing here is guessed.
      </p>
      <div className="faq-list">
        {ITEMS.map((item) => (
          <details key={item.q} className="faq-item">
            <summary>{item.q}</summary>
            <div className="faq-body">{item.body}</div>
          </details>
        ))}
      </div>
      <p className="muted small faq-links">
        Source code:{' '}
        <a
          href="https://github.com/koplokoplokoplo/jokes-launchpad"
          target="_blank"
          rel="noreferrer"
        >
          github.com/koplokoplokoplo/jokes-launchpad
        </a>
        {' · '}Contract:{' '}
        {CONTRACT_ADDRESS ? (
          <a href={explorerAddress(CONTRACT_ADDRESS)} target="_blank" rel="noreferrer">
            {CONTRACT_ADDRESS}
          </a>
        ) : (
          'not deployed yet'
        )}
        {' · '}
        <a href="https://docs.genlayer.com" target="_blank" rel="noreferrer">
          GenLayer docs
        </a>
      </p>
    </section>
  )
}
