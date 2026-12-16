#!/usr/bin/env python3
"""Sign a legacy (type-0, EIP-155) GenLayer consensus tx with the aa agent
EVM wallet (0xca784a21cd131c46B2029315FEe32183D75b6ba8). Same pattern as
sign_legacy_tx.py (burner wallet); only the vault id differs. Reads a JSON
tx request on stdin, signs with the vault key (never extracted), prints
{"raw": "0x..."} on stdout.
"""
import json
import sys

sys.path.insert(0, "/home/hatch/workspace/airdrop-agent")
from aa import vault


def to_int(v):
    if isinstance(v, int):
        return v
    if isinstance(v, str):
        return int(v, 16) if v.startswith(("0x", "0X")) else int(v)
    return int(v)


def main():
    req = json.load(sys.stdin)
    acct = vault.load_evm("id-ly8iqw-evm-agent")
    tx = {
        "nonce": to_int(req["nonce"]),
        "gasPrice": to_int(req.get("gasPrice", 0)),
        "gas": to_int(req.get("gas", 500000)),
        "to": req["to"],
        "value": to_int(req.get("value", 0)),
        "data": req.get("data", "0x"),
        "chainId": to_int(req["chainId"]),
    }
    signed = acct.sign_transaction(tx)
    raw = signed.raw_transaction if hasattr(signed, "raw_transaction") else signed.rawTransaction
    print(json.dumps({"raw": "0x" + raw.hex()}))


if __name__ == "__main__":
    main()
