// Apsidal v1. This file is also shipped verbatim under web/.
const E18 = 10n ** 18n;
const GATE = 3500n * 10n ** 6n;
const DECIMAL = /^(0|[1-9]\d*)$/;
const decimal = x => typeof x === 'string' && DECIMAL.test(x);
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const utf8 = new TextEncoder();

class Difference extends Error {
  constructor(path, expected, actual, reason) {
    super(reason);
    this.detail = {path, expected, actual: actual ?? null, reason};
  }
}
function expect(path, expected, actual, reason) {
  if (expected !== actual) throw new Difference(path, expected, actual, reason);
}

function serialize(value, path) {
  function reject(message) {
    throw new Difference(path || '/', 'canonical JSON value', null, (path || '/') + ': ' + message);
  }
  if (value === null || typeof value === 'boolean') return JSON.stringify(value);
  if (typeof value === 'string') {
    // Python's strict UTF-8 encoder rejects lone surrogates.
    if (/[\uD800-\uDFFF]/u.test(value)) reject('unpaired surrogate');
    return JSON.stringify(value);
  }
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) reject('only safe integers have a canonical form');
    return String(value);
  }
  if (Array.isArray(value)) {
    const parts = [];
    for (let i = 0; i < value.length; i++) parts.push(serialize(value[i], path + '/' + i));
    return '[' + parts.join(',') + ']';
  }
  if (!object(value) || ![null, Object.prototype].includes(Object.getPrototypeOf(value))) {
    reject('expected a JSON object');
  }
  // Sorting a rebuilt object would still enumerate decimal keys in numeric order.
  const entries = Object.keys(value).sort().map(key => {
    if (/[^\x00-\x7F]/.test(key)) reject('object keys must be ASCII strings');
    return JSON.stringify(key) + ':' + serialize(value[key], path + '/' + key);
  });
  return '{' + entries.join(',') + '}';
}
export const canonicalJson = value => serialize(value, '');

// FIPS 180-4, SHA-256 for environments without a WebCrypto secure context.
const K = new Uint32Array([
  0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,
  0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,
  0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,
  0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,
  0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,
  0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,
  0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,
  0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2,
]);
const rotr = (x, n) => (x >>> n) | (x << (32 - n));
function sha256Fallback(input) {
  const block = new Uint8Array(Math.ceil((input.length + 9) / 64) * 64);
  block.set(input);
  block[input.length] = 128;
  const view = new DataView(block.buffer);
  view.setBigUint64(block.length - 8, BigInt(input.length) * 8n);
  const state = new Uint32Array([0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,
    0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19]);
  const w = new Uint32Array(64);
  for (let pos = 0; pos < block.length; pos += 64) {
    let [a,b,c,d,e,f,g,h] = state;
    for (let i = 0; i < 64; i++) {
      if (i < 16) w[i] = view.getUint32(pos + i * 4);
      else {
        const x = w[i - 15], y = w[i - 2];
        const s0 = rotr(x,7) ^ rotr(x,18) ^ (x >>> 3);
        const s1 = rotr(y,17) ^ rotr(y,19) ^ (y >>> 10);
        w[i] = w[i - 16] + s0 + w[i - 7] + s1;
      }
      const t1 = h + (rotr(e,6) ^ rotr(e,11) ^ rotr(e,25)) + ((e & f) ^ (~e & g)) + K[i] + w[i];
      const t2 = (rotr(a,2) ^ rotr(a,13) ^ rotr(a,22)) + ((a & b) ^ (a & c) ^ (b & c));
      h = g; g = f; f = e; e = (d + t1) >>> 0;
      d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    const next = [a,b,c,d,e,f,g,h];
    for (let i = 0; i < 8; i++) state[i] += next[i];
  }
  return Array.from(state, x => x.toString(16).padStart(8, '0')).join('');
}
export async function sha256Hex(value) {
  const bytes = utf8.encode(canonicalJson(value));
  if (!globalThis.crypto?.subtle?.digest) return sha256Fallback(bytes);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), x => x.toString(16).padStart(2, '0')).join('');
}
export function bundleDigest({digest, ...body}) {
  return sha256Hex(body);
}

function wordAddress(word) {
  if (!/^0x[0-9a-f]{64}$/i.test(word)) throw new TypeError('Expected one ABI word');
  return '0x' + word.slice(-40).toLowerCase();
}

