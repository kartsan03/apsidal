/** JSON-compatible return values. Convert base units, shares and attoFIL to bigint for arithmetic. */
export type Decimal = string;
export type Mechanism = 'raw_fpv' | 'retention_capped_fpv' | 'concave_payer_cap' | 'bonded_quorum_hybrid';
export interface Difference {
  path: string;
  expected: unknown;
  actual: unknown;
  reason: string;
}
export interface RoleCheck {
  check: string;
  ok: boolean;
  expected: string;
  actual: string;
  informational?: boolean;
}
export interface Totals {
  payment_count: number;
  gross_base_units: Decimal;
  network_fee_base_units: Decimal;
  before_binding_count: number;
  before_binding_gross_base_units: Decimal;
  after_binding_count: number;
  after_binding_gross_base_units: Decimal;
  scenarios: Record<'full_q1' | 'post_binding_only' | 'exclude_rail_2570', Decimal>;
}
export interface CheckResult {
  ok: boolean;
  digest_match: boolean;
  computed_sha256: string | null;
  claimed_sha256: string | null;
  first_mismatch: Difference | null;
  role_checks: RoleCheck[];
  coverage_stats: {
    payments: number;
    explorer_matched: number;
    by_status: Record<string, { count: number; gross_base_units: Decimal }>;
  };
  recomputed_totals: Totals | null;
}
export interface ExcludedFilters {
  payers?: Iterable<string>;
  rails?: Iterable<string | number>;
}
export interface Q1Snapshot {
  payments: readonly {
    rail_id: string;
    payer: string;
    operator: string;
    gross_base_units: Decimal;
    network_fee_base_units: Decimal;
    status: string;
  }[];
}
export interface Q1Result {
  payment_count: number;
  excluded_count: number;
  gross_base_units: Decimal;
  excluded_gross_base_units: Decimal;
  network_fee_base_units: Decimal;
  q2_gate_target_base_units: Decimal;
  would_meet_q2_gate: boolean;
  margin_to_gate_base_units: Decimal;
  top_payer: string | null;
  top_payer_gross_base_units: Decimal;
  top_payer_share_e18: Decimal;
  payer_equals_operator_count: number;
  payer_equals_operator_gross_base_units: Decimal;
  payer_equals_operator_share_e18: Decimal;
  rpc_verified_count: number;
  rpc_verified_gross_base_units: Decimal;
  rpc_verified_volume_share_e18: Decimal;
  rail_shares_e18: Record<string, Decimal>;
}
export interface RuleResult {
  status: string;
  credited_base_units: Decimal[];
  credited_total_base_units: Decimal;
  scores: Decimal[];
  shares_e18: Decimal[];
  bumped_indexes: number[];
  payouts_atto_fil: Decimal[];
  dust_burned_atto_fil: Decimal;
  credited_would_meet_q2_gate?: boolean;
}
export interface Delay {
  day: number;
  hold_misallocated_atto_fil: Decimal;
  bounded_hold_misallocated_atto_fil: Decimal;
  immediate_misallocated_atto_fil: Decimal;
}
interface Scenario {
  orchestrators: string[];
  mechanisms: Record<Mechanism, RuleResult>;
  previous_shares_e18?: Decimal[];
  q2_gate_target_base_units?: Decimal;
  days?: Delay[];
}
export interface Phase2Data {
  mechanism_ids: string[];
  real_q1: { scenarios: Record<string, Scenario>; operator_counterfactual: Scenario };
  stress: Record<string, Scenario>;
  payout_model: { service_weight_e18: Decimal; minted_per_epoch_atto: Decimal; epochs: number };
}
export interface Comparison {
  scenario: string;
  orchestrators: string[];
  mechanisms: Record<Mechanism, RuleResult>;
  pool_atto_fil: Decimal;
  delay: Delay & { breakeven_day: number | null; hold_minus_immediate_atto_fil: Decimal };
}
export function canonicalJson(value: unknown): string;
/** Hash canonical UTF-8 bytes including all keys. */
export function sha256Hex(value: unknown): Promise<string>;
/** Excludes the top-level digest only. */
export function bundleDigest(bundle: object): Promise<string>;
export function verifyReceipt(bundle: unknown): Promise<CheckResult>;
export function recomputeQ1(snapshot: Q1Snapshot, excludedFilters?: ExcludedFilters): Q1Result;
/** Scenario is a Q1 key, operator_counterfactual or a full stress key. Delay in days is always the S5 model. */
export function compareMechanisms(data: Phase2Data, params?: { scenario?: string; days?: number }): Comparison;
/** Throws if verification failed or the document changed. Includes the dispute command's SHA-256 footer. */
export function formatObjectionMarkdown(bundle: object, checkResult: CheckResult): string;
