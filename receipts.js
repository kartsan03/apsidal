// Live rail receipts, objection text and off-chain signatures. The case bundle itself is never altered:
// a signature travels in an envelope around it, so the published digest keeps matching.
import {bundleDigest, formatObjectionMarkdown, verifyReceipt} from './verifyReceipt.mjs';
import {recover, toHex} from './eip191.js';
import {bindingCall, decodeAddress, decodeRail, PAY, railCall, SRA, ZERO} from './rpc.js';
import {differing} from './ui.js';

export const LIVE = 'apsidal/live-rail/v1', SIGNED = 'apsidal/signed-objection/v1';
const sha256Text = async text => toHex(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text))));

export async function seal({digest, ...body}) {
  return {...body, digest:{algorithm:'sha256', canonicalization:'apsidal/canonical-json/v1', excludes:['/digest'], sha256:await bundleDigest(body)}};
}
export const withDeclaration = (receipt,operator) => seal({...receipt, declaration:operator ? {declared_operator:operator,
  matches_onchain_operator:operator === receipt.roles.operator} : null});

export function liveMarkdown(r) {
  const {roles,declaration:d} = r, off = d && !d.matches_onchain_operator, bound = call => call.bound_to === ZERO ? 'unbound' : '`' + call.bound_to + '`';
  // Archived reads of the Q1 rails hold only the payer and operator pair.
  const bindings = r.onchain_proof.binding_of;
  return [
    `# Rail ${r.rail_id}: ${off ? 'published operator differs from mainnet' : 'roles on mainnet'}`, '',
    `Chain id: ${r.chain_id}. State read at epoch ${r.epoch} through ${r.rpc_endpoint}.`,
    ...(r.roles_source === 'getRail' ? [] : ['', 'getRail reverts for this settled rail. The roles below come from api.filecoin.io. The bindings are on-chain reads.']), '',
    '| Role | Address |', '|---|---|', `| Payer | \`${roles.payer}\` |`, `| Operator | \`${roles.operator}\` |`, `| Payee | \`${roles.payee}\` |`, `| Token | \`${roles.token}\` |`, '',
    '## Bindings', '', ...bindings.map(call => `- bindingOf(payer, ${call.second_argument_role}): ${bound(call)}`),
    `- Payer and operator are ${r.payer_equals_operator ? 'the same address' : 'different addresses'}.`, '',
    ...(d ? ['## Published operator', '', `- Published: \`${d.declared_operator}\``, `- On chain: \`${roles.operator}\``,
      off ? `- ${differing(d.declared_operator,roles.operator)} of 40 characters differ.` + (d.declared_operator === roles.payee ? ' The published address is the payee of this rail.' : '') : '- The two addresses match.', ''] : []),
    ...(off ? ['## Request', '', `Please correct the published operator for rail ${r.rail_id}, or publish the evidence for the listed address.`, ''] : []),
    '## Repeat this check', '', `- eth_call to \`${PAY}\` with data \`${r.onchain_proof.get_rail.data}\``,
    `- eth_call to \`${SRA}\` with data \`${bindings[0].data}\``, '',
    '## Scope', '', 'This text compares addresses. It makes no claim about ownership or intent.', '',
    `Receipt sha256: \`${r.digest.sha256}\``, '',
  ].join('\n');
}
export const objectionFor = async doc => doc.schema === LIVE ? liveMarkdown(doc) : formatObjectionMarkdown(doc,await verifyReceipt(doc));

const message = (doc,sig) => ['Apsidal Objection Attestation', '', `Rail: ${doc.rail_id}`, `Rail chain ID: ${doc.chain_id}`, `Read at epoch: ${doc.epoch ?? doc.pinned_epoch}`,
  `Bundle SHA-256: ${sig.digestSha256}`, `Objection SHA-256: ${sig.objectionSha256}`, `Signer: ${sig.signer}`, `Wallet chain ID: ${sig.chainId}`, `Signed at: ${sig.signedAt}`, '',
  'Off-chain signature. No transaction and no gas.'].join('\n');