function checkRoles({roles, onchain_proof: proof, binding_event, declarations}, checks) {
  const raw = proof.get_rail.result;
  if (!/^0x[0-9a-f]{768}$/i.test(raw)) {
    throw new Difference('/onchain_proof/get_rail/result', '12 ABI words', raw, 'Malformed getRail result');
  }
  const [token,payer,payee,operator] = raw.slice(2).match(/.{64}/g).map(w => wordAddress('0x' + w));
  const decoded = {payer, operator, payee, token};
  for (const [field, expected] of Object.entries(decoded)) {
    const actual = roles[field];
    checks.push({check: 'roles.' + field + ' equals getRail', ok: actual === expected, expected, actual});
  }
  for (const [field, expected] of Object.entries(decoded)) {
    const path = '/roles/' + field;
    if (!/^0x[0-9a-f]{40}$/.test(roles[field])) {
      throw new Difference(path, 'lowercase 0x address', roles[field], 'malformed address');
    }
    expect(path, expected, roles[field], 'declared ' + field + ' differs from the ' + field + ' returned by getRail');
  }
  for (const [i, call] of proof.binding_of.entries()) {
    const expected = wordAddress(call.result), actual = call.bound_to, role = call.second_argument_role;
    const path = '/onchain_proof/binding_of/' + i;
    const ok = expected === actual && decoded[role] === call.operator;
    checks.push({check: 'bindingOf(payer, ' + role + ')', ok, expected, actual});
    expect(path + '/operator', decoded[role], call.operator, 'bindingOf argument is not the on-chain ' + role);
    expect(path + '/bound_to', expected, actual, 'decoded binding differs from the raw return value');
  }
  const want = [payer, operator, wordAddress(proof.binding_of[0].result)];
  const have = binding_event.topics.slice(1).map(wordAddress);
  const ok = want.join() === have.join();
  checks.push({check:'BindingDeclared names the same pair and orchestrator', ok,
    expected:want.join(), actual:have.join()});
  if (!ok) throw new Difference('/binding_event/topics', want, have, 'registration event names a different pair or orchestrator');
  for (const [i, row] of declarations.entries()) {
    const actual = row.declared_operator, matches = actual === operator;
    checks.push({check:'declaration ' + row.ref + ' operator equals getRail', ok:matches,
      expected:operator, actual, informational:true});
    expect('/declarations/' + i + '/matches_onchain_operator', matches, row.matches_onchain_operator,
      'declaration flag is inconsistent with its address');
  }
}

function amount(value, path) {
  if (!decimal(value)) throw new Difference(path,'decimal integer string',value,'amount is not a canonical integer string');
  return BigInt(value);
}
const paymentKey = row => row.tx_hash + ':' + row.log_index;
async function checkPayments(bundle) {
  const {payments: rows, payment_index: index, roles, binding_event} = bundle;
  for (let i = 0; i < Math.max(rows.length, index.length); i++) {
    const want = i < index.length ? index[i].key : null;
    const have = i < rows.length ? paymentKey(rows[i]) : null;
    if (want !== have) {
      const missing = want !== null && !rows.some(row => paymentKey(row) === want);
      throw new Difference('/payments/' + i, want, have, missing ?
        'payment listed in payment_index is missing' : 'payment is not in payment_index at this position');
    }
  }
  let gross = 0n, fees = 0n, pre = 0n, beforeCount = 0;
  for (const [i,row] of rows.entries()) {
    const at = '/payments/' + i;
    for (const role of ['payer','operator','payee']) {
      expect(at + '/' + role, roles[role], row[role], 'payment ' + role + ' differs from the rail ' + role);
    }
    const [value, net, commission, fee] = ['gross','net_payee','operator_commission','network_fee'].map(prefix => {
      const field = prefix + '_base_units';
      return amount(row[field], at + '/' + field);
    });
    expect(at + '/gross_base_units', String(net + commission + fee), row.gross_base_units,
      'gross amount is not net + operator commission + network fee');
    const before = row.epoch < binding_event.epoch;
    expect(at + '/before_binding', before, row.before_binding, 'flag disagrees with the binding epoch');
    expect(at, index[i].sha256, await sha256Hex(row), 'payment row differs from its recorded row digest');
    gross += value;
    fees += fee;
    if (before) { pre += value; beforeCount++; }
  }
  const totals = {
    payment_count:rows.length, gross_base_units:String(gross), network_fee_base_units:String(fees),
    before_binding_count:beforeCount, before_binding_gross_base_units:String(pre),
    after_binding_count:rows.length - beforeCount, after_binding_gross_base_units:String(gross - pre),
  };
  for (const [field, value] of Object.entries(totals)) {
    expect('/totals/' + field, value, bundle.totals[field], 'total differs from the recomputed sum');
  }
  let quarter = 0n;
  for (const [i,rail] of bundle.quarter_rail_totals.entries()) {
    const path = '/quarter_rail_totals/' + i + '/gross_base_units';
    quarter += amount(rail.gross_base_units, path);
    if (rail.rail_id === bundle.rail_id) expect(path, String(gross), rail.gross_base_units, 'rail total differs from its payments');
  }
  totals.scenarios = {full_q1:String(quarter), post_binding_only:String(quarter - pre), exclude_rail_2570:String(quarter - gross)};
  for (const [name, value] of Object.entries(totals.scenarios)) {
    expect('/scenarios/' + name + '/gross_base_units', value, bundle.scenarios[name].gross_base_units,
      'scenario total differs from the recomputed sum');
  }
  return totals;
}

