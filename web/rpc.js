// Live, read-only requests to Filecoin mainnet RPC and the payment indexers. The page calls syncLedger once on load.
// Everything else runs when a visitor asks for it. ?offline=1 sets network.offline, and then nothing is sent.
export const CHAIN = 314;
export const PAY = '0x23b1e018f08bb982348b15a86ee926eebf7f4daa';
export const SRA = '0x0339f205314c8210af7cb075d1a96d012e7896a9';
export const SELECTORS = {'getRail(uint256)':'0x22e440b3', 'bindingOf(address,address)':'0x3b24ceaf'};
export const RPCS = [{name:'GLIF', url:'https://api.node.glif.io/rpc/v1'}, {name:'dRPC', url:'https://filecoin.drpc.org'}];
export const ZERO = '0x' + '0'.repeat(40);
const INDEXER = 'https://fpvindexer.fidl.tech', RAILS = 'https://api.filecoin.io/v1/mainnet/rails';
const INACTIVE = '0xd87df04d'; // RailInactiveOrSettled(uint256)
const WAIT = 15000;
export const network = {offline:false};

export class SourceError extends Error {}
export class ChainError extends Error {}
export const rpcName = url => RPCS.find(r => r.url === url)?.name ?? new URL(url).host;
export const utcOf = epoch => new Date((1598306400 + Number(epoch) * 30) * 1000).toISOString().replace('.000','');

async function read(url,body) {
  if (network.offline) throw new SourceError('Offline mode is on, so nothing was sent');
  const host = new URL(url).host;
  let response;
  try {
    response = await fetch(url,{method:body ? 'POST' : 'GET', body:body && JSON.stringify(body),
      headers:body ? {'Content-Type':'application/json'} : {}, signal:AbortSignal.timeout(WAIT),
      credentials:'omit', referrerPolicy:'no-referrer', cache:'no-store'});
  } catch (error) {
    throw new SourceError(error.name === 'TimeoutError' ? `${host} took longer than ${WAIT / 1000} seconds` : `${host} could not be reached`);
  }
  let value = null;
  try { value = await response.json(); } catch { /* handled below */ }
  // A JSON-RPC error can arrive with an HTTP error status and still be an answer.
  if (!response.ok && !(body && value && !Array.isArray(value) && value.error)) {
    const error = new SourceError(`${host} answered HTTP ${response.status}`);
    error.status = response.status;
    throw error;
  }
  if (value === null) throw new SourceError(`${host} did not return JSON`);
  return value;
}

// Batches stay at three calls because the public dRPC plan rejects larger ones.
async function rpc(url,calls) {
  const parts = Array.from({length:Math.ceil(calls.length / 3)},(_,i) => calls.slice(i * 3,i * 3 + 3));
  const answers = await Promise.all(parts.map(async part => {
    const body = part.map(([method,params],id) => ({jsonrpc:'2.0', id, method, params}));
    const reply = await read(url,body.length === 1 ? body[0] : body);
    const list = Array.isArray(reply) ? reply : [reply];
    return body.map(({id}) => {
      const answer = list.find(a => a.id === id);
      if (!answer) throw new SourceError(`${new URL(url).host} left a call unanswered`);
      return answer;
    });
  }));
  return answers.flat();
}
const result = answer => {
  if (answer.error || typeof answer.result !== 'string') throw new SourceError(answer.error?.message?.split('\n')[0].slice(0,160) ?? 'The node returned no result');
  return answer.result;
};

// The two public endpoints back each other up. A custom endpoint is never replaced silently.
async function withFallback(url,work) {
  try {
    return {...await work(url), endpoint:url, replaced:null};
  } catch (error) {
    const other = RPCS.some(r => r.url === url) && RPCS.find(r => r.url !== url);
    if (!(error instanceof SourceError) || !other) throw error;
    return {...await work(other.url), endpoint:other.url, replaced:url};
  }
}
async function head(url) {
  const [chain,block] = (await rpc(url,[['eth_chainId',[]],['eth_blockNumber',[]]])).map(result);
  if (Number(chain) !== CHAIN) throw new ChainError(`This endpoint serves chain ${Number(chain)}. Rails are read from Filecoin mainnet, chain ${CHAIN}.`);
  return Number(block);
}

