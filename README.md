# Jokes Launchpad 😂

Meme tokens that passed an on-chain funny-check. Submit a joke, an LLM judge
running inside a GenLayer Intelligent Contract scores it for funniness,
originality, and appropriateness — in the same transaction. Only APPROVED
jokes can launch a token, and launched tokens trade on a bonding curve.

- **Frontend:** https://jokeslaunch.vercel.app
- **Chain:** GenLayer Studionet (chain id 61999, RPC https://studio.genlayer.com/api)
- **Explorer:** https://explorer-studio.genlayer.com

## How it works

1. **Joke** — you submit joke text + token name/symbol (`submit_joke`).
2. **Judge** — the contract's LLM call scores it 0–10 and returns a verdict
   (`APPROVED` / `REJECTED`) + reason, read back from `get_joke`.
3. **Launch** — APPROVED jokes launch a token (`launch_token`); anyone can
   buy/sell on the curve (`buy` / `sell`, `get_token`, `get_balance`).

## Contract interface

The frontend builds against exactly this interface (see `contract/`):

| Method | Args | Returns |
| --- | --- | --- |
| `submit_joke` | `joke_text: string, token_name: string, token_symbol: string` | `int` — joke id |
| `get_joke` | `joke_id: int` | dict — text, name, symbol, funniness 0–10, originality 0–10, appropriateness, verdict, reason, launched, supply, price |
| `get_jokes` | — | list of joke dicts (fallback: `get_joke_count()` + `get_joke(i)`) |
| `launch_token` | `joke_id: int` | — (only APPROVED + not launched) |
| `buy` | `joke_id: int, gen_amount: int` | — (sends GEN value, credits tokens) |
| `sell` | `joke_id: int, token_amount: int` | — (burns tokens, returns GEN) |
| `get_token` | `joke_id: int` | dict — price, supply, reserve, launched |
| `get_balance` | `user: address, joke_id: int` | `int` |

Amounts are 18-decimal units: GEN amounts in wei, token amounts in token
base units. Quote previews are computed from the live curve price and are
labelled estimates — the exact credited amount is read back after the tx
confirms. GenLayer writes carry exact amounts; there is no slippage setting.

## Frontend

`frontend/` — React + Vite + TypeScript + `genlayer-js` 2.2.0.

```bash
cd frontend
npm install
npm run dev      # local dev
npm run build    # production build (tsc + vite)
```

### Config

One-line change: set the deployed contract address in
`frontend/.env` (or the Vercel project env vars):

```bash
VITE_CONTRACT_ADDRESS=0x...
VITE_CHAIN_ID=61999
```

Until the address is set the app runs in "contract pending" mode: the board
shows an honest empty state and the submit/trade buttons stay disabled. No
fake scores or prices are ever shown.

### Wallet

Two modes, both sign with the user's own wallet — the app holds no keys:

1. **Browser wallet (preferred):** MetaMask / Rabby via EIP-6963 discovery,
   switched to Studionet (chain 61999) on connect. `genlayer-js` signs
   through the wallet provider (`createClient({ chain: studionet, account,
   provider })`).
2. **Local testnet key (fallback):** the user pastes their OWN Studionet
   testnet private key. It is stored ONLY in the browser's localStorage,
   never sent anywhere except as transaction signatures to the Studionet
   RPC, and can be wiped with one click (Disconnect + forget key). Testnet
   only — never a mainnet key. No key is embedded in the shipped code.

Get test GEN in [GenLayer Studio](https://studio.genlayer.com).

### Transaction lifecycle

Every write estimates consensus fees first
(`estimateTransactionFeesForWrite`, falling back to
`estimateTransactionFees({ numOfInitialValidators: 3 })` — a zero fee
reverts with `FeeValueMustBeNonZero`), then shows the full lifecycle:
submitted → waiting for validators → finalized → reading back on-chain
state (polls until the state actually changes — GenLayer reads can lag the
receipt while validators finalize) → confirmed, with an explorer link at
every step. Errors are one plain-English line, raw error inside Details.

## Contract

`contract/` — the GenLayer Intelligent Contract (Python, GenVM). Deployed
address is wired into the frontend via `VITE_CONTRACT_ADDRESS`.

## Deploy

Frontend deploys to Vercel from this repo (`jokes-launchpad` project,
domain `jokeslaunch.vercel.app`). See `frontend/.env.example`.