function coverage(bundle) {
  const rows = Array.isArray(bundle?.payments) ? bundle.payments : [];
  const statuses = new Map();
  let matched = 0;
  for (const row of rows) {
    if (!object(row)) continue;
    const status = typeof row.status === 'string' ? row.status : 'unknown';
    const entry = statuses.get(status) ?? {count:0, gross_base_units:'0'};
    entry.count++;
    if (decimal(row.gross_base_units)) entry.gross_base_units = String(BigInt(entry.gross_base_units) + BigInt(row.gross_base_units));
    statuses.set(status,entry);
    if (row.explorer_match) matched++;
  }
  return {payments:rows.length, explorer_matched:matched, by_status:Object.fromEntries(statuses)};
}

export async function verifyReceipt(bundle) {
  const report = {ok:false, digest_match:false, computed_sha256:null, claimed_sha256:null,
    first_mismatch:null, role_checks:[], coverage_stats:coverage(bundle), recomputed_totals:null};
  try {
    if (!object(bundle)) throw new Difference('/', 'object', typeof bundle, 'bundle is not a JSON object');
    expect('/schema', 'apsidal/case-bundle/v1', bundle.schema, 'unknown bundle schema');
    const claimed = bundle.digest?.sha256;
    report.claimed_sha256 = typeof claimed === 'string' ? claimed : null;
    report.computed_sha256 = await bundleDigest(bundle);
    report.digest_match = claimed === report.computed_sha256;
    checkRoles(bundle, report.role_checks);
    report.recomputed_totals = await checkPayments(bundle);
    expect('/objection_markdown', renderObjection(bundle), bundle.objection_markdown,
      'objection text differs from the text rendered from this bundle');
    expect('/digest/sha256', report.computed_sha256, claimed, 'bundle digest differs from the recomputed digest');
    report.ok = true;
  } catch (error) {
    report.first_mismatch = error instanceof Difference ? error.detail :
      {path:'/', expected:'complete bundle', actual:null, reason:'malformed bundle: ' + error.message};
  }
  return report;
}

