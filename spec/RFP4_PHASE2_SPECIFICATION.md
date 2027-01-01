# Apsidal | Permissionless Orchestrators in the Service Rewards Actor

**Phase 2 design for [Filecoin R&D RFP 4](https://www.filpgf.io/rnd/#rfp-4)**  
Draft 1.0, 1 January 2027. Apache-2.0. Research and shadow execution only.

## 1. Decision and scope

Run the bonded quorum rule in parallel with Phase 1 for Q2. **Keep the current writer and payouts.** A synthetic payer can recover the full raw-volume advantage of a self-payment by using a different address. Two reports from independent histories help with omissions. They cannot establish who owns either address. Section 5 gives a price and volume bound for deciding whether the fee constraint is strong enough.

[Final FIP-0118](https://github.com/filecoin-project/FIPs/blob/master/FIPS/fip-0118.md) plans open admission with standardized attribution. Changing the share metric, replacing discretionary scoring and separating credited score from the volume gate need a new FIP. This draft uses MUST for requirements of the proposed design. The [reference coordinator](../contracts/PermissionlessSRACoordinator.sol) implements the registry, report agreement, evidence comparison and integer settlement. Panel selection, service metadata, independent chain authentication and the f02 adapter remain proposals.

## 2. Q1 mainnet baseline

### 2.1 Measurement boundary

Filecoin chain 314. The capture began at 2027-01-01 04:31:14 UTC. Head was 6,682,381 and finalized height was 6,682,366. The slowest indexed contract reached **6,682,346** (04:13:00 UTC). The measurement stops there, inclusively. The pin is the minimum of finalized height minus one, the slowest indexed height and the last Q1 epoch. The snapshot and proof carry the same ordered six tipset CIDs.

| Q1 boundary | First epoch of new phase | UTC |
|---|---:|---|
| Measurement begins | 6,470,280 | 2026-10-19 13:00 |
| Ordinary new bindings start counting only in Q2 | 6,713,094 | 2027-01-11 20:27 |
| Q1 ends, posting opens | 6,733,254 | 2027-01-18 20:27 |
| Verification opens | 6,741,894 | 2027-01-21 20:27 |
| Values bind, share submission becomes possible | 6,762,054 | 2027-01-28 20:27 |

The [FPV Indexer](https://fpvindexer.fidl.tech/) listed 949 counted records on five rails for one admitted orchestrator. Gross was **104,226.533723 axlUSDC** including 521.133114 in network fees. Payees received 103,705.400609 and operator commission was zero. The integer sum matches the indexed volume of 104226533723000000000000 atto-USD. Q1 was still open. No posted total was due.

| Rail | Records | Gross axlUSDC | Payer equals operator |
|---:|---:|---:|---|
| 3572 | 3 | 79,278.743720 | Yes |
| 2570 | 11 | 23,511.987615 | No |
| 3580 | 844 | 1,232.629970 | No |
| 3546 | 1 | 194.522614 | Yes |
| 3559 | 90 | 8.649804 | No |

Single-payer concentration was 102,985.253949 (98.80906%) across 15 records. The four records with `payer == operator` address overlap totaled 79,473.266334 (76.25051%). These are address comparisons. Neither ownership nor intent follows from them.

Excluding the top payer leaves 1,241.279774. Excluding the overlap rails instead leaves 24,753.267389. Only the first sensitivity falls below 3,500 USD. **The first actual gate follows Q2.** Neither exclusion changes Q1 accounting. A single positive recipient gets the full map under every rule tested.

### 2.2 Independent reads and remaining gaps

The verifier queried [GLIF](https://api.node.glif.io/rpc/v1) for both `RailSettled` and `RailOneTimePaymentProcessed` on Pay, without a rail filter, in spans of at most 320 epochs. It decoded `getRail`, using the epoch before a rail's last event when its final state was unreadable. It checked the admitted token set and `bindingOf(payer, operator)` at the pin. It joined by transaction hash and log index and compared epoch, rail, gross, net, commission and fee.

| Inclusive range | All Pay events read | Counted matches | Mismatches | Gross matched | Missing epochs |
|---|---:|---:|---:|---:|---:|
| 6,679,467 to 6,682,346 | 1,316 | 92 of 92 | 0 | 213.717795 | 0 |
| 6,642,082 to 6,682,346 | 29,204 | 847 of 847 | 0 | 58,460.259316 | 640 |

The first row is inside the second. The retained scan saw 781 rails. Neither side had extra counted records in readable ranges. Two gaps cover 6,648,802 to 6,649,121 and 6,653,922 to 6,654,241. The indexer lists no counted rows there. The node still served seven of nine sampled receipts, and all seven match their logs.

RPC covers 56.08961% of gross. [Filfox](https://filfox.info/) matched 105 listed events, three also verified by RPC. The union covers 847 + 102 = 949 listed events. Explorer lookups cannot discover an event absent from the list. Pruned history, pinned binding classification and reliance on served responses preclude a full-quarter completeness or inclusion claim.

The f02 comparison reads state at **tipsets 6,679,467 and 6,682,347**, bracketing the 2,880 measured epochs. The reward state at the first tipset reports epoch 6,679,466. Minted reward grew by 55,078.636638475495078270 FIL. At the second read stream 2 had weight 90320906249296682 in units of 10^-18, writer `f03835939` and one recipient `f03825491` at 10^18. Section 5 uses a different, fixed post-bootstrap weight.

### 2.3 Rail 2570 as a regression case

The archived [launch declaration](https://github.com/filecoin-project/Solstice-Governance/blob/14fa0a7716d72b1fafdbb2562be9394bf01430b2/docs/quarterly-reports/FIL%20GTM%20Activation%20Report.md) names the payee as operator. The [main revision](https://github.com/filecoin-project/Solstice-Governance/blob/5235738d62648cde24cccd49dd23f1129764ddbd/docs/quarterly-reports/FIL%20GTM%20Activation%20Report.md) after [correction 28](https://github.com/filecoin-project/Solstice-Governance/pull/28) matches `getRail(2570)`. The payer/operator lookup returns the registered orchestrator. Substituting payee returns the zero address. The discrepancy is in published documentation. It supplies no grounds for a bond penalty.

Binding occurred at epoch 6,534,506. Four earlier settlements total 6,933.991302 and seven later ones total 16,577.996313. Under [section 2.2](https://github.com/filecoin-project/FIPs/blob/master/FIPS/fip-0118.md#22-quarterly-cycle), timely binding includes the continuous unbound interval back to the later of Q1 start and the last release. Subject to that history, all eleven count. The current bundle cannot independently replay every earlier release.

| Join rule | Resulting quarter gross | Interpretation |
|---|---:|---|
| Timely binding with back-cover | 104,226.533723 | Baseline |
| Start only at the binding event | 97,292.542421 | Counterfactual |
| Match the archived payee as operator and lose the rail | 80,714.546108 | Counterfactual |

A reviewer can export the record under the [quarterly runbook, section 4.4](https://github.com/filecoin-project/Solstice-Governance/blob/launch/docs/04-quarterly-review-and-runbook.md). Export creates a local file. It sends nothing.

## 3. Admission, collateral and time

The coordinator takes a bootstrap wallet, three distinct nonzero evaluator addresses, an immutable receipt source, minimum bond B, first close C, cooldown D and dispute length W. Epoch means `block.number`, consistent with the [Solstice epoch helper](https://github.com/filecoin-project/solstice/blob/main/src/lib/Epoch.sol). The default study schedule uses 262,974 epochs per quarter, 8,640 posting epochs and D = W = 20,160 epochs. The reference permits 1 through 86,400 epochs for W. The Calibration proposal starts at B = 100 test FIL and sweeps 10 and 1,000. Each role funds a separate deposit. The simulator instead assumes 1,000 USD of locked capital per identity. No currency conversion between these experiments is implied.

| State and call | Required condition | Effect |
|---|---|---|
| Absent, `register` | Before C, unique sender, deposit at least B, fewer than 64 seats | Append sender as wallet, escrow full deposit |
| Bonded, `announceExit` | No prior announcement | Set withdrawal epoch e + D once. Continue scoring until removal |
| Cooling, `unbond` | At or after e + D and before C | Remove in stable order, credit full deposit. Re-entry appends a fresh row |
| Evaluator, `bondEvaluator` | Before C, designated seat, no outstanding deposit, at least B | Enable seat. Each seat can release its balance before C |
| Frozen, `submitReport` | C inclusive to C + 8,640 exclusive | One vote per seat while all three meet B |
| Review, `openChallenge` | From posting close until deadline exclusive | Reserve one proven contradiction and B from challenger |
| Elapsed, `finalize` | At or after C + 8,640 + W | Anyone settles once, clears reports and advances C by one quarter |
| Credited, `claim` | Positive caller credit | Clear credit then transfer. Failed transfer reverts the entire claim |

**Invariants.** Neither registration nor exit rewrites the active map. No one can withdraw live collateral after close until finalization. A late call cannot extend the evidence deadline. After multiple missed quarters anyone may advance one elapsed quarter per transaction. A keeper is needed for progress. Every outstanding deposit and pull credit is backed by contract balance, counting a pending challenge exactly once. No external transfer occurs during finalization.

The reference uses the Phase 1 limit of 64. One account cannot occupy two registration rows. A single owner can still lock 64B and fill the roster. A production FIP MUST address seat exhaustion. Test expiring inactive registrations after two **complete** zero-volume quarters, with a FIFO bonded queue and no expiry for missing observations. Publish queue order and admit replacements at boundaries. A long-lived active cartel can still fill all slots. Do not silently truncate the number of recipients.

A held map can include a departed recipient until the next successful replacement. This preserves existing credits but creates an incentive to stall. In production, make exit effective at a verified handover and test a bounded withdrawal escape with a continuing payout address. Keep the roster snapshot, the beneficiary map and the deposit ledger separate.

## 4. Receipt evidence and evaluator agreement

### 4.1 Independent observation

For each quarter, every evaluator MUST publish the chain ID, ordered tipset CIDs, inclusion range, contract versions, raw response hashes, coverage gaps, ordered registration history and normalized rows. At least two evaluators should use independent archive operators and independently implemented decoders. Replay admissions, pricing parameters, binding declarations, cancellations, reassignments and settlement events in execution order. Apply both reassignment modes, same-epoch ordering and the late cutoff. Use stablecoin face value and the applicable qualifying auction prints for FIL under section 2.3. Show excluded tokens and rails with reasons. An incomplete observer MUST abstain. A timeout is never a measured zero.

Use [FIDL Tempo](https://dashboards.fidl.tech/service-orchestrators) and [the FPV Indexer](https://github.com/fidlabs/fpv-indexer) as comparisons after discovery. [FilOz Watchtower](https://github.com/FilOzone/solstice-watchtower) remains the place for operational monitoring. Apsidal produces an event-level disagreement, its monetary effect and a portable objection. There is no transaction scheduler. The present historical fallback still starts from listed events. Independent archival discovery is required to remove that dependency.

`verifyReceipt(bundle)` and Python's `verify_receipt_bundle` check the raw role words, both binding lookups, declaration flags, ordered payment index, conservation of amounts, binding boundary, totals and scenarios. Canonical JSON uses compact UTF-8 and lexically sorted ASCII keys. Keep array order, use only safe integers and encode amounts as strings. Remove only the top-level digest before SHA-256. A changed operator fails at `/roles/operator`. Removing payment i fails at `/payments/i`. An accurate record of the launch difference passes. Resealing a modified file cannot authenticate chain history.

### 4.2 Commitment format

Let H denote Keccak-256 of Solidity `abi.encode` of the listed, typed fields. The deployment fixes the economics and receipt semantics for a run. Use the following encoding for each eligible payment, **including zero-gross rows**.

```text
key    = H(uint256 chainId, address payContract, bytes32 txHash, uint256 logIndex)
row    = (address payer, address operator, address orchestrator, uint256 grossAttoUSD)
leaf   = H(uint256 quarter, bytes32 key, row)
roster = H(address[] registeredWallets)
vote   = H(uint256 chainId, address coordinator, uint256 quarter,
           bytes32 roster, bytes32 root, uint256[] volumes)
```

A missing leaf is bytes32 zero. Its witness uses an all-zero row. Present records MUST have a nonzero payer. A zero amount alone cannot imply absence. Rail 3580 supplies 68 zero-gross rows in this capture. Reject duplicate keys. The binary sparse tree has 256 levels. Walk from leaf to root with key bits least significant first. At level j, bit zero places the node on the left. Otherwise it goes on the right. Hash the two ordered bytes32 children. The empty parent is the hash of two empty children of that height.

`node scripts/receipt_tree.mjs` builds the tree from all 949 listed rows and exports the first rail 2570 witness. Its root is `0x601c4858a9efe8c2f551e97bd904b9f7838d92e34ba863c8ec5025b6c3eeec13`. This is a local commitment to the pinned inputs. It has no standing as a chain checkpoint.

One vote binds both root and vector. A matching pair commits. A third distinct report may disagree without penalty. Repeat votes revert. A roster change, one different amount or a different root changes the commitment. In raw mode each component is gross atto-USD for that wallet. For a metric run each component is the rule's nonnegative score in a fixed, published scale. The reference computes the split over reported values. It cannot infer an aggregate from a Merkle root.

A production message MUST also bind the metric version, coverage manifest, closing tipset, per-asset conversion data, raw FPV and separate credited vector. Require public reconstruction of paths and an authenticated sum or deterministic replay of row-to-score reduction before activation. A bad aggregate under a correct root, a withheld tree, and fabricated rows under nonexistent keys (which cannot be challenged until `IFinalizedReceipts` distinguishes proven absence from unavailable history) are release blockers for this prototype.

### 4.3 Dispute rule and failure modes

Any account can post B with the quarter, payment key, reported row and 256 siblings. The coordinator reconstructs the committed leaf path and reads `IFinalizedReceipts.settlement(quarter,key)`. The source MUST be independent of the report and return only finalized, in-scope records. The EVM tests supply a fixed fixture. A production source would require authenticated historical Pay and binding evidence or a service-maintained on-chain settlement register. A pasted RPC response cannot authorize a transfer.

| Evidence | Decision at or before the deadline | Result at finalization |
|---|---|---|
| Matching path, confirmed different payer, operator, orchestrator or gross | Open one bonded challenge | Refund B plus B per signer of the disputed digest to challenger. Hold prior map |
| Empty path at a key with a confirmed receipt | Same omission procedure | Same transfer and hold |
| Wrong path, equal records, unknown key or reverted lookup | Revert opening atomically | No penalty. An otherwise valid quorum remains eligible |
| Incomplete RPC, delayed response or dissent | Abstain or publish a different report | No penalty. Hold if quorum fails |
| Zero effective total | No positive vector | Prior map stands |

The reference checks the contradiction at opening. Resolution at the deadline needs no second lookup. Neither side can prolong W. An unavailable source **after** a quorum can prevent a valid objection. Production MUST require an available, independently authenticated evidence set before switching. Deadline expiry alone proves nothing. Only signers of a contradicted report lose B. No orchestrator loses registration collateral because of a documentation difference or an availability fault.

A hold causes zero additional burn from omitted shares. Normal f02 rounding dust and the network's residual burn still apply. The challenge itself closes within the defined schedule if called. A replacement map can take longer or fail repeatedly. Publish each hold and its foregone allocation. Two consecutive unresolved quarters should suspend activation and trigger review of the mechanism.

### 4.4 Selection and collusion

The executable panel is fixed at deployment. Any one seat that declines to bond before close can stop the round. For rotation, lock an open evaluator pool before a future finalized randomness epoch. Order distinct funded actor IDs by a hash of the finalized beacon value, chain, quarter and actor ID. Break ties by ID. Draw three without replacement and publish the next two as reserves. Replace a missing seat only before voting opens. A withdrawing seat remains liable through review. No wallet on the scored roster may sit on that quarter's panel. Common control through different wallets remains possible.

Propose a flat per-report stipend from a separately budgeted research or protocol fund, independent of the score and paid only for timely, reproducible submissions. No stipend for missing work. Reward reproducible dissent. Keep capital losses limited to established contradictions. Publish raw inputs before revealing scores and test commit/reveal to limit copying. The reference pays no stipends and exposes votes immediately.

For b controlled seats among N, capture probability under a uniform draw is `(C(b,2)(N-b) + C(b,3)) / C(N,3)`. For N = 10 and b = 1, 2, 3 or 5 it is 0%, 6.66667%, 18.33333% or 50%. This estimates seat capture, not the probability of actual misallocation. Two observers sharing one faulty upstream can agree without collusion. Two coordinated seats can also withhold reports, omit records, submit an arbitrary aggregate or recover forfeitures through a related challenger. Test a capped bounty with the balance returned to a common reward reserve, and commit evidence before revealing it to reduce front-running. Neither mitigation is in the reference.

## 5. Share metrics and economic tests

### 5.1 Rules and settlement model

Work in integer micro-USD for the simulator. Each flow is a quarter's total for one orchestrator and one payer/operator pair. Let v be current gross, u previous gross, f observed network fee and a an accepted service evidence flag. Group per orchestrator before applying the following rules. All divisions round down unless specified.

| Rule | Credited volume and score | Limitation |
|---|---|---|
| `raw_fpv` | Sum v. Score equals credit | Returning principal can be reused |
| `retention_capped_fpv` | r = min(v,u) per pair. Score = sum r + min(sum(v-r), 3,500 USD) | New customers wait. The cap resets per registration |
| `concave_payer_cap` | For overlap without a, credit floor(v/4), otherwise v. Sum by payer, cap each sum x at 25,000 USD. Score = sum isqrt(x times 10^12), with x in micro-USD | Many small wallets can outscore a single payer |
| `bonded_quorum_hybrid` | Sum min(v,200f) for pairs with different addresses or accepted a. Credit zero otherwise. Require bond and identical reports from two of three | The fee is observable. Economic independence of addresses is unknown |

The hybrid is the shadow candidate. For this capture a is false on every overlap pair. In the proposed trial a requires an independently verifiable service record bound to the exact payment key, with successful delivery and non-reuse checked by a versioned verifier. A service's own assertion is insufficient. Report exclusion of legitimate overlapping roles as an error cost. Leave a false if no independent verifier exists.

For all simulations use the measured mean of 19,124,526,610,581,769,124 attoFIL minted per epoch, held constant. Set service weight to 10% and duration to 262,974 epochs. The modeled pool is `floor(mean * weight / 10^18) * epochs` = **502,925.326089113015256288 FIL**. Pay each map segment with integer floors and record fold dust. These are scenarios. There is no price or emission forecast.

### 5.2 Q1 replay and three-recipient sensitivity

Q1 has no earlier measured volume. The second experiment reassigns the *same* rows to three hypothetical orchestrators in sorted operator address order, identified here by their rails. The payer cap applies within each hypothetical orchestrator, so total credits can change. Shares below are percentages rounded for display.

| Metric | Q1 single recipient credit, USD | Q1 share | Hypothetical 3546 + 3572 | 2570 | 3559 + 3580 |
|---|---:|---:|---:|---:|---:|
| Raw | 104,226.533723 | 100% | 76.25051 | 22.55854 | 1.19094 |
| Retention | 3,500.000000 | 100% | 42.46913 | 42.46913 | 15.06174 |
| Concave | 26,241.279774 | 100% | 42.77547 | 46.53277 | 10.69176 |
| Hybrid | 24,753.267389 | 100% | 0 | 94.98539 | 5.01461 |

This exercise cannot measure competitive outcomes from a single live recipient. In synthetic S1, three returning books of 30,000, 20,000 and 10,000 USD give the first service 50% under all rules except concave (46.76076%). In S2, one new 100,000 USD payer competes with two established 15,000 USD books. Its service receives 76.92308% raw or hybrid, 10.44776% retention and 16.95208% concave. A large new customer can be genuine.

### 5.3 Self-payment and address splitting

S3 and S4 are entirely synthetic. A, B and C start with returning volumes of 10,000, 20,000 and 20,000 USD. A adds 50,000 USD of reusable principal. The only modeled expense is the 0.5% network fee rounded up per flow. Gas and financing costs are excluded. There are no penalties in this scenario. The change in A's payout is measured against its own no-addition baseline under each rule. For positive gain G, the break-even price is fee divided by G, rounded up to the next micro-USD per FIL.

| Rule | Fee in each test, USD | S3 same-address gain, FIL | S3 USD/FIL | S4 gain with 25 distinct payers, FIL | S4 USD/FIL |
|---|---:|---:|---:|---:|---:|
| Raw | 250 | 201,170.130436 | 0.001243 | 201,170.130436 | 0.001243 |
| Retention | 250 | 26,321.325478 | 0.009499 | 26,321.325478 | 0.009499 |
| Concave | 250 | 40,459.499148 | 0.006180 | 212,380.957568 | 0.001178 |
| Hybrid | 250 | 0 | No gain | 201,170.130436 | 0.001243 |

A single distinct payer already recovers the raw share under the hybrid. Increasing the number of **payer addresses** from 1 to 5 to 25 to 100 moves A's concave share from 30.92216% to 46.66667%, 62.22912% and 75.27864%. Across those counts raw and hybrid stay at 60%. Retention stays at 25.23364%.

Now change the number of **orchestrator registrations** controlled by A, including its original account. Divide the same new volume evenly across registrations. Each has a separate newcomer allowance. The family has 10,000 USD of returning credit and up to 3,500 USD of new credit per registration.

| Registrations | Retention family share | Extra capital locked at 1,000 USD each |
|---:|---:|---:|
| 1 | 25.23364% | 0 |
| 2 | 29.82456% | 1,000 |
| 5 | 40.74074% | 4,000 |
| 10 | 52.94118% | 9,000 |
| 15 | 60.00000% | 14,000 |

Locked capital is refundable. At a hypothetical 10% simple annual rate, 14,000 USD for a quarter costs about 350 USD. Repeated volume can also become retained volume next quarter. Neither an identity bond alone nor retention establishes economic demand.

**Economic release test.** Let T be total eligible hybrid credit before the addition, x the existing credit of a coalition, P the FIL pool and p a scenario price in USD/FIL. If a new fee F adds credit d at most 200F, with all other credits fixed, its continuous payout gain in USD is

```text
p P ((x + d)/(T + d) - x/T) = p P d (T - x)/(T (T + d)) <= 200 p P F / T
```

For positive T, a sufficient fee-only bound in this simplified model is T at least 200 p P. At a hypothetical 1 USD/FIL the bound is about 100.59 million USD, versus 50,000 in S3 before the increment. The bound is conservative and ignores integer dust, changes to other scores, future gate effects and repeated quarters. Test exact payouts over price and fee grids before recommending any activation. A score that rewards a controlled loop more than its irreversible cost at the agreed test prices fails. Keep Phase 1 if every rule fails.

### 5.4 Honest entry and delayed confirmation

S6 adds eight new 2,500 USD customers to an entrant beside incumbents at 40,000 and 25,000 USD. All eight return unchanged. Shares are percentages of the service pool.

| Rule | Entrant quarter 1 | Quarter 2 | Quarter 3 | First-quarter difference from raw, percentage points |
|---|---:|---:|---:|---:|
| Raw | 23.52941 | 23.52941 | 23.52941 | 0 |
| Retention | 5.10949 | 23.52941 | 23.52941 | -18.41992 |
| Concave | 27.29099 | 27.29099 | 27.29099 | +3.76157 |
| Hybrid | 23.52941 | 23.52941 | 23.52941 | 0 |

S5 starts with a 50/35/15 map. Correct volumes are 60,000/30,000/10,000. One observer misses 8,000 from the second service, producing 65.21739/23.91304/10.86957 percent under raw FPV. Two complete reports recover 60/30/10 under the hybrid. Three different reports retain 50/35/15.

Measure error as the sum of positive recipient shortfalls versus complete data in each segment. Overpayments in one segment cannot cancel losses in another. Immediate adoption fixes incomplete shares for the whole pay window. Simple hold uses old shares until confirmation. The bounded simulation switches from old to incomplete after 30 days, then to truth on confirmation. **That fallback is an experiment only.** The contract never promotes a rejected vector.

| Confirmation day | Immediate error, FIL | Simple hold error, FIL | Bounded error, FIL |
|---:|---:|---:|---:|
| 7 | 30,612.845936 | 3,855.504565 | 3,855.504565 |
| 30 | 30,612.845936 | 16,523.590992 | 16,523.590992 |
| 55 | 30,612.845936 | 30,293.250151 | 24,905.122654 |
| **56** | 30,612.845936 | **30,844.036518** | 25,240.383920 |
| 72 | 30,612.845936 | 39,656.618380 | 30,604.564184 |
| **73** | 30,612.845936 | 40,207.404746 | **30,939.825451** |

The first day with error at least equal to immediate adoption is 56 for simple hold and 73 for the 30-day variant. With omissions of 2,000, 4,000, 6,000, 8,000, 10,000, 12,000 and 15,000 USD the simple crossings are respectively 14, 27, 41, 56, 72, 88 and beyond the 90-day test. These results belong to one previous map. Recompute them for entrants with zero prior share.

## 6. Integer settlement and f02 compatibility

Use the collected registry rows in order. Discard underbonded scores by setting them to zero. Do not divide by an independently cached aggregate. With S = 10^18 and T the sum of effective scores, stop on T = 0 and preserve the previous map. For each v use

```text
base[i], rem[i] = divmod(v[i] * S, T)
spare = S - sum(base)
order = sort indices by (-rem[i], i)
share[i] = base[i] + 1 if i is among the first spare indices, otherwise base[i]
```

The exact quotas sum to S, so spare is integral and smaller than the number of positive entries. Zero scores cannot win a unit. The stable order fixes ties, each quota error is less than one unit and the resulting sum is exactly S. Six equal scores award four units to indices 0 through 3. Reject an overflowing addition or dividend greater than floor((2^256 - 1)/S). The reference permits the arithmetic boundary for testing. The [SRA source](https://github.com/filecoin-project/solstice/blob/main/src/ServiceRewardsActor.sol) also has a tighter posting cap of 10^30 atto-USD. Keep that input guard on a Phase 1 path.

The rule matches the SRA's `_computeShares`, [FixedU18 scaling](https://github.com/filecoin-project/solstice/blob/main/src/lib/FixedU18.sol) and Python `split_shares`. The reference uses bounded stable insertion sort. Its pure function returns an empty array for zero total. Only the state machine carries forward an actual map. All ten Python vectors run through deployed EVM runtime code with zero integer difference. V07 injects a below-floor bond in VM storage after admission to test eligibility. The public registration call correctly rejects that balance. This is arithmetic and lifecycle parity, without executing the deployed mainnet SRA or an f02 cross-actor call.

## 7. Attribution interface for a future FRC

Proposed service contract surface, version 1. A settlement position orders by epoch, transaction position, call index and log index. Epoch alone cannot resolve same-epoch changes.

```solidity
struct Position {
    uint64 epoch;
    uint32 txPosition;
    uint32 callIndex;
    uint32 logIndex;
}

interface IOrchestratorAttributionV1 {
    function orchestratorAt(address payer, address operator, Position calldata position)
        external view returns (
            address orchestrator, address payoutWallet,
            Position memory fromInclusive, Position memory untilExclusive,
            bytes32 evidenceDigest, uint64 revision
        );
}
```

An explicit zero orchestrator denotes an unbound pair. Unavailable history MUST revert. Use the maximum position for an open interval. Require one non-overlapping interval per pair at any position. A payer-authorized declaration MUST bind chain, service contract, Pay emitter, pair, beneficiary, effective range, nonce and expiry. Reject a replay or a conflicting simultaneous claim. The operator contract records the payer's authorization and the orchestrator's acceptance. Release and transfer emit the old and new interval and revision, with linked evidence. Retain the prior timeline for replay. Back-cover follows section 2.2 while evaluating Phase 1. A Phase 2 backdated transfer MUST have prior-holder authorization or an objective invalidation proof before the quarter binds. Closed quarters stay immutable.

The FRC should define declaration and transfer events, including release. Specify interface discovery, canonical encoding, supported contract versions and errors.

Test vectors MUST cover the following cases.

- An unbound pair or a payee substituted for the operator
- A release and rebind within one epoch, both inheritance modes and the exact late boundary
- Duplicate logs or stale authorization
- Two wallet aliases of one actor ID

Publish fixtures and two independent decoder results before requesting community review. This metadata proposal does not by itself prove settlement inclusion.

## 8. Transition and review gates

1. **Replay Q1.** Obtain independent archive coverage for every eligible Pay deployment, token, binding transition and pricing print. Compare each posted and corrected value at finalization. Expose all unexplained differences, including out-of-scope records. An unreadable interval blocks a completeness claim.
2. **Shadow Q2.** Measure [6,733,254, 6,996,228). Backfill any interval before the shadow runner started. Keep the existing SRA and governance path authoritative. Compare raw and candidate scores, per-wallet deltas, holds, collateral movements and the prospective wire map. Q2 posting closes at 7,004,868 and values bind at 7,025,028 (30 April 2027, 03:54 UTC). Use Calibration to exercise independent evaluator accounts. Never submit the shadow map to mainnet.
3. **Require a decision record.** Demand independent full coverage, repeatable raw reconciliation, zero rounding differences, successful dispute and exit drills, reproducible score reductions and a passed manipulation-cost test. Record evidence gaps and the entrant loss for each parameter choice. Any failed gate keeps Phase 1. A successful quarter permits FIP review only.
4. **Specify the required FIP.** Define the registry and attribution version. Fix the rules for collateral, panel rotation, appeals and scorer funding. Specify the metric precisely. Require available evidence and a fallback for coverage gaps. Include timings and upgrade authority. Keep raw eligible FPV as the SWA gate input and commit it alongside the score. Today both paths share bound volume. This separation is a consensus-facing change. Define how a held share quarter coexists with a complete raw gate, and defer an incomplete gate without counting a missing report as zero or executing a step twice.
5. **Handover prospectively.** Snapshot the incumbent roster, resolved payout IDs and accrued balances. Import incumbents with a published bond grace period through the first shadow cycle. An approved SRA upgrade can retain the writer identity. A replacement writer requires the authorized SWA `SetDistribution` path and its delay. The previous map continues across the writer change. Keep either path conditional on approval and rehearsal.
6. **Write atomically.** Only the designated SRA writer may call `SetShares` for service stream 2. In the proposed `SubmitShares` path resolve IDs, drop zero shares and reject unknown, duplicate or burn recipients. Require 1 to 64 positive entries totaling 10^18, and a union of at most 128 payable and new recipients. Respect outstanding removal reservations. Drain stale payables with permissionless `Claim` where needed. On hold, skip the write. On a failed write revert the submission marker and retry without moving funds. On success f02 folds the old period and installs the new map prospectively under [FIP-0118 sections 2.4.4 to 2.4.9](https://github.com/filecoin-project/FIPs/blob/master/FIPS/fip-0118.md). Check `period-folded` and `shares-set` against the proposed payload.
7. **Retain a recovery path.** For a failed canary, pause further proposals, keep the last valid map and use the approved upgrade or writer-replacement process to restore the previous implementation. Never claw back a completed period. Governance retains parameter changes through the published process, emergency pause and recovery. Remove discretionary individual score edits. Publish every pause reason and require a fresh successful shadow cycle before retrying.

## 9. Reproducibility

Run from the unified repository root. The first command verifies the four digests and regenerates the simulator output. It also reproduces the registration and panel sweeps.

```sh
python3 -B scripts/check_evidence.py
python3 -m apsidal verify --bundle data/case_2570_bundle.json
node scripts/receipt_tree.mjs
node scripts/compile_sol.mjs
node --test tests_evm/coordinator.test.mjs
```

| File under `data/` | Canonical SHA-256 without the top-level digest |
|---|---|
| `mainnet_q1_snapshot.json` | `a3d6c2589f8e8056bf87aeedea148be2574a681b40ac3a832d6f78c322bea5b7` |
| `rpc_verification_proof.json` | `5f0ba4ca18696062a86770c688c3a091a4c3727fe509b04bd2cc4df4a1f23b34` |
| `case_2570_bundle.json` | `883b5e56e392178f80a3851f69f02d358763ed312f5ee6fdf8695f8d17e793f3` |
| `phase2_mechanisms.json` | `073f2f07596ddc3582b9eb25cf81c69014dc3240a6e183ed4bb14828c629e874` |

The `real_q1` section holds measured inputs and explicitly labeled counterfactuals. `stress` S1 through S6 hold the synthetic markets. Integer strings there take precedence over rounded displays here. The exact ABI and compiler input are generated under `artifacts/`.