// ABI. Every value used here is one static 32-byte word.
const hex = n => '0x' + n.toString(16);
const word = value => (String(value).startsWith('0x') ? value.slice(2).toLowerCase() : BigInt(value).toString(16)).padStart(64,'0');
const words = (raw,count) => {
  if (!new RegExp(`^0x[0-9a-f]{${count * 64}}$`,'i').test(raw)) throw new SourceError(`Expected ${count} ABI words`);
  return raw.slice(2).toLowerCase().match(/.{64}/g);
};
const toAddress = w => { if (!/^0{24}/.test(w)) throw new SourceError('An ABI address word is malformed'); return '0x' + w.slice(24); };
export const decodeAddress = raw => toAddress(words(raw,1)[0]);
// Same 12-word layout as RailView in FilecoinPayV1 and as the Python decoder in this project.
export function decodeRail(raw) {
  const w = words(raw,12), at = i => toAddress(w[i]), n = i => String(BigInt('0x' + w[i]));
  return {token:at(0), payer:at(1), payee:at(2), operator:at(3), validator:at(4), payment_rate:n(5), lockup_period:n(6),
    lockup_fixed:n(7), settled_up_to:n(8), end_epoch:n(9), commission_rate_bps:n(10), service_fee_recipient:at(11)};
}
export const railCall = id => SELECTORS['getRail(uint256)'] + word(id);
export const bindingCall = (payer,operator) => SELECTORS['bindingOf(address,address)'] + word(payer) + word(operator);
const call = (to,data,epoch) => ['eth_call',[{to,data},hex(epoch)]];

function symbolFrom(raw) {
  try {
    const bytes = raw.slice(2).match(/../g).map(h => parseInt(h,16)), size = bytes.length === 32 ? 32 : bytes[63];
    const text = new TextDecoder().decode(new Uint8Array(bytes.slice(bytes.length === 32 ? 0 : 64).slice(0,size)));
    return text.replace(/[^\x21-\x7e]/g,'').slice(0,12) || 'Token';
  } catch { return 'Token'; }
}

export async function railHistory(id) {
  try {
    return (await read(`${RAILS}/${id}`)).data ?? null;
  } catch (error) {
    if (error.status === 404) return null;
    throw error;
  }
}

// getRail and both bindingOf answers come from one epoch, so the receipt can be replayed as a unit.
export async function readRail(id,url) {
  const history = railHistory(id);
  history.catch(() => {});
  const live = await withFallback(url,async u => {
    const epoch = await head(u) - 2, data = railCall(id);
    const [view] = await rpc(u,[call(PAY,data,epoch)]);
    const proof = {to:PAY, data, epoch, result:view.result ?? null};
    let rail, source = 'getRail';
    if (view.error) {
      if (!String(view.error.data ?? view.error.message).includes(INACTIVE.slice(2))) result(view);
      const past = await history.catch(() => { throw new SourceError('getRail reverts for this rail and its history could not be loaded'); });
      if (!past) return {missing:true, epoch};
      source = 'api.filecoin.io';
      proof.revert = INACTIVE;
      const lower = key => String(past[key]).toLowerCase();
      rail = {token:lower('token'), payer:lower('payer'), payee:lower('payee'), operator:lower('operator'), validator:lower('validator'),
        service_fee_recipient:lower('serviceFeeRecipient'), lockup_period:String(past.lockupPeriod), settled_up_to:String(past.settledUpTo),
        end_epoch:String(past.endEpoch ?? 0), commission_rate_bps:String(past.commissionRateBps)};
    } else rail = decodeRail(proof.result);
    const {token,payer,payee,operator,...terms} = rail;
    const pairs = [['operator',operator],['payee',payee]];
    const answers = (await rpc(u,[...pairs.map(([,second]) => call(SRA,bindingCall(payer,second),epoch)),
      ...(token === ZERO ? [] : [call(token,'0x95d89b41',epoch),call(token,'0x313ce567',epoch)])])).map(result);
    const binding = pairs.map(([role,second],i) => ({to:SRA, data:bindingCall(payer,second), epoch, payer, operator:second,
      second_argument_role:role, result:answers[i], bound_to:decodeAddress(answers[i])}));
    return {epoch, receipt:{
      schema:'apsidal/live-rail/v1', rail_id:String(id), chain_id:CHAIN, epoch, captured_at:new Date().toISOString().slice(0,19) + 'Z',
      rpc_endpoint:u, roles_source:source, roles:{payer,operator,payee,token}, terms,
      token:token === ZERO ? {symbol:'FIL', decimals:18} : {symbol:symbolFrom(answers[2]), decimals:Number(BigInt(answers[3]))},
      payer_equals_operator:payer === operator, onchain_proof:{get_rail:proof, binding_of:binding},
    }};
  });
  return {...live, history};
}

