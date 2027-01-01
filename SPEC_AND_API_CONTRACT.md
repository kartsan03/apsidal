# Apsidal: data and API contract

Version 1. This file is the interface between the Python core, the browser client and the Solidity parity tests. Field names below are exact.

## 1. Files

| Path | Schema id | Content |
| :-- | :-- | :-- |
| `data/mainnet_q1_snapshot.json` | `apsidal/q1-snapshot/v1` | Every counted quarter 1 payment, totals, concentration, deadlines |
| `data/rpc_verification_proof.json` | `apsidal/rpc-proof/v1` | Node reads, one-to-one reconciliation, f02 state |
| `data/case_2570_bundle.json` | `apsidal/case-bundle/v1` | Self-contained case for rail 2570 |
| `data/phase2_mechanisms.json` | `apsidal/phase2-mechanisms/v1` | Four share rules, stress scenarios, EVM vectors |

`python3 -m apsidal refresh --out data/` rebuilds all four from live sources at one pinned epoch. It takes about a minute. `--record FILE` also saves the raw responses, and `--fixture FILE` replays them without network access and yields identical files.

## 2. Value rules

- No JSON number is a float. Amounts, shares and FIL values are decimal strings. Epochs, counts, log indexes and basis points are integers.
- `*_base_units`: 10^-6 of the stablecoin (axlUSDC has 6 decimals). `*_atto_usd`: 10^-18 USD. `*_atto`, `*_atto_fil`: attoFIL. `*_e18`: fraction in units of 10^-18.
- Parse amounts with `BigInt` in JavaScript and `uint256` in Solidity.
- Addresses and hashes are lowercase hex with `0x`. Rail ids are strings.
- Times are UTC, `YYYY-MM-DDTHH:MM:SSZ`. Epoch `e` starts at Unix time `1598306400 + 30 * e`.

### Provenance tags

| Tag | Meaning |
| :-- | :-- |
| `rpc_verified` | Read from the RPC node, and equal to the indexer in every compared field |
| `indexer_only` | Reported by the FPV Indexer. The node no longer serves this epoch |
| `archived_historical` | Read from Git history or an explorer, not from pinned node state |
| `scenario_model` | Computed from assumptions. Not an observation |

Payments also carry `explorer_match`: `true` when Filfox event data has the same epoch, rail and four amounts, `false` when it differs, `null` when it was not checked. A payment can be `indexer_only` with `explorer_match: true`.

## 3. Canonical JSON and SHA-256

Every file has a top-level `digest` object: `algorithm`, `canonicalization`, `excludes`, `sha256`.

1. Remove the top-level `digest` member. Nothing else is removed.
2. Serialize the rest: object keys sorted ascending, separators `,` and `:` with no spaces, arrays in order, `true`, `false`, `null`, integers in plain decimal.
3. Strings use JSON short escapes (`\"`, `\\`, `\b`, `\f`, `\n`, `\r`, `\t`) and lowercase `\u00xx` for other control characters. All other characters are written literally. This is what `JSON.stringify` does for a string.
4. Encode as UTF-8. The digest is lowercase hex SHA-256 of those bytes.

Reject floats, integers beyond 2^53-1 and non-ASCII keys. Keys are ASCII, so code point order and JavaScript's default sort agree. Do not rebuild a sorted object and stringify it: JavaScript moves integer-like keys to the front.

