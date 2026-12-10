# Contract

The GenLayer Intelligent Contract for the Jokes Launchpad lives here. It is
written + deployed by the contract track; the frontend in `../frontend/`
builds against the interface documented in the repo README.

Interface summary:

- `submit_joke(joke_text: string, token_name: string, token_symbol: string) -> int`
- `get_joke(joke_id: int) -> dict`
- `get_jokes() -> list` (or `get_joke_count()` + `get_joke(i)`)
- `launch_token(joke_id: int)`
- `buy(joke_id: int, gen_amount: int)`
- `sell(joke_id: int, token_amount: int)`
- `get_token(joke_id: int) -> dict`
- `get_balance(user: address, joke_id: int) -> int`

Chain: GenLayer Studionet, chain id 61999, RPC https://studio.genlayer.com/api.

Once deployed, put the address in `frontend/.env` as
`VITE_CONTRACT_ADDRESS` (and the Vercel project env vars) — that is the only
wiring step.