function units(value) {
  const x = BigInt(value);
  return (x / 1000000n).toLocaleString('en-US') + '.' + String(x % 1000000n).padStart(6,'0');
}
function renderObjection(bundle) {
  const {roles, totals, binding_event:e, onchain_proof:proof, correction:c, scenarios} = bundle;
  const code = text => '`' + text + '`';
  const lines = [
    `# Declaration discrepancy: operator of rail ${bundle.rail_id}`, '',
    'Report type: community report under runbook section 4.4.4, for the evidence process in 4.4.2 and 4.4.5.',
    `Quarter: ${bundle.quarter}. Chain id: ${bundle.chain_id}. State read at epoch ${bundle.pinned_epoch}.`, '',
    '## Pair and claim', '',
    '- Payer: ' + code(roles.payer),
    '- Operator returned by `getRail`: ' + code(roles.operator),
    '- Payee returned by `getRail`: ' + code(roles.payee),
    '- Orchestrator bound to (payer, operator): ' + code(proof.binding_of[0].bound_to), '',
    'The declaration and the on-chain rail name different operators on at least one published branch.', '',
    '| Branch | Commit | Declared operator | Matches getRail |', '| :-- | :-- | :-- | :-- |',
  ];
  for (const row of bundle.declarations) {
    const note = row.declared_operator === roles.operator ? 'yes' : row.declared_operator === roles.payee ? 'no, this is the payee' : 'no';
    lines.push(`| ${code(row.ref)} | ${code(row.commit.slice(0,12))} | ${code(row.declared_operator)} | ${note} |`);
  }
  lines.push('', `Pull request #${c.number} corrected ${code(c.base)} on ${c.merged_at}.`, '',
    '## Affected payments', '',
    `The pair was registered at epoch ${e.epoch} (${e.utc}), transaction ${code(e.tx_hash)}. ` +
    `${totals.before_binding_count} of ${totals.payment_count} payments on this rail settled earlier and total ` +
    `${units(totals.before_binding_gross_base_units)} ${bundle.token.symbol}.`, '',
    '| Epoch | Transaction | Log | Gross amount | Evidence |', '| --: | :-- | --: | --: | :-- |');
  for (const row of bundle.payments) {
    if (!row.before_binding) continue;
    const source = row.status + (row.explorer_match ? ', explorer match' : '');
    lines.push(`| ${row.epoch} | ${code(row.tx_hash)} | ${row.log_index} | ${units(row.gross_base_units)} | ${source} |`);
  }
  lines.push('', "FIP-0118 section 2.2 lets a timely registration cover the pair's unbound past in the same quarter, so these payments count for the registrant.", '',
    '## Reconciliation', '', '| Reading | Quarter total | Status |', '| :-- | --: | :-- |');
  const labels = {full_q1:'FIP-0118 back-cover applied', post_binding_only:'Only from the registration epoch',
    exclude_rail_2570:'Rail excluded'};
  for (const [key,label] of Object.entries(labels)) {
    lines.push(`| ${label} | ${units(scenarios[key].gross_base_units)} | ${scenarios[key].status} |`);
  }
  lines.push('', '## Requested action', '',
    '1. Update the operator address on the stale branch to the on-chain value, or state why it differs.',
    '2. Confirm that the quarterly recomputation uses the on-chain operator and the back-cover rule.',
    '3. Record the outcome and reason on this issue, as section 4.4.2 describes.', '',
    '## Scope', '',
    'The on-chain binding already names the operator returned by `getRail`. This report concerns published documentation. It does not dispute the validity of any payment and makes no statement about intent.', '',
    '## Reproduce', '', '```text', 'python3 -m apsidal verify --bundle data/case_2570_bundle.json');
  for (const call of [proof.get_rail, proof.binding_of[0]]) {
    lines.push(`eth_call to=${call.to} data=${call.data} block=0x${bundle.pinned_epoch.toString(16)}`);
  }
  return [...lines,'```',''].join('\n');
}

// Match the core dispute command, including the digest footer.
export function formatObjectionMarkdown(bundle, checkResult) {
  if (!checkResult?.ok || checkResult.computed_sha256 !== bundle.digest?.sha256 ||
      sha256Fallback(utf8.encode(canonicalJson(withoutSeal(bundle)))) !== checkResult.computed_sha256) {
    throw new Error('Verify the unchanged bundle before exporting an objection');
  }
  return renderObjection(bundle) + '\nBundle sha256: `' + checkResult.computed_sha256 + '`\n';
}
function withoutSeal({digest, ...body}) { return body; }

