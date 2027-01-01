import test from 'node:test';
import {checksum, personalSignParams, recover} from '../web/eip191.js';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {canonicalJson, bundleDigest, sha256Hex, verifyReceipt, recomputeQ1,
  formatObjectionMarkdown, compareMechanisms} from '../sdk/verifyReceipt.mjs';

const read = path => readFileSync(new URL('../' + path, import.meta.url));
const file = name => JSON.parse(read('web/data/' + name + '.json'));
const bundle = file('case_2570_bundle'), q1 = file('mainnet_q1_snapshot'), phase = file('phase2_mechanisms');
const python = (code, value) => execFileSync('python3', ['-B','-c',
  'import json,sys\nfrom apsidal.canonical import canonical_bytes, verify_receipt_bundle\nb=json.load(sys.stdin)\n' + code],
  {cwd:new URL('../', import.meta.url), input:JSON.stringify(value)});

test('V1 vectors, lexical key order, Unicode and invalid values', async () => {
  assert.equal(await sha256Hex({}),'44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a');
  const v = {b:[1,true,null], a:'é', A:{'10':-2,'9':0}};
  assert.equal(await sha256Hex(v),'d22d5fe6f0dec077f9b03d0d10c0365c4665646e2bfaa4fe664818f439ab452c');
  for (const value of [0.1, 2**53, NaN, undefined, 1n, new Date(), {'é':1}, '\uD800', Array(2)]) {
    assert.throws(() => canonicalJson(value));
  }
  assert.equal(await bundleDigest({digest:'skip', v:{digest:true}}), await sha256Hex({v:{digest:true}}));
});

test('browser SDK and all snapshots match their sources byte for byte', async () => {
  assert.deepEqual(read('web/verifyReceipt.mjs'),read('sdk/verifyReceipt.mjs'));
  for (const name of ['mainnet_q1_snapshot','case_2570_bundle','rpc_verification_proof','phase2_mechanisms']) {
    assert.deepEqual(read('web/data/' + name + '.json'),read('data/' + name + '.json'));
    const document = file(name);
    assert.equal(await bundleDigest(document), document.digest.sha256);
  }
});

test('case 2570 byte parity with Python canonical_bytes and independent Node SHA-256', async () => {
  const {digest,...body} = bundle;
  const bytes = Buffer.from(canonicalJson(body));
  assert.deepEqual(bytes, python('sys.stdout.buffer.write(canonical_bytes(b))',body));
  const hash = createHash('sha256').update(bytes).digest('hex');
  assert.equal(hash,digest.sha256);
  assert.equal(await bundleDigest(bundle),hash);
  console.log('Canonical UTF-8 bytes',bytes.length,'SHA-256',hash);
});

test('pure JS fallback matches WebCrypto and Node across SHA padding boundaries', async t => {
  t.mock.getter(globalThis,'crypto', () => undefined);
  for (const n of [0,1,52,53,54,55,61,62,63,118,126,512]) {
    const s = 'x'.repeat(n);
    assert.equal(await sha256Hex(s),createHash('sha256').update(canonicalJson(s)).digest('hex'));
  }
  assert.equal((await verifyReceipt(bundle)).ok,true);
  assert.equal(await bundleDigest(q1),q1.digest.sha256);
});

test('verified report matches Python, published launch discrepancy stays informational', async () => {
  const report = await verifyReceipt(bundle);
  assert.deepEqual(report,JSON.parse(python('print(json.dumps(verify_receipt_bundle(b)))',bundle)));
  assert.equal(report.ok,true);
  assert.equal(report.first_mismatch,null);
  assert.equal(report.role_checks.filter(r => !r.ok && r.informational).length,1);
  assert.equal(report.recomputed_totals.before_binding_gross_base_units,'6933991302');
  assert.equal(report.recomputed_totals.gross_base_units,'23511987615');
  assert.deepEqual(report.recomputed_totals.scenarios, {full_q1:'104226533723',post_binding_only:'97292542421',exclude_rail_2570:'80714546108'});
  assert.equal(formatObjectionMarkdown(bundle,report),bundle.objection_markdown + '\nBundle sha256: `' + bundle.digest.sha256 + '`\n');
  assert.throws(() => formatObjectionMarkdown({...bundle,quarter:3},report));
});