export async function readBalance(address,url) {
  const {value} = await withFallback(url,async u => {
    const [chain,wei] = (await rpc(u,[['eth_chainId',[]],['eth_getBalance',[address,'latest']]])).map(result);
    if (Number(chain) !== CHAIN) throw new ChainError('Not Filecoin mainnet');
    return {value:String(BigInt(wei))};
  });
  return value;
}

// Every rail an address appears on, plus the orchestrator bound to each of its pairs.
export async function scanAddress(address,known,url) {
  const roles = ['payer','operator','payee'], listed = new Map(), cut = [];
  const note = rail => listed.set(rail.rail_id,{...rail, ...listed.get(rail.rail_id), state:rail.state ?? listed.get(rail.rail_id)?.state});
  for (const rail of known) if (roles.some(role => rail[role] === address)) note({...rail, q1:true});
  let complete = true;
  await Promise.all(roles.map(async role => {
    try {
      const page = await read(`${RAILS}?${role}=${address}&limit=25`);
      for (const r of page.data) note({rail_id:String(r.railId), payer:r.payer.toLowerCase(), operator:r.operator.toLowerCase(), payee:r.payee.toLowerCase(), state:r.state});
      if (page.nextCursor) cut.push(role);
    } catch { complete = false; }
  }));
  const rails = [...listed.values()].sort((a,b) => (b.q1 ? 1 : 0) - (a.q1 ? 1 : 0) || Number(b.rail_id) - Number(a.rail_id));
  const key = r => r.payer + r.operator, pairs = new Map();
  for (const r of [...known,...rails]) if (!pairs.has(key(r)) && pairs.size < 15) pairs.set(key(r),r);
  const live = await withFallback(url,async u => {
    const epoch = await head(u) - 2, list = [...pairs.values()];
    const [balance,...bound] = (await rpc(u,[['eth_getBalance',[address,hex(epoch)]],
      ...list.map(r => call(SRA,bindingCall(r.payer,r.operator),epoch))])).map(result);
    return {epoch, balance:String(BigInt(balance)), bound:new Map(list.map((r,i) => [key(r),decodeAddress(bound[i])]))};
  });
  const bindingOf = r => live.bound.get(key(r)) ?? null;
  return {address, epoch:live.epoch, endpoint:live.endpoint, replaced:live.replaced, balance:live.balance, complete, cut,
    rails:rails.map(r => ({...r, bound_to:bindingOf(r)})),
    represented:known.filter(r => bindingOf(r) === address).map(r => r.rail_id)};
}

// Payments after the pinned epoch are appended to the archived rows and compared with the indexer total.
async function newPayments(from,to) {
  const url = page => `${INDEXER}/payments?fromEpoch=${from}&toEpoch=${to}&countsTowardsVolume=true&limit=100&page=${page}`;
  const first = await read(url(1)), pages = Number(first.pagination.pagesCount), rows = [...first.data];
  for (let page = 2; page <= pages; page += 4) {
    const some = await Promise.all(Array.from({length:Math.min(4,pages - page + 1)},(_,i) => read(url(page + i))));
    rows.push(...some.flatMap(p => p.data));
  }
  const unique = new Map(rows.map(r => [r.transactionHash.toLowerCase() + ':' + r.logIndex,r]));
  if (unique.size !== Number(first.pagination.totalCount)) throw new SourceError('The indexer moved while its pages were loading. Try again.');
  return [...unique.values()];
}
// These rows reach the page without a click, so their shape is checked before anything is drawn from them.
const wellFormed = r => /^\d+$/.test(r.rail_id) && /^0x[0-9a-f]{64}$/.test(r.tx_hash) && Number.isSafeInteger(r.epoch) && Number.isSafeInteger(r.log_index) &&
  [r.payer,r.payee,r.operator,r.token].every(a => /^0x[0-9a-f]{40}$/.test(a)) && [r.gross_base_units,r.network_fee_base_units].every(v => /^\d+$/.test(v));