```js
export function canonicalJson(value) {
  if (value === null || typeof value === "boolean" || typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value)) throw new TypeError("only safe integers have a canonical form");
    return String(value);
  }
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const members = Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`);
  return `{${members.join(",")}}`;
}
```

Test vectors:

| Value | SHA-256 |
| :-- | :-- |
| `{}` | `44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a` |
| `{"b":[1,true,null],"a":"é","A":{"10":-2,"9":0}}` | `d22d5fe6f0dec077f9b03d0d10c0365c4665646e2bfaa4fe664818f439ab452c` |
| `data/case_2570_bundle.json` without `digest` | the file's own `/digest/sha256` |

`tests/canonical_ref.mjs` is a runnable reference. The test suite checks that it reproduces the digests of all four files.

A digest shows that a file has not changed since it was sealed. Anyone can edit and reseal a file, so a digest alone says nothing about the chain.

## 4. `data/mainnet_q1_snapshot.json`

| Field | Content |
| :-- | :-- |
| `captured_at`, `head_epoch`, `finalized_epoch`, `pinned_tipset` | Capture time and chain position. `pinned_tipset` has `height`, `cids`, `timestamp` |
| `quarter` | `q`, `start_epoch`, `end_epoch_exclusive`, `completed` |
| `range` | `from_epoch`, `to_epoch` (inclusive), `to_utc` |
| `milestones[]` | `id`, `epoch`, `utc`, `note`. Ids: `quarter_start`, `late_registration_cutoff`, `quarter_end`, `posting_close`, `finalization` |
| `indexer` | Raw answers: `status`, `quarters`, `parameters`, `volume`, `service_orchestrators`, `gate_target`, `postings`. Decimals are kept as strings |
| `summary` | `payment_count`, `gross_base_units`, `net_payee_base_units`, `operator_commission_base_units`, `network_fee_base_units`, `gross_atto_usd`, `indexer_volume_atto_usd`, `matches_indexer_volume`, `tokens`, `token_decimals`, `rail_count` |
| `concentration` | `top_payer`, `top_payer_gross_base_units`, `top_payer_share_e18`, `payer_equals_operator_rail_ids`, `payer_equals_operator_count`, `payer_equals_operator_gross_base_units`, `payer_equals_operator_share_e18`, `note` |
| `rails[]` | `rail_id`, `payment_count`, `gross_base_units`, `network_fee_base_units`, `volume_share_e18`, `first_epoch`, `last_epoch`, `payer`, `operator`, `payee`, `token`, `token_symbol`, `payer_equals_operator`. Largest first |
| `payers[]` | The same totals per payer, plus `rail_ids` |
| `what_if` | `baseline`, `drop_top_payer`, `drop_self_overlap_rails`, `drop_rail_2570` |
| `payments[]` | `tx_hash`, `log_index`, `epoch`, `rail_id`, `payer`, `payee`, `operator`, `token`, `token_symbol`, `token_decimals`, `gross_base_units`, `net_payee_base_units`, `operator_commission_base_units`, `network_fee_base_units`, `orchestrator`, `payer_equals_operator`, `status`, `explorer_match` |

Each `what_if` entry has `excludes` (`payers` or `rails`), `payment_count`, `excluded_count`, `gross_base_units`, `excluded_gross_base_units`, `network_fee_base_units`, `q2_gate_target_base_units`, `would_meet_q2_gate`, `margin_to_gate_base_units`. A client recomputes any other exclusion by filtering `payments[]` and comparing the sum with `3500000000`. The comparison is `>=`.

The first gate check happens after quarter 2. `would_meet_q2_gate` applies that target to quarter 1 volume for illustration.

`payer_equals_operator` compares two addresses. It does not establish common ownership or intent. Public text should say "single-payer concentration" and "payer == operator address overlap".

## 5. `data/rpc_verification_proof.json`

| Field | Content |
| :-- | :-- |
| `pinned_epoch`, `pinned_tipset`, `head_epoch`, `finalized_epoch`, `chain_id_from_rpc` | Position of every state read |
| `contracts`, `event_topics`, `selectors` | Addresses and ABI constants used |
| `method`, `limits[]` | What the comparison does and does not show |
| `window_24h` | Latest 2,880 epochs. Also holds `payments[]`, the decoded events on counted rails |
| `retained_window` | The same comparison over all history the node still serves |
| `quarter_coverage` | `payment_count`, `rpc_verified_count`, `rpc_verified_gross_base_units`, `rpc_verified_volume_share_e18`, `explorer_matched_count`, `explorer_matched_gross_base_units`, `confirmed_by_second_source_count`, `confirmed_by_second_source_gross_base_units`, `unmatched_count` |
| `rails[]` | `rail_id`, `get_rail`, `binding_of`, `payer_equals_operator`. Calls keep `to`, `data`, `epoch` and raw `result` |
| `sample_receipts[]` | Raw `topics` and `data` of selected payments, `receipt_available`, `matches_log_query` |
| `explorer_cross_checks[]` | `key`, `match`, `message_cid`, `explorer_log_index`, `topics`, `data` |
| `f02` | `from` and `to` states with decoded `streams[]`, and `delta` |

Both windows have `from_epoch`, `to_epoch`, `epoch_count`, `windows[]` (`from_epoch`, `to_epoch`, `available`, `events`), `unavailable_epochs`, `indexer_payments_in_unavailable_epochs`, `rpc_events_all_rails`, `rails_seen`, `rpc_events_on_counted_rails`, `rpc_events_on_unreadable_rails`, `indexer_count`, `rpc_count`, `matched_count`, `mismatched_count`, `mismatched[]`, `indexer_only[]`, `rpc_only[]`, `matched_gross_base_units`, `matched_network_fee_base_units`.

Method: `eth_getLogs` reads both payment events for the whole Pay contract in ranges of at most 320 epochs, with no rail filter. Every rail found is classified with `getRail` and `bindingOf`. A rail counts when its token is admitted and its pair is bound. The counted set is then compared with the indexer by `tx_hash:log_index`, epoch, rail and four amounts. A payment that the indexer missed in this window would appear in `rpc_only`.

Each `f02` state has `streams[]` with `id`, `kind`, `weight_record`, `weight_e18_at_epoch`, `writer`, `shares[]`. Stream 1 is consensus and stream 2 is service. `streams_root_cbor_hex` holds the raw bytes.

### Historical log checks

On January 1, 2027 the pinned GLIF window covered 6,642,082 through 6,682,346 with 640 unavailable epochs. GLIF, dRPC, Ankr and Zondax returned errors or null for the Q1 start block at 6,470,280. All four failed the October 22 log query at 6,479,538 and returned null receipts. These probes establish gaps. Exact cutoffs vary by endpoint and method.

`apsidal.archive_logs.read_logs(transport, first, last, topic)` queries [Blockscout getLogs](https://filecoin.blockscout.com/api?module=logs&action=getLogs&fromBlock=6479538&toBlock=6479538&address=0x23b1e018f08bb982348b15a86ee926eebf7f4daa&topic0=0x14e2efd598f2db6bfe762fcf9a830ffdfcba170d263d4a4956f36176ba82d3f3) by contract and topic, inclusive, without a rail filter. It splits responses of 1,000 rows or more. A saturated single epoch, failed read, duplicate key or invalid record stops the scan. Use the same `fetcher.Transport` for live reads and offline recordings.

- `decode_log(record)` checks the emitter, topics, ABI length and log position. It reuses the RPC decoder for `RailSettled` and `RailOneTimePaymentProcessed`. Rail IDs and amounts are decimal strings. `BindingDeclared` returns the indexed payer, operator and orchestrator.
- `reconcile_payments(listed, decoded)` compares the same scope by key, epoch, rail and four amounts. Differences use `blockscout_only`, `indexer_only` and `mismatched`. Apply eligibility rules before comparing raw contract events with counted volume.

The January check found 1,222 settlements and 6,521 one-time payments across 691 rails in 6,470,280 through 6,485,000. Rail 2570 matched at log index 2. A separate SRA query through 6,682,346 returned three declarations. Blockscout is a hosted third-party indexer independent of the FIDL feed and Filfox. These checks leave the pinned proof and its RPC counts unchanged.

M1 requires replay of bindings and payments in execution order against validated history. Use [Forest lite snapshots and matching diffs](https://docs.forest.chainsafe.io/guides/advanced/archival_snapshots/) or an archival RPC with tested coverage. The January 1 [bootstrap snapshot](https://forest-archive.chainsafe.dev/latest/mainnet/) was 85.4 GB compressed. The October base at 6,450,000 and ten diffs through 6,480,000 answered HTTP HEAD. File availability alone cannot establish event completeness. Record any gaps and distinguish provider answers from locally validated replay.

## 6. `data/case_2570_bundle.json`

| Field | Content |
| :-- | :-- |
| `roles` | `payer`, `operator`, `payee`, `token` |
| `onchain_proof.get_rail` | Raw `getRail(2570)` call and result |
| `onchain_proof.binding_of[]` | `bindingOf(payer, operator)` and `bindingOf(payer, payee)`. `second_argument_role` says which. The zero address means unbound |
| `declarations[]` | `ref`, `commit`, `commit_time`, `path`, `url`, `git_blob_sha1`, `sha256`, `declared_payer`, `declared_operator`, `matches_onchain_operator`, `registry_page`, `status` |
| `correction` | Pull request that changed `main` |
| `binding_event` | `BindingDeclared` event: `tx_hash`, `epoch`, `utc`, `topics`, `orchestrator` |
| `payments[]` | All payments on the rail, in chain order, with `before_binding` |
| `payment_index[]` | `key` (`tx_hash:log_index`) and `sha256` of each payment's canonical JSON |
| `totals` | `payment_count`, `gross_base_units`, `network_fee_base_units`, and `before_binding_*` / `after_binding_*` counts and sums |
| `quarter_rail_totals[]` | `rail_id`, `payment_count`, `gross_base_units` for every counted rail |
| `scenarios` | `full_q1`, `post_binding_only`, `exclude_rail_2570` |
| `objection_markdown` | Issue text for runbook section 4.4 |

`full_q1` is the normative reading. FIP-0118 section 2.2 lets a registration made before the cutoff cover the pair's unbound past in the same quarter. The other two readings size common mistakes and are tagged `scenario_model`.

### Verification order

`verify_receipt_bundle(bundle)` stops at the first difference. A client that follows this order reports the same `first_mismatch.path`.

1. `/schema`.
2. Decode the raw `getRail` result: 12 words, in the order token, payer, payee, operator, validator, then rates and settings. Compare `/roles/payer`, `/roles/operator`, `/roles/payee`, `/roles/token`, in that order.
3. For each `/onchain_proof/binding_of/{i}`: `operator` equals the on-chain address of `second_argument_role`, then `bound_to` equals the last 20 bytes of `result`.
4. `/binding_event/topics`: topics 1 to 3 are payer, operator and orchestrator.
5. `/declarations/{i}/matches_onchain_operator` agrees with its address.
6. Walk `payments[]` and `payment_index[]` together. The first differing key is reported at `/payments/{i}`, with the listed key in `expected` and the found key in `actual`.
7. For each payment: `payer`, `operator`, `payee`, then `gross_base_units` = net + commission + fee, then `before_binding`, then the row digest at `/payments/{i}`.
8. `/totals/*` in the field order `payment_count`, `gross_base_units`, `network_fee_base_units`, `before_binding_count`, `before_binding_gross_base_units`, `after_binding_count`, `after_binding_gross_base_units`.
9. `/quarter_rail_totals/{i}/gross_base_units` for rail 2570, then the three `/scenarios/*/gross_base_units`.
10. `/objection_markdown` equals the text rendered from the bundle. A client without the renderer may skip this step, because step 11 also covers the text.
11. `/digest/sha256`.

Report:

```json
{
  "ok": false,
  "digest_match": false,
  "computed_sha256": "hex",
  "claimed_sha256": "hex or null",
  "first_mismatch": {"path": "/roles/operator", "expected": "0x...", "actual": "0x...", "reason": "text"},
  "role_checks": [{"check": "text", "ok": true, "expected": "0x...", "actual": "0x..."}],
  "coverage_stats": {"payments": 11, "explorer_matched": 11, "by_status": {}},
  "recomputed_totals": null
}
```

`role_checks` rows with `informational: true` compare published declarations with the chain. `launch` is expected to show `ok: false` there while the bundle itself passes. `recomputed_totals` is `null` when verification stops before step 9 ends.

| Preset | Edit | First mismatch |
| :-- | :-- | :-- |
| Role swap | `roles.operator = roles.payee` | `/roles/operator` |
| Missing payment | remove `payments[i]` | `/payments/{i}` |
| Changed amount | edit `gross_base_units` only | `/payments/{i}/gross_base_units` |
| Changed amount, parts adjusted | edit gross and net together | `/payments/{i}` |
| Old digest | edit a field with no other check | `/digest/sha256` |

## 7. `data/phase2_mechanisms.json`

Top level: `mechanism_ids`, `parameters`, `units`, `payout_model`, `real_q1`, `stress`, `evm_test_vectors`, `limits`.

### Rules

All rules turn volume into a score per orchestrator, then use the same split. Division rounds down.

| Id | Score |
| :-- | :-- |
| `raw_fpv` | Sum of current volume |
| `retention_capped_fpv` | Sum over pairs of `min(current, previous)`, plus `min(sum of the rest, newcomer_cap)` per orchestrator |
| `concave_payer_cap` | Per payer: overlap volume without accepted evidence counts at `overlap_credit_bps`, then `min(v, payer_cap)`. Score is the sum of `isqrt(v * 10^12)` |
| `bonded_quorum_hybrid` | Sum of `min(current, network_fee * fee_multiple)`, with overlap volume excluded until evidence is accepted. Needs `min_bond` and identical reports from `quorum` of three evaluators |

"Overlap" means payer == operator. Bonds in the simulator are in USD base units. EVM vectors use 10^18 units.

### Result object

`status` (`computed`, `held_zero_volume`, `held_no_quorum`), `credited_base_units[]`, `credited_total_base_units`, `scores[]`, `shares_e18[]`, `bumped_indexes[]`, `payouts_atto_fil[]`, `dust_burned_atto_fil`. Arrays follow the scenario's `orchestrators[]`. When `status` starts with `held_`, shares equal the previous map. Compare scores only inside one rule.

Payout: `pool = floor(weight * minted_per_epoch / 10^18) * epochs`, then `floor(share * pool / 10^18)` for each recipient. The remainder is burned. The mint rate is a measured 24-hour mean held constant, so payouts are `scenario_model`.

### `real_q1`

`scenarios` has the four `what_if` names from section 4. Each adds `orchestrators` and `mechanisms`, and each result adds `credited_would_meet_q2_gate`. One orchestrator is admitted, so its share is 100% under every rule and only credited volume changes. `operator_counterfactual` treats each operator address as a separate orchestrator to show how the rules differ on real payments. It is a model.

### `stress`

Ids: `S1_healthy_3_orch`, `S2_single_whale_capture`, `S3_self_payment_wash`, `S4_sybil_address_split`, `S5_delayed_indexer_omission_days_1_to_90`, `S6_honest_newcomer_ramp`. All participants are synthetic. Each has `title`, `orchestrators`, `previous_shares_e18`, `flows[]`, `mechanisms`, `notes[]`.

- S3 and S4 results add `economics`: `added_volume_fee_base_units`, `marginal_reward_atto_fil`, `breakeven_micro_usd_per_fil`, `cost_to_reward_ratio_e18_at_1_usd_per_fil`. Above the breakeven FIL price, the extra reward exceeds the fee. `null` means the added volume earned nothing. To get the ratio at another price, divide by that price in USD.
- S4 adds `address_split_sweep[]`: `addresses`, `alpha_share_e18`, `breakeven_micro_usd_per_fil` by rule.
- S5 adds `days[]` for days 1 to 90 with `hold_misallocated_atto_fil`, `bounded_hold_misallocated_atto_fil`, `immediate_misallocated_atto_fil`, plus `breakeven_day`, `bounded_hold_breakeven_day`, `max_hold_days`, `breakeven_sensitivity[]`, `hybrid_without_quorum`, `truth_shares_e18`, `incomplete_shares_e18`. A breakeven day is the first day on which holding misallocates at least as much as immediate use of incomplete data. `null` means it is not reached by day 90.
- S6 adds `newcomer_ramp[]` for three quarters.

## 8. `evm_test_vectors`

Ten vectors. All integers are decimal strings except `quorum` and the indexes.

| Field | Meaning |
| :-- | :-- |
| `id`, `purpose` | Name and reason |
| `volumes[]` | Input in registry order, 10^-18 USD |
| `bonds[]`, `min_bond` | Orchestrator bonds. Eligible when `bond >= min_bond` |
| `evaluator_reports[3][]`, `quorum` | Volume vector from each evaluator |
| `previous_shares[]` | Map in force before the call |
| `expected_quorum_volumes[]` | Vector reported identically by at least `quorum` evaluators, or `null` |
| `expected_effective_volumes[]` | The same vector with ineligible entries set to 0, or `null` |
| `expected_status` | `computed`, `held_zero_volume`, `held_no_quorum` |
| `expected_shares[]` | Final shares. Equal to `previous_shares` when held |
| `expected_remainders[]` | `volume * 10^18 mod total`, or `null` when held |
| `expected_tie_break_winners[]` | Indexes that received one extra unit, in award order |
| `expected_share_sum` | Always `1000000000000000000` |

Steps:

1. Find the vector with at least `quorum` identical reports. None: return `previous_shares`.
2. Set entries with `bond < min_bond` to 0.
3. `total = sum`. If it is 0, return `previous_shares`.
4. `share[i] = floor(v[i] * 10^18 / total)` and `remainder[i] = v[i] * 10^18 mod total`.
5. `spare = 10^18 - sum(share)`. Sort indexes by remainder descending, then index ascending. The first `spare` indexes get one unit each.

To test a pure `computeShares(uint256[])`, pass `expected_effective_volumes` for vectors with `expected_status == "computed"`. Steps 3 to 5 match `_computeShares` in `ServiceRewardsActor.sol`. A volume above `(2^256 - 1) / 10^18` must revert, and the Python code raises `OverflowError`. `V10` sits on that boundary. The deployed contract omits zero shares when it writes the map to f02, while these vectors keep them in place.

## 9. HTTP API

`python3 -m apsidal serve --data data/ --port 8080 [--static DIR] [--host 127.0.0.1]`

| Request | Answer |
| :-- | :-- |
| `GET /api/v1/health` | `{"ok": true, "version": "..."}` |
| `GET /api/v1/q/1` | `mainnet_q1_snapshot.json` |
| `GET /api/v1/rpc-proof` | `rpc_verification_proof.json` |
| `GET /api/v1/cases/2570` | `case_2570_bundle.json` |
| `GET /api/v1/mechanisms` | `phase2_mechanisms.json` |
| `POST /api/v1/verify` | Body: a bundle, at most 5 MiB. Answer: the report from section 6, status 200 even when `ok` is false |

Errors are `{"error": "code"}` with status 400, 404, 411, 413 or 503. Other paths serve files under `--static`. The API is read-only, stores nothing and sends no CORS header.

## 10. Command line

| Command | Exit code |
| :-- | :-- |
| `python3 -m apsidal refresh --out data/` | 0, or 2 when a source fails. Files are replaced only after every fetch succeeds |
| `python3 -m apsidal verify --bundle data/case_2570_bundle.json` | 0 verified, 1 mismatch, 2 unreadable |
| `python3 -m apsidal simulate --out data/phase2_mechanisms.json` | 0 |
| `python3 -m apsidal dispute --bundle data/case_2570_bundle.json --out apsidal_dispute_2570.md` | 0, or 1 when the bundle does not verify |

Tests: `python3 -W error -m unittest discover -s tests -v`. Python 3.10 or later, standard library only. The JavaScript parity test needs Node and is skipped without it.

## 11. Browser files

The web client writes these files locally. Nothing is uploaded. `<rail>` is the rail ID.

| File | Content |
| :-- | :-- |
| `apsidal_bundle_2570.json` | The case bundle from section 6, unchanged |
| `apsidal_bundle_<rail>.json` | `apsidal/live-rail/v1`: `rail_id`, `chain_id`, `epoch`, `captured_at`, `rpc_endpoint`, `roles_source`, `roles`, `terms`, `token`, `payer_equals_operator`, `onchain_proof`, `digest` |
| `apsidal_dispute_<rail>.md` | Objection text for that rail |
| `apsidal_bundle_<rail>_signed.json` | `apsidal/signed-objection/v1`: `document`, `objection_markdown`, `signature`. The inner document keeps its own digest |
| `apsidal_dispute_<rail>_signed.md` | Objection text followed by the signer and signature |
| `apsidal_receipt_verification.json` | The report from section 6, plus `signature` checks for a signed file |
| `apsidal_q1_live_ledger.json` | `apsidal/q1-live/v1`: the pinned payments plus newer indexer rows with `status` `indexer_live` |

The wallet can sign on any connected EVM chain. The rail chain stays 314. The EIP-191 `personal_sign` parameters are the hex-encoded UTF-8 message followed by the account. Recovery accepts 65-byte signatures with low `s` and `v` in {0, 1, 27, 28}. Lines are joined with `\n` and there is no trailing newline.

```text
Apsidal Objection Attestation

Rail: 2570
Rail chain ID: 314
Read at epoch: <epoch>
Bundle SHA-256: <digest of the document>
Objection SHA-256: <SHA-256 of the unsigned Markdown>
Signer: <lowercase address>
Wallet chain ID: <chain ID>
Signed at: <UTC time>

Off-chain signature. No transaction and no gas.
```

Verification rebuilds the text, recovers the signer with secp256k1 and compares it with `signature.signer`. A valid signature shows who signed the text. It does not make the text true.

## 12. Limits

- The pinned refresh checks older listed payments against Filfox. The separate Blockscout sample can reveal additional events within its ranges. Neither establishes full-quarter coverage.
- Rails are classified by the binding at the pinned epoch, not by a replay of every registry event.
- RPC answers are trusted as served. No inclusion proof is checked.
- Address data cannot show who controls an address. No rule here detects a payer and operator that use two unrelated addresses.
- Mechanism parameters are proposals for comparison.