export async function signObjection(doc,wallet) {
  const markdown = await objectionFor(doc);
  const sig = {scheme:'EIP-191 personal_sign', signer:wallet.address, chainId:wallet.chainId, signedAt:new Date().toISOString().slice(0,19) + 'Z',
    digestSha256:doc.digest.sha256, objectionSha256:await sha256Text(markdown)};
  sig.message = message(doc,sig);
  sig.signature = await wallet.sign(sig.message);
  return {...sig, recovered:recover(sig.message,sig.signature)};
}
export const envelope = (doc,markdown,signature) => ({schema:SIGNED, document:doc, objection_markdown:markdown, signature});
export const signedMarkdown = (markdown,s) => markdown + ['', '## Off-chain signature (EIP-191)', '', `- Signer: \`${s.signer}\``, `- Signature: \`${s.signature}\``,
  `- Chain id: ${s.chainId}`, `- Signed at: ${s.signedAt}`, `- Bundle sha256: \`${s.digestSha256}\``, `- Objection sha256: \`${s.objectionSha256}\` (the text above this section)`,
  `- Local check: the signature ${s.recovered === s.signer ? 'recovers' : 'does not recover'} to this signer`, ''].join('\n');

// Same report shape as verifyReceipt, for receipts made from a live query.
async function verifyLive(doc) {
  const checks = [], computed = await bundleDigest(doc), claimed = doc.digest?.sha256 ?? null;
  let first = null;
  const test = (path,check,expected,actual,reason) => {
    const ok = JSON.stringify(expected) === JSON.stringify(actual);
    checks.push({check,ok,expected,actual});
    if (!ok) first ??= {path,expected,actual:actual ?? null,reason};
  };
  try {
    const proof = doc.onchain_proof.get_rail;
    test('/onchain_proof/get_rail/data','getRail calldata',PAY + railCall(doc.rail_id),proof.to + proof.data,'call does not ask the Pay contract for this rail');
    if (doc.roles_source === 'getRail') {
      const chain = decodeRail(proof.result);
      for (const role of ['payer','operator','payee','token']) test('/roles/' + role,'roles.' + role,chain[role],doc.roles[role],`${role} differs from the ${role} returned by getRail`);
    }
    for (const [i,call] of doc.onchain_proof.binding_of.entries()) {
      const role = call.second_argument_role;
      test(`/onchain_proof/binding_of/${i}/data`,`bindingOf calldata (${role})`,SRA + bindingCall(doc.roles.payer,doc.roles[role]),call.to + call.data,'call asks about a different pair');
      test(`/onchain_proof/binding_of/${i}/bound_to`,`bindingOf(payer, ${role})`,decodeAddress(call.result),call.bound_to,'decoded binding differs from the raw return value');
    }
    test('/payer_equals_operator','payer == operator',doc.roles.payer === doc.roles.operator,doc.payer_equals_operator,'flag disagrees with the two addresses');
    if (doc.declaration) test('/declaration/matches_onchain_operator','declaration flag',doc.declaration.declared_operator === doc.roles.operator,doc.declaration.matches_onchain_operator,'flag disagrees with the two addresses');
    if (!first && computed !== claimed) first = {path:'/digest/sha256',expected:computed,actual:claimed,reason:'receipt digest differs from the recomputed digest'};
  } catch (error) {
    first ??= {path:'/',expected:'complete receipt',actual:null,reason:'malformed receipt: ' + error.message};
  }
  return {ok:!first, digest_match:computed === claimed, computed_sha256:computed, claimed_sha256:claimed, first_mismatch:first, role_checks:checks,
    coverage_stats:{payments:0, explorer_matched:0, by_status:{}}, recomputed_totals:null, live:true};
}

// Accepts a case bundle, a live receipt or a signed envelope around either of them.
export async function verifyDocument(value) {
  const signed = value?.schema === SIGNED, doc = signed ? value.document : value;
  const report = doc?.schema === LIVE ? await verifyLive(doc) : await verifyReceipt(doc);
  if (!signed) return {report, document:doc};
  const s = value.signature ?? {}, checks = [], check = (name,ok) => checks.push({name,ok});
  let recovered = null;
  try {
    const markdown = report.ok ? await objectionFor(doc) : value.objection_markdown;
    recovered = recover(s.message,s.signature);
    check('Signed message names this bundle',s.digestSha256 === report.computed_sha256 && s.message === message(doc,s));
    check('Objection text is unchanged',value.objection_markdown === markdown && s.objectionSha256 === await sha256Text(markdown));
    check('Signature recovers to the signer',recovered !== null && recovered === s.signer);
  } catch { check('Signature block is complete',false); }
  return {report, document:doc, signature:{...s, recovered, checks, ok:checks.every(c => c.ok)}};
}