const six = (value,decimals) => decimals >= 6 ? BigInt(value) / 10n ** BigInt(decimals - 6) : BigInt(value) * 10n ** BigInt(6 - decimals);

export async function syncLedger(pinned,url) {
  const last = pinned.quarter.end_epoch_exclusive - 1, stable = new Set(pinned.indexer.parameters.admittedStablecoins);
  const [chain,index] = await Promise.allSettled([withFallback(url,async u => ({head:await head(u)})),(async () => {
    const status = await read(INDEXER + '/status'), upTo = Math.min(Number(status.indexedUpTo),last);
    const [volume,rows] = await Promise.all([read(INDEXER + '/volume/1'),newPayments(pinned.range.to_epoch + 1,upTo)]);
    if (Number(status.chainId) !== CHAIN) throw new ChainError('The indexer does not serve Filecoin mainnet');
    return {upTo, volume, rows};
  })()]);
  if (chain.status === 'rejected') throw chain.reason;
  if (index.status === 'rejected') throw Object.assign(index.reason,{part:'indexer'});
  const node = chain.value, docs = index.value;
  const priced = docs.rows.filter(r => stable.has(r.tokenAddress.toLowerCase()));
  const added = priced.map(r => ({tx_hash:r.transactionHash.toLowerCase(), log_index:Number(r.logIndex), epoch:Number(r.epoch), rail_id:String(r.railId),
    payer:r.payer.toLowerCase(), payee:r.payee.toLowerCase(), operator:r.operator.toLowerCase(), token:r.tokenAddress.toLowerCase(), token_symbol:r.tokenSymbol,
    gross_base_units:String(six(r.totalAmountBaseUnits,r.tokenDecimals)), network_fee_base_units:String(six(r.networkFeeBaseUnits,r.tokenDecimals)),
    status:'indexer_live'})).sort((a,b) => a.epoch - b.epoch || a.log_index - b.log_index || a.tx_hash.localeCompare(b.tx_hash));
  if (!added.every(wellFormed)) throw Object.assign(new SourceError('The indexer returned a malformed payment'),{part:'indexer'});
  const payments = [...pinned.payments,...added], rails = new Map();
  let gross = 0n;
  for (const row of payments) {
    const rail = rails.get(row.rail_id) ?? {rail_id:row.rail_id, payment_count:0, gross:0n, payer:row.payer, operator:row.operator, payee:row.payee,
      token:row.token, payer_equals_operator:row.payer === row.operator};
    rail.payment_count++;
    rail.gross += BigInt(row.gross_base_units);
    gross += BigInt(row.gross_base_units);
    rails.set(row.rail_id,rail);
  }
  const ordered = [...rails.values()].sort((a,b) => a.gross > b.gross ? -1 : 1).map(({gross:sum,...rail}) => ({...rail, gross_base_units:String(sum)}));
  const byPayer = new Map();
  for (const r of ordered) byPayer.set(r.payer,(byPayer.get(r.payer) ?? 0n) + BigInt(r.gross_base_units));
  return {schema:'apsidal/q1-live/v1', captured_at:new Date().toISOString().slice(0,19) + 'Z', chain_id:CHAIN, quarter:pinned.quarter,
    range:{from_epoch:pinned.range.from_epoch, to_epoch:docs.upTo, to_utc:utcOf(docs.upTo)},
    sources:{indexer:INDEXER, rpc:node.endpoint, pinned_snapshot_sha256:pinned.digest.sha256},
    head_epoch:node.head, pinned_to_epoch:pinned.range.to_epoch, added_count:added.length, unpriced_count:docs.rows.length - priced.length,
    indexer_volume_atto_usd:docs.volume.volumeAttoUsd, matches_indexer_volume:gross * 10n ** 12n === BigInt(docs.volume.volumeAttoUsd),
    summary:{payment_count:payments.length, gross_base_units:String(gross), rail_count:ordered.length},
    concentration:{top_payer:[...byPayer].sort(([,a],[,b]) => a > b ? -1 : 1)[0][0],
      payer_equals_operator_rail_ids:ordered.filter(r => r.payer_equals_operator).map(r => r.rail_id)},
    rails:ordered, payments};
}