test('first mismatch agrees with Python even for a resealed role swap or removed row', async () => {
  const edits = [
    ['/roles/operator', b => b.roles.operator=b.roles.payee],
    ['/onchain_proof/binding_of/0/operator', b => b.onchain_proof.binding_of[0].operator=b.roles.payee],
    ['/binding_event/topics', b => b.binding_event.topics.pop()],
    ['/declarations/0/matches_onchain_operator', b => b.declarations[0].matches_onchain_operator=true],
    ['/payments/0', b => b.payments.shift()],
    ['/payments/3', b => b.payments.splice(3,1)],
    ['/payments/10', b => b.payments.pop()],
    ['/payments/1/gross_base_units', b => b.payments[1].gross_base_units='0001'],
    ['/payments/2/gross_base_units', b => b.payments[2].gross_base_units='900719925474099300001'],
    ['/payments/4', b => {const r=b.payments[4];r.gross_base_units=String(BigInt(r.gross_base_units)+1n);r.net_payee_base_units=String(BigInt(r.net_payee_base_units)+1n);}],
    ['/totals/payment_count', b => b.totals.payment_count++],
    ['/scenarios/full_q1/gross_base_units', b => b.scenarios.full_q1.gross_base_units='0'],
    ['/objection_markdown', b => b.objection_markdown+='edited'],
    ['/digest/sha256', b => b.captured_at=''],
  ];
  for (const [path,edit] of edits) {
    const b = structuredClone(bundle);
    edit(b);
    if (path !== '/digest/sha256') b.digest.sha256 = await bundleDigest(b);
    const result = await verifyReceipt(b);
    assert.equal(result.ok,false);
    assert.equal(result.first_mismatch.path,path);
    assert.deepEqual(result, JSON.parse(python('print(json.dumps(verify_receipt_bundle(b)))',b)));
    assert.throws(() => formatObjectionMarkdown(b,result));
  }
  for (const bad of [null, [], {}, {schema:bundle.schema, payments:[null]}, {...bundle, value:0.5}]) {
    assert.equal((await verifyReceipt(bad)).ok,false);
  }
});

test('Q1 recomputes every what-if, gate boundary, empty set and large base units', () => {
  for (const {excludes,...expected} of Object.values(q1.what_if)) {
    const result = recomputeQ1(q1,excludes);
    for (const [key,value] of Object.entries(expected)) assert.equal(result[key],value,key);
  }
  const baseline = recomputeQ1(q1);
  assert.equal(baseline.rpc_verified_count,847);
  assert.equal(baseline.top_payer_share_e18,'988090558808192593');
  assert.equal(baseline.payer_equals_operator_share_e18,'762505127007427112');
  const failed = recomputeQ1(q1,{payers:[q1.concentration.top_payer]});
  assert.equal(failed.gross_base_units,'1241279774');
  assert.equal(failed.would_meet_q2_gate,false);
  assert.equal(failed.margin_to_gate_base_units,'-2258720226');
  assert.equal(recomputeQ1(q1,{rails:q1.rails.map(r=>r.rail_id)}).top_payer_share_e18,'0');
  const sample = gross => recomputeQ1({payments:[{...q1.payments[0],gross_base_units:gross}]});
  assert.equal(sample('3500000000').would_meet_q2_gate,true);
  assert.equal(sample('3499999999').would_meet_q2_gate,false);
  assert.equal(sample('922337203685477580799').margin_to_gate_base_units,'922337203681977580799');
});

test('four rules, eleven datasets, full payout vectors and 90 confirmation days', () => {
  const cases = {...phase.real_q1.scenarios, operator_counterfactual:phase.real_q1.operator_counterfactual, ...phase.stress};
  assert.equal(Object.keys(cases).length,11);
  for (const [scenario,source] of Object.entries(cases)) {
    const result = compareMechanisms(phase,{scenario});
    assert.deepEqual(result.mechanisms, source.mechanisms);
    assert.equal(result.pool_atto_fil,phase.payout_model.pool_atto_fil);
  }
  for (let days=1;days<=90;days++) {
    const {delay} = compareMechanisms(phase,{days});
    assert.equal(delay.breakeven_day,56);
    assert.equal(BigInt(delay.hold_minus_immediate_atto_fil)>=0n,days>=56);
  }
  assert.throws(()=>compareMechanisms(phase,{days:91}));
  assert.throws(()=>compareMechanisms(phase,{scenario:'unknown'}));
});

