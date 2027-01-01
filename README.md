# Apsidal

Check a Filecoin service reward calculation down to the payment that changed it. Apsidal reads Filecoin Pay and the Service Rewards Actor (SRA) on mainnet, compares the payer, operator and payee of a rail with what was published, and prepares a dispute you can sign.

## Open the explorer

You need Python 3.10 or later. From the repository root, run

```sh
python3 -m apsidal serve --data data --static web --port 8080
```

Open [the inspector](http://127.0.0.1:8080/#/inspector). It starts with rail 2570. The archived `launch` report lists the payee as operator, while the corrected `main` report agrees with the chain. Joining on the wrong address would leave 23,511.987615 axlUSDC out of the Q1 total.

- **Any rail.** Enter a rail ID or an address. The browser asks GLIF RPC for the roles and the SRA binding, and uses a public fallback node if GLIF fails.
- **Live ledger.** The page opens on a SHA-256 verified Q1 baseline and then syncs with mainnet by itself, adding newer payments. If no live source answers, the baseline stays open. **Q1 baseline** returns to the pinned epoch at any time. **Hide top payer** cuts the baseline total from 104,226.533723 to 1,241.279774 axlUSDC.
- **Offline.** Open `/?offline=1` to work only from the bundled files. Nothing is sent in that mode unless you press **Refresh live**.
- **Wallet signature.** Connect a browser wallet and sign an EIP-191 message on any EVM chain. Switching to Filecoin 314 is optional. The browser recovers the signer and shows whether it matches. The app has no transaction call and submits nothing.
- **Files.** Export `apsidal_dispute_2570.md` and `apsidal_bundle_2570.json`, or the same pair for another rail. **Verify** checks a bundle and saves `apsidal_receipt_verification.json`.

All paths in `web/` are relative, so the folder works on a domain root or under a subpath. Single-payer concentration and `payer == operator` address overlap say nothing about ownership or intent.

## Check the evidence offline

```sh
python3 -m apsidal verify --bundle data/case_2570_bundle.json
python3 -m apsidal dispute --bundle data/case_2570_bundle.json --out apsidal_dispute_2570.md
python3 -m apsidal simulate --data data --out replay.json
python3 -B scripts/check_evidence.py
```

At mainnet epoch 6,682,346 on 1 January 2027, GLIF logs matched 847 of 949 listed events. Filfox matched the other 102. GLIF's retained scan began at 6,642,082 and had 640 unreadable epochs. GLIF, dRPC, Ankr and Zondax could not return the Q1 start block (6,470,280) or the October 22 log and receipt (6,479,538).

### Checking older events

1. **Discover events across all rails.** [Filecoin Blockscout](https://filecoin.blockscout.com/) returned the October 22 settlement for rail 2570 and all three SRA declarations through the pinned epoch. Splitting a capped query starting at Q1 found 1,222 settlements where a single response showed 1,000. Blockscout is a hosted indexer separate from FIDL and Filfox.
2. **Replay the quarter for M1.** Check the history on a local [Forest archive](https://docs.forest.chainsafe.io/guides/advanced/archival_snapshots/) using dated base snapshots and diffs. An archival RPC can supply a second read. The 85.4 GB January snapshot alone cannot replay October. Full coverage remains unverified.

Run `python3 -B -m unittest discover -s tests -p test_archive_logs.py` for the recorded examples. See the [archive reader and limits](SPEC_AND_API_CONTRACT.md#historical-log-checks).

For newer data, run `python3 -m apsidal refresh --out fresh`, then restart the server with `--data fresh` and open `/?source=api`. Keep `data/` to reproduce the published numbers.

## Run the coordinator locally

Use Node.js 22.23 or later.

```sh
npm install --ignore-scripts --no-audit --no-fund
node scripts/compile_sol.mjs
node --test tests_evm/coordinator.test.mjs
node scripts/receipt_tree.mjs > witness.json
```

Solidity 0.8.33 writes the ABI and bytecode under `artifacts/`. The suite deploys in a local EthereumJS VM, checks every Python vector with zero wei difference and runs 256 seeded pairs of inputs. The witness holds one receipt path through the 949-row tree.

The [Phase 2 specification](spec/RFP4_PHASE2_SPECIFICATION.md) describes the two-of-three vote and bonded challenges. The tests use a fixture for finalized receipts. The coordinator has no mainnet payout authority.

[Apache-2.0](LICENSE)