export function recomputeQ1(snapshot, {payers = [], rails = []} = {}) {
  const skipPayer = new Set(Array.from(payers, p => p.toLowerCase()));
  const skipRail = new Set(Array.from(rails, String));
  const payerSums = new Map(), railSums = new Map();
  let gross = 0n, removed = 0n, fees = 0n, count = 0, overlap = 0n, overlapCount = 0;
  let rpcCount = 0, rpcGross = 0n;
  for (const row of snapshot.payments) {
    const value = amount(row.gross_base_units,'/payments/gross_base_units');
    if (skipPayer.has(row.payer) || skipRail.has(row.rail_id)) { removed += value; continue; }
    count++;
    gross += value;
    fees += amount(row.network_fee_base_units,'/payments/network_fee_base_units');
    payerSums.set(row.payer, (payerSums.get(row.payer) ?? 0n) + value);
    railSums.set(row.rail_id, (railSums.get(row.rail_id) ?? 0n) + value);
    if (row.payer === row.operator) { overlap += value; overlapCount++; }
    if (row.status === 'rpc_verified') { rpcCount++; rpcGross += value; }
  }
  const share = x => String(gross ? x * E18 / gross : 0n);
  const [top, topValue] = [...payerSums].sort(([a,x],[b,y]) => x === y ? a.localeCompare(b) : x > y ? -1 : 1)[0] ?? [null,0n];
  return {
    payment_count:count, excluded_count:snapshot.payments.length - count, gross_base_units:String(gross),
    excluded_gross_base_units:String(removed), network_fee_base_units:String(fees),
    q2_gate_target_base_units:String(GATE), would_meet_q2_gate:gross >= GATE,
    margin_to_gate_base_units:String(gross - GATE),
    top_payer:top, top_payer_gross_base_units:String(topValue), top_payer_share_e18:share(topValue),
    payer_equals_operator_gross_base_units:String(overlap), payer_equals_operator_count:overlapCount,
    payer_equals_operator_share_e18:share(overlap), rpc_verified_count:rpcCount,
    rpc_verified_gross_base_units:String(rpcGross), rpc_verified_volume_share_e18:share(rpcGross),
    rail_shares_e18:Object.fromEntries([...railSums].map(([id,value]) => [id,share(value)])),
  };
}

const sum = list => list.reduce((total,x) => total + BigInt(x), 0n);
function split(scores) {
  const total = sum(scores);
  if (!total) throw new RangeError('Computed shares need a positive score');
  const products = scores.map(x => BigInt(x) * E18);
  const shares = products.map(x => x / total);
  const order = products.map((x,i) => ({i,rem:x % total})).sort((a,b) =>
    a.rem === b.rem ? a.i - b.i : a.rem > b.rem ? -1 : 1);
  let spare = E18 - sum(shares);
  for (const {i} of order) {
    if (spare === 0n) break;
    shares[i]++;
    spare--;
  }
  return shares;
}

// Use the published candidate scores. Rebuild the split, FIL payouts and gate comparison.
export function compareMechanisms(data, {scenario = 'baseline', days = 30} = {}) {
  const real = data.real_q1;
  const source = scenario === 'operator_counterfactual' ? real.operator_counterfactual :
    Object.hasOwn(real.scenarios, scenario) ? real.scenarios[scenario] :
    Object.hasOwn(data.stress, scenario) ? data.stress[scenario] : null;
  if (!source) throw new RangeError('Unknown scenario');
  const series = Object.values(data.stress).find(s => s.days)?.days;
  const selected = series.find(row => row.day === days);
  if (!selected) throw new RangeError('Confirmation delay must be an integer from 1 to 90');
  const breakeven = series.find(row => BigInt(row.hold_misallocated_atto_fil) >= BigInt(row.immediate_misallocated_atto_fil));
  const model = data.payout_model;
  const pool = BigInt(model.service_weight_e18) * BigInt(model.minted_per_epoch_atto) / E18 * BigInt(model.epochs);
  const mechanisms = {};
  for (const id of data.mechanism_ids) {
    const result = source.mechanisms[id];
    const shares = result.status === 'computed' ? split(result.scores) : source.previous_shares_e18.map(BigInt);
    const payouts = shares.map(value => value * pool / E18);
    const volume = sum(result.credited_base_units);
    mechanisms[id] = {...result, shares_e18:shares.map(String), payouts_atto_fil:payouts.map(String),
      credited_total_base_units:String(volume), dust_burned_atto_fil:String(pool - sum(payouts)),
      ...(source.q2_gate_target_base_units ? {credited_would_meet_q2_gate:volume >= BigInt(source.q2_gate_target_base_units)} : {})};
  }
  return {scenario, orchestrators:source.orchestrators, mechanisms, pool_atto_fil:String(pool),
    delay:{...selected, breakeven_day:breakeven?.day ?? null,
      hold_minus_immediate_atto_fil:String(BigInt(selected.hold_misallocated_atto_fil) - BigInt(selected.immediate_misallocated_atto_fil))}};
}