test('web exports: attestation text, signer recovery, file names and relative paths', async () => {
  globalThis.matchMedia ??= () => ({matches:false}); // ui.js reads it once at import
  const {signObjection} = await import('../web/receipts.js');
  const signer = '0x' + '11'.repeat(20);
  const s = await signObjection(bundle,{address:signer, chainId:314, sign:async () => '0x' + '11'.repeat(32) + '22'.repeat(32) + '1b'});
  const text = formatObjectionMarkdown(bundle,await verifyReceipt(bundle));
  assert.equal(s.objectionSha256,createHash('sha256').update(text).digest('hex'));
  assert.equal(s.message,['Apsidal Objection Attestation','','Rail: 2570','Rail chain ID: 314',`Read at epoch: ${bundle.pinned_epoch}`,
    `Bundle SHA-256: ${bundle.digest.sha256}`,`Objection SHA-256: ${s.objectionSha256}`,`Signer: ${signer}`,'Wallet chain ID: 314',
    `Signed at: ${s.signedAt}`,'','Off-chain signature. No transaction and no gas.'].join('\n'));
  assert.notEqual(s.recovered,signer);
  const source = name => read('web/' + name).toString(), inspector = source('inspector.js');
  for (const name of ['apsidal_dispute_2570.md','apsidal_bundle_2570.json','apsidal_dispute_${r.rail_id}.md','apsidal_bundle_${r.rail_id}.json']) assert.ok(inspector.includes(name),name);
  assert.ok(source('app.js').includes("save('apsidal_receipt_verification.json'"));
  // Only deliberate outbound navigation may leave the subfolder. Assets
  // must still resolve locally and no URL may be root-relative.
  const html = source('index.html'), outbound = html.match(/<a\b[^>]*\bhref="https?:[^>]+>/g) ?? [];
  assert.equal(outbound.length,8);
  for (const link of outbound) {
    assert.match(link,/href="https:\/\/(?:github\.com|filecoin\.blockscout\.com)\//);
    assert.match(link,/target="_blank" rel="noopener noreferrer"/);
  }
  assert.doesNotMatch(html,/\b(?:href|src)=["']\/|\bsrc=["']https?:/i);
  assert.equal(html.match(/\bhref=["']https?:/gi)?.length,outbound.length);
  for (const name of ['app.js','inspector.js','wallet.js','ui.js']) assert.doesNotMatch(source(name),/(?:fetch|import)\(?\s*['"`]\//);
});

// Independent vectors from ethers and the published personal_sign example.
const vectors = [
  ['Apsidal · FIL 1', '0xf3b45f781096d8e58ba7dfc1a1e40e84995d5a587b23c3fc62bfa16b6de36fd670ab847a7c594c5d8dfe54f8fb3e931b6df60f4a77529952d8a08914685947791b',
    '0x394fbb6d01363671ce38601b634006d86e7b55c1'],
  ['Some data', '0xb91467e570a6466aa9e9876cbcd013baba02900b8979d43fe208a4a4f339f5fd6007e74cd82e037b800186422fc2da167c747ef045e5d18a5f5d4300f8e1a0291c',
    '0x2c7536e3605d9c16a7a3d7b1898e529396a65c23'],
];

test('EIP-191 recovers both message parities with v = 0/1 and 27/28', () => {
  for (const [parity,[message,signature,signer]] of vectors.entries()) {
    assert.equal(recover(message,signature),signer);
    assert.equal(recover(message,signature.slice(0,-2) + '0' + parity),signer);
    assert.notEqual(recover(message + ' ',signature),signer);
  }
});

test('reject malformed signatures, non-message recovery IDs and noncanonical scalars', () => {
  const [message,signature] = vectors[0];
  const order = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
  const r = BigInt(signature.slice(0,66)), s = BigInt('0x' + signature.slice(66,130));
  const word = n => n.toString(16).padStart(64,'0');
  const encode = (a,b,v = '1b') => '0x' + word(a) + word(b) + v;
  for (const bad of [null,undefined,[signature],{},'',signature.slice(2),signature.slice(0,-2),signature + '00',
    signature.replace('f','z'),encode(0n,s),encode(r,0n),encode(order,s),encode(r,order),
    encode(r,order - s,'1c'),encode(r,order/2n + 1n),encode(5n,s),
    ...['02','1a','1d','25','ff'].map(v => encode(r,s,v))]) assert.equal(recover(message,bad),null);
  assert.equal(recover(null,signature),null);
});

test('personal_sign receives UTF-8 bytes as hex followed by the address', () => {
  const [message,,address] = vectors[0];
  for (const text of [message,'line 1\nline 2','0xabcd','']) {
    assert.deepEqual(personalSignParams(text,address),['0x' + Buffer.from(text,'utf8').toString('hex'),address]);
  }
});

test('EIP-55 checksums match the published mixed-case addresses', () => {
  for (const address of ['0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed','0xfB6916095ca1df60bB79Ce92cE3Ea74c37c5d359',
    '0xdbF03B407c01E7cD3CBea99509d93f8DDDC8C6FB','0xD1220A0cf47c7B9Be7A2E6BA89F429762e7b9aDb']) {
    assert.equal(checksum(address.toLowerCase()),address);
    assert.equal(checksum(address),address);
  }
  for (const bad of [null,'','0x1234','0x' + 'x'.repeat(40)]) assert.throws(() => checksum(bad),TypeError);
});
