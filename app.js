import {bundleDigest, compareMechanisms, recomputeQ1, verifyReceipt} from './verifyReceipt.mjs';
import {bar, delayPlot, fil, fixed, gateScale, ledgerPlot, percent, railPlot, shareDots, stamp} from './charts.js';
import {addressField, apsidalMonument, bench, blocks, ledgerStack, nodePath, paymentMatrix, receiptWave, vault} from './art.js';
import {$, addr, button, calm, esc, grid, heading, isAddress, label, num, roll, save, short, time, toggle} from './ui.js';
import {network, PAY, rpcName, SELECTORS, SRA, syncLedger} from './rpc.js';
import {createInspector, desk, parseQuery, split} from './inspector.js';
import {seal, verifyDocument} from './receipts.js';
import {onWallet, refreshBalance, startWallet, wallet} from './wallet.js';

const root = $('#content'), chassis = $('#chassis');

// Numbers travel in integer base units and always land on the exact value.
const running = new WeakMap();
function count(node, target, render) {
  const to = BigInt(target), from = running.get(node)?.value ?? to;
  cancelAnimationFrame(running.get(node)?.frame);
  const entry = {value:to, frame:0};
  running.set(node,entry);
  if (from === to || calm.matches) { node.innerHTML = render(to); return; }
  const begin = performance.now();
  const step = now => {
    const k = Math.min(1,(now - begin) / 520), eased = 1 - (1 - k) ** 4;
    node.innerHTML = render(k === 1 ? to : from + (to - from) * BigInt(Math.round(eased * 1e6)) / 1000000n);
    if (k < 1) entry.frame = requestAnimationFrame(step);
  };
  entry.frame = requestAnimationFrame(step);
}
const params = new URLSearchParams(location.search), localApi = params.get('source') === 'api';
network.offline = params.get('offline') === '1';
let q1, live, rpc, bundle, phase, inspector, matrix, dotsFor = () => {}, repeatDots = () => {};
let redraw = () => {};
const book = () => live ?? q1;
const dropped = {payers:new Set(), rails:new Set()};
const lab = {scenario:'S3_self_payment_wash', day:30, chart:'total', last:{attack:'S3_self_payment_wash', real:'baseline'}};
const choose = id => { lab.scenario = id; lab.last[Object.hasOwn(phase.stress,id) ? 'attack' : 'real'] = id; };
const pages = {q1:ledger, inspector:arg => openInspector(arg), mechanisms, verify:verifier};
const titles = {q1:'Live Ledger', inspector:'Rail Inspector', mechanisms:'Reward Rules', verify:'Verify Receipt'};
// #/case-2570 stays valid as an address for the archived case.
function routeOf() {
  if (!location.hash.startsWith('#/')) return null;
  const [key,arg] = location.hash.slice(2).split('/');
  if (key === 'case-2570') return {view:'inspector', arg:'2570'};
  return Object.hasOwn(pages,key) ? {view:key, arg:arg ? decodeURIComponent(arg) : null} : null;
}

function markNav(view) {
  const open = Boolean(routeOf());
  for (const link of document.querySelectorAll('nav a')) {
    const current = link.hash === '#/' + view && (open || link.closest('.index'));
    if (current) link.setAttribute('aria-current','page');
    else link.removeAttribute('aria-current');
  }
  document.title = open ? 'Apsidal — ' + titles[view] : 'Apsidal';
}
function render(view,arg = null) {
  markNav(view);
  redraw = () => {};
  root.dataset.view = view;
  root.classList.remove('enter');
  pages[view](arg);
  void root.offsetWidth;
  root.classList.add('enter');
}
function openInspector(arg) {
  if (arg) { try { desk.query = parseQuery(arg); } catch { desk.query = '2570'; } }
  inspector.render();
}
function travel(smooth) {
  const top = chassis.getBoundingClientRect().top + scrollY - $('.top').offsetHeight - 12;
  if (Math.abs(top - scrollY) < 4) return;
  window.scrollTo({top, behavior: smooth && !calm.matches ? 'smooth' : 'instant'});
}
function open({view,arg},smooth) {
  render(view,arg);
  travel(smooth);
}
// A query puts its subject in the address bar and keeps an inspector that is already open in place.
function showQuery(query) {
  const hash = '#/inspector/' + query, inside = root.dataset.view === 'inspector' && routeOf()?.view === 'inspector';
  if (location.hash !== hash) history.pushState(null,'',hash);
  if (!inside) { render('inspector',query); travel(true); return; }
  markNav('inspector');
  inspector.render();
}

// Status line, RPC pill and the switch between live mainnet and the verified Q1 baseline.
// `outage` names the source that failed during the quiet first sync. A failed click reports its own problem instead.
let syncing = false, attempt = 0, outage = '';
function liveNote() {
  const {added_count:added,head_epoch:head,range,quarter,matches_indexer_volume:matches} = live;
  if (!matches) return 'Rows and indexer total differ. Refresh to check again';
  const note = added ? `Synced to head (+${num(added)} new ${added === 1 ? 'payment' : 'payments'})` : 'Up to date with latest mainnet head';
  // The indexer normally trails the head by minutes. Past two hours the line has to say so.
  return Math.min(head,quarter.end_epoch_exclusive - 1) - range.to_epoch > 240 ? `${note}, payments indexed to epoch ${num(range.to_epoch)}` : note;
}
function paintFeed(problem = '') {
  const epoch = num(live ? live.head_epoch : rpc.pinned_epoch), line = (name,note,at = true) => `<i></i><b>${name}</b> ${at ? `<b>EPOCH ${epoch}</b> ` : ''}<span>${esc(note)}</span>`;
  document.documentElement.toggleAttribute('data-live',Boolean(live));
  $('#feed').innerHTML = problem ? `<i class="bad"></i>${esc(problem)}` : live ? line('LIVE MAINNET 314',liveNote()) :
    syncing ? line('CONNECTING TO MAINNET 314','Fetching latest epoch and new settlements…',false) :
    line(localApi ? 'LOCAL API' : 'VERIFIED BASELINE',outage ? `Live ${outage} unavailable — showing SHA-256 verified Q1 baseline` : (network.offline ? 'Offline mode, ' : '') + '4 of 4 SHA-256 digests match');
  $('#sync').innerHTML = roll(syncing ? 'Syncing…' : problem || outage ? 'Retry live sync' : 'Refresh live');
  $('#sync').disabled = syncing;
  $('#pinned').hidden = !live;
  $('#bench-epoch').textContent = epoch;
  $('#foot-epoch').textContent = epoch;
  paintPill();
}
// The pill names the newest epoch this page has read from mainnet, in the ledger or the inspector.
function paintPill() {
  const synced = live?.head_epoch ?? 0, head = Math.max(synced,desk.head), epoch = num(rpc.pinned_epoch);
  $('#rpc-pill').classList.toggle('on',head > 0);
  $('#rpc-epoch').textContent = head ? num(head) : syncing ? 'Syncing…' : epoch;
  $('#rpc-pill').title = !head ? syncing ? 'Connecting to Filecoin mainnet' : `Verified Q1 baseline at epoch ${epoch}${outage ? ` — live ${outage} unavailable` : ''}` :
    head > synced ? `Last mainnet read at epoch ${num(head)} via ${rpcName(desk.via)}` : `Live Filecoin mainnet head at epoch ${num(head)} via ${rpcName(live.sources.rpc)}`;
}
function useLedger(next) {
  live = next;
  matrix.load(book().payments);
  paintFacts();
  paintFeed();
  refreshView();
}
// New data can land while someone is typing, signing or filtering. Only the ledger is rebuilt, and focus, filters and open notes stay put.
function refreshView() {
  const view = root.dataset.view;
  if (view === 'inspector') return inspector.refresh();
  if (view !== 'q1') return repeatDots();
  const at = document.activeElement, row = at.closest('tr[id]'), chart = at.dataset.chart, notes = root.querySelector('details').open;
  const spot = !root.contains(at) || at === root ? null : at.id ? '#' + at.id : row ? `#${row.id} .${at.classList[1]}` : chart ? `[data-chart="${chart}"]` : null;
  root.classList.remove('enter');
  ledger();
  root.querySelector('details').open = notes;
  if (spot) $(spot)?.focus({preventScroll:true});
}
// The first sync starts by itself and fails quietly. It never sends a saved wallet address, so balances wait for a click.
async function syncMainnet({auto = false} = {}) {
  const ticket = ++attempt;
  if (!auto) network.offline = false;
  syncing = true;
  outage = '';
  paintFeed();
  let problem = '';
  try {
    if (auto && navigator.onLine === false) throw new Error('This device is offline');
    const next = await syncLedger(q1,desk.endpoint);
    if (ticket !== attempt) return;
    syncing = false;
    useLedger(next);
    if (!auto) refreshBalance();
  } catch (error) {
    if (ticket !== attempt) return;
    syncing = false;
    if (auto) outage = error.part ?? 'RPC';
    else problem = `${error.message.replace(/\.$/,'')}. ${live ? 'The last live read stays open.' : 'The verified Q1 baseline stays open.'}`;
    paintFeed(problem);
  }
}
function showBaseline() {
  attempt++;
  syncing = false;
  outage = '';
  desk.head = 0;
  useLedger(null);
}

// Figures in the static page come from the open ledger. Payments added after the baseline are counted, never called verified.
function paintFacts() {
  const data = book(), {payment_count:count,gross_base_units:gross} = data.summary, total = q1.summary.payment_count, cover = rpc.quarter_coverage, matched = cover.rpc_verified_count;
  const open = cover.unmatched_count + rpc.retained_window.mismatched_count, large = data.rails.find(r => r.rail_id === '3572'), sum = fixed(gross,6,2) + ' axlUSDC';
  const facts = {
    totals:live?.added_count ? `${num(count)} live Q1 payments — ${sum} — ${num(total)} verified, ${num(live.added_count)} new` : `${num(total)} verified Q1 payments — ${sum} — ${num(open)} discrepancies`,
    rail3572:`Rail 3572 — $${fixed(BigInt(large.gross_base_units) / 1000n,6,1)}K`,
    proof:`GLIF logs matched ${num(matched)} listed payments at the pinned epoch. Filfox records matched the other ${num(total - matched)}.`,
    sources:`${num(matched)} GLIF + ${num(total - matched)} Filfox verified`,
  };
  for (const node of document.querySelectorAll('[data-fact]')) node.textContent = facts[node.dataset.fact];
  // On a phone this line wraps between its parts, never inside one.
  for (const node of document.querySelectorAll('.totals')) node.innerHTML = facts.totals.split(' — ').map(part => `<span>${esc(part)}</span>`).join(' — ');
}

async function start() {
  const sources = [['mainnet_q1_snapshot','q/1'],['rpc_verification_proof','rpc-proof'],
    ['case_2570_bundle','cases/2570'],['phase2_mechanisms','mechanisms']];
  [q1,rpc,bundle,phase] = await Promise.all(sources.map(async ([name,path]) => {
    const response = await fetch(localApi ? './api/v1/' + path : './data/' + name + '.json');
    if (!response.ok) throw new Error('Cannot load ' + name);
    const data = await response.json();
    if (await bundleDigest(data) !== data.digest.sha256) throw new Error('Digest mismatch in ' + name);
    return data;
  }));
  if (phase.real_q1.source_sha256 !== q1.digest.sha256 || rpc.pinned_epoch !== q1.pinned_tipset.height ||
      bundle.pinned_epoch !== rpc.pinned_epoch || rpc.chain_id_from_rpc !== q1.chain_id) {
    throw new Error('Inconsistent baseline set');
  }
  // The live reader must ask the same contracts, in the same way, as the pinned proof.
  if (PAY !== rpc.contracts.filecoin_pay || SRA !== rpc.contracts.service_rewards_actor ||
      Object.entries(SELECTORS).some(([name,selector]) => rpc.selectors[name] !== selector)) throw new Error('Contract set differs from the pinned proof');
  const report = await verifyReceipt(bundle);
  if (!report.ok) throw new Error('Case bundle failed at ' + report.first_mismatch.path);
  paintFacts();
  const title = $('#matrix-title'), note = $('#matrix-note'), idle = {};
  matrix = paymentMatrix($('#payment-matrix'), q1.payments, row => {
    title.textContent = row ? fixed(row.gross_base_units,6,2) + ' axlUSDC' : idle.title;
    note.textContent = row ? `Rail ${row.rail_id}, ${short(row.tx_hash)}` : idle.note;
  });
  dotsFor = (keep,line) => {
    repeatDots = () => dotsFor(keep,line);
    const kept = book().payments.filter(keep), by = status => kept.filter(row => row.status === status).length;
    Object.assign(idle,{title:`${num(kept.length)} ${kept.length === 1 ? 'payment' : 'payments'}`, note:line});
    title.textContent = idle.title;
    note.textContent = line;
    $('#matrix-rpc').textContent = by('rpc_verified');
    $('#matrix-index').textContent = by('indexer_only');
    $('#matrix-new').textContent = by('indexer_live');
    $('#matrix-new').closest('li').hidden = !live;
    $('#payment-matrix').setAttribute('aria-label',`${idle.title} in block order. ${num(by('rpc_verified'))} matched in GLIF logs, ${num(by('indexer_only'))} in Filfox records.`);
    matrix.keep(row => keep(row) ? 1 : 0);
  };
  inspector = createInspector({root, show:showQuery, onRead:paintPill, state:{bundle, proof:rpc, report, pinned:q1, ledger:book, dots:(keep,line) => dotsFor(keep,line)}});
  wallet.endpoint = () => desk.endpoint;
  onWallet(() => $('#check-wallet')?.setAttribute('aria-pressed',desk.query === wallet.address));
  startWallet();
  paintFeed();
  $('#sync').onclick = () => syncMainnet();
  $('#pinned').onclick = showBaseline;
  vault($('#art-vault'), q1.payments.slice(-120).map(row => row.tx_hash.slice(2)));
  if (location.hash.startsWith('#/') && !routeOf()) history.replaceState(null,'','#/q1');
  const first = routeOf();
  render(first?.view ?? 'q1',first?.arg);
  // The verified baseline is on screen. Live data follows unless the address asks for the local API or offline mode.
  if (!localApi && !network.offline) syncMainnet({auto:true});
  if (first) { await document.fonts.ready; travel(false); }
  else if (location.hash === '#proof') $('#proof').scrollIntoView({behavior:'instant'});
  window.addEventListener('hashchange',() => {
    const route = routeOf();
    if (route) { open(route,true); root.focus({preventScroll:true}); }
    else markNav(root.dataset.view);
  });
  document.addEventListener('click',event => {
    const link = event.target.closest('a[href^="#/"]');
    if (!link || event.metaKey || event.ctrlKey) return;
    if (link.dataset.act === 'rules') choose('S3_self_payment_wash');
    if (link.hash === location.hash) { event.preventDefault(); open(routeOf(),true); }
  });
  $('#hero-query').onsubmit = event => {
    event.preventDefault();
    try { inspector.run(parseQuery($('#hero-ask').value)); $('#hero-note').textContent = ''; }
    catch (error) { $('#hero-note').textContent = error.message; $('#hero-ask').focus(); }
  };
  for (const node of document.querySelectorAll('[data-hero]')) node.onclick = () => inspector.run(node.dataset.hero);
  $('#rpc-pill').onclick = () => { if (routeOf()?.view !== 'inspector') location.hash = '#/inspector'; setTimeout(() => $('#endpoint')?.focus({preventScroll:true}),60); };
  let width = innerWidth;
  window.addEventListener('resize',() => { if (innerWidth !== width) { width = innerWidth; redraw(); } });
}

function ledger() {
  const {payers,rails} = dropped, data = book();
  const top = data.concentration.top_payer, overlap = data.concentration.payer_equals_operator_rail_ids;
  const deadlines = ['Registration cutoff','Quarter closes','Posting closes','Finalization'];
  const milestones = q1.milestones.slice(1), day = utc => Math.round((Date.parse(utc) - Date.parse(milestones[0].utc)) / 864e5);
  const span = day(milestones.at(-1).utc);
  root.innerHTML = heading('Live ledger','Toggle off any payer or rail below to see how total volume and the $3,500 Q2 bar move in real time.',
    live ? button('live-json','Ledger JSON') : `<a class="btn line" href="./data/mainnet_q1_snapshot.json" download="mainnet_q1_snapshot.json">${roll('Baseline JSON')}</a><a class="btn line" href="./data/rpc_verification_proof.json" download="rpc_verification_proof.json">${roll('RPC proof JSON')}</a>`) + `
    <div class="kpi">
      <section class="kpi-main" aria-labelledby="gross-label">
        <div class="label"><h4 id="gross-label">Gross volume, axlUSDC</h4><span id="count"></span></div>
        <p class="figure" id="gross"></p>
        <p id="gate" role="status"></p>
        <div id="gate-scale"></div>
        <dl class="proofline"><div><dt>GLIF RPC matched</dt><dd id="coverage"></dd></div><div><dt>Share of volume</dt><dd id="coverage-share"></dd></div></dl>
      </section>
      <section class="kpi-plot">
        <div class="label"><h4 id="plot-title"></h4><div class="switch" role="group" aria-label="Chart"><button type="button" data-chart="total">Cumulative</button><button type="button" data-chart="rails">By rail</button></div></div>
        <div id="volume-plot"></div>
      </section>
    </div>
    <div class="controls" role="group" aria-label="Volume filters">
      <button type="button" id="all-q1" aria-pressed="true">All Q1</button>
      <button type="button" id="exclude-top" aria-pressed="false">Hide top payer</button>
      <button type="button" id="exclude-overlap" aria-pressed="false">Hide self-paid</button>
      <button type="button" id="reset">Reset</button>
      <p id="filter-note"></p>
    </div>
    <table class="rails">
      <thead><tr><th>Rail</th><th>Payer</th><th>Operator</th><th class="n">Payments</th><th class="n">Gross, axlUSDC</th><th>Share of counted volume</th></tr></thead>
      <tbody>${data.rails.map((r,i) => `<tr id="rail-${r.rail_id}">
        <td>${toggle('rail-tog','Include rail ' + r.rail_id,r.rail_id)}</td>
        <td>${toggle('payer-tog',`Include payer ${r.payer} on all rails, row ${i+1}`,addr(r.payer))}</td>
        <td data-field="Operator">${addr(r.operator)}${r.payer_equals_operator?'<em class="same">Same as payer</em>':''}</td>
        <td class="n" data-field="Payments">${num(r.payment_count)}</td>
        <td class="n" data-field="axlUSDC">${fixed(r.gross_base_units)}</td>
        <td class="share"><div></div></td></tr>`).join('')}</tbody>
    </table>
    <div class="closing">
      <section class="concentration" id="concentration" aria-label="Concentration"></section>
      <section class="dates">
        ${label('Q1 close, ' + milestones[0].utc.slice(0,4), `<span>Each step at ${milestones[0].utc.slice(11,16)} UTC</span>`)}
        <ol>${Array.from({length:span+1},(_,i) => {
          const at = milestones.findIndex(m => day(m.utc) === i);
          return at < 0 ? '<li class="day" aria-hidden="true"></li>' : `<li class="mile" title="${esc(milestones[at].note)}"><b>${stamp(milestones[at].utc)}</b><span>${deadlines[at]}</span></li>`;
        }).join('')}</ol>
      </section>
    </div>
    <details class="more"><summary>Sources and limits</summary><div>
      <p>${live ? `Payments run to ${time(data.range.to_utc)}. ${data.matches_indexer_volume ? 'Every row adds up to the indexer total.' : 'Rows and indexer total differ.'}` : `The verified Q1 baseline ends at ${time(data.range.to_utc)}.`} Hiding a payer removes all of its rails. Self-paid means payer and operator are the same address, which alone cannot establish ownership.</p>
      <p>The model tests Q1 volume against the $3,500 target. The first gate check follows Q2.</p>
      ${live ? `<p>${num(live.added_count)} payments after epoch ${num(live.pinned_to_epoch)} come from the FPV indexer. They have not been matched with node logs in this browser.${live.unpriced_count ? ` ${num(live.unpriced_count)} payments in other tokens need a price and are left out.` : ''}</p>` : ''}
      <p>GLIF confirmed ${rpc.quarter_coverage.rpc_verified_count} of the ${q1.summary.payment_count} baseline payments. Filfox matched the remaining ${q1.summary.payment_count-rpc.quarter_coverage.rpc_verified_count} listed payments outside RPC coverage. An explorer check cannot detect an omitted payment.</p>
      <p>The RPC calls use the binding at epoch ${num(rpc.pinned_epoch)}. Chain head was ${num(rpc.head_epoch)}. The baseline contains no inclusion proofs.</p></div>
    </details>`;
  const flip = (set,key) => set.has(key) ? set.delete(key) : set.add(key);
  const rows = data.rails.map(r => {
    const el = $('#rail-' + r.rail_id), payer = el.querySelector('.payer-tog'), rail = el.querySelector('.rail-tog');
    payer.onclick = () => { flip(payers,r.payer); update(); };
    rail.onclick = () => { flip(rails,r.rail_id); update(); };
    return {r,el,payer,rail};
  });
  const clear = () => { payers.clear(); rails.clear(); update(); };
  $('#exclude-top').onclick = () => { flip(payers,top); update(); };
  $('#exclude-overlap').onclick = () => {
    const restore = overlap.every(id => rails.has(id));
    for (const id of overlap) restore ? rails.delete(id) : rails.add(id);
    update();
  };
  $('#reset').onclick = clear;
  $('#all-q1').onclick = clear;
  function update() {
    const sum = recomputeQ1(data,{payers,rails});
    const filtered = sum.excluded_count > 0, pass = sum.would_meet_q2_gate;
    count($('#gross'),sum.gross_base_units,split);
    $('#count').textContent = num(sum.payment_count) + ' payments';
    $('#gate').innerHTML = `<strong class="stamp ${pass?'pass':'fail'}">${pass?'Would meet Q2 gate':'Below Q2 gate'}</strong>
      <span>${fixed(BigInt(sum.margin_to_gate_base_units) < 0n ? -BigInt(sum.margin_to_gate_base_units) : sum.margin_to_gate_base_units,6,2)} ${pass?'above':'under'} the $3,500 target</span>`;
    $('#coverage').textContent = `${sum.rpc_verified_count} / ${sum.payment_count}`;
    $('#coverage-share').textContent = percent(sum.rpc_verified_volume_share_e18);
    const noTop = payers.has(top), noOverlap = overlap.every(id => rails.has(id));
    $('#all-q1').setAttribute('aria-pressed',!filtered);
    $('#exclude-top').setAttribute('aria-pressed',noTop);
    $('#exclude-overlap').setAttribute('aria-pressed',noOverlap);
    $('#reset').disabled = !filtered;
    $('#filter-note').textContent = filtered ? `${fixed(sum.excluded_gross_base_units,6,2)} left out` : '';
    for (const {r,el,payer,rail} of rows) {
      const paid = !payers.has(r.payer), counted = paid && !rails.has(r.rail_id);
      payer.setAttribute('aria-checked',paid);
      rail.setAttribute('aria-checked',counted);
      rail.disabled = !paid;
      el.classList.toggle('excluded',!counted);
      const share = sum.rail_shares_e18[r.rail_id] ?? '0';
      el.querySelector('.share div').innerHTML = bar(share) + `<span>${counted?percent(share):'Out'}</span>`;
    }
    $('#concentration').innerHTML = `<div><h4>Single-payer concentration</h4><strong>${percent(sum.top_payer_share_e18)}</strong>
        <p>${sum.top_payer?'Payer ' + addr(sum.top_payer):'No payments counted'}</p></div>
      <div><h4>payer == operator</h4><strong>${percent(sum.payer_equals_operator_share_e18)}</strong><p>Address overlap only</p></div>`;
    dotsFor(row => !payers.has(row.payer) && !rails.has(row.rail_id),filtered ? `${sum.excluded_count} left out of the total` : 'One dot each, in block order');
    redraw = () => {
      const scale = $('#gate-scale');
      scale.innerHTML = gateScale(sum.gross_base_units,sum.q2_gate_target_base_units,scale.clientWidth);
      const total = lab.chart === 'total';
      for (const node of root.querySelectorAll('[data-chart]')) node.setAttribute('aria-pressed',node.dataset.chart === lab.chart);
      $('#plot-title').innerHTML = (total ? 'Cumulative volume' : 'Volume by rail') + `<small>axlUSDC${total && filtered ? ', all rails dashed' : ''}</small>`;
      (total ? ledgerPlot : railPlot)($('#volume-plot'),data,sum.rail_shares_e18);
    };
    redraw();
  }
  for (const node of root.querySelectorAll('[data-chart]')) node.onclick = () => { lab.chart = node.dataset.chart; redraw(); };
  if (live) $('#live-json').onclick = async () => save('apsidal_q1_live_ledger.json',JSON.stringify(await seal(live),null,1));
  update();
}

function mechanisms() {
  const sets = {
    attack:['Attack simulations',Object.fromEntries(Object.keys(phase.stress).map((id,i) => [id,['Healthy network','Single whale','Self-pay loop','25 fake wallets','Delayed data','New entrant'][i]]))],
    real:['Real mainnet filters',{baseline:'All Q1 payments', drop_top_payer:'No top payer', drop_self_overlap_rails:'No self-paid', drop_rail_2570:'No rail 2570', operator_counterfactual:'Split operators'}],
  };
  const realTitles = {baseline:'All Q1 payments', drop_top_payer:'Q1 without the top payer', drop_self_overlap_rails:'Q1 without self-paid rails', drop_rail_2570:'Q1 without rail 2570',
    operator_counterfactual:'Each operator as its own orchestrator'};
  const rules = {raw_fpv:['Raw FPV','Counts current volume'],retention_capped_fpv:['Retention capped','Caps new volume per orchestrator'],
    concave_payer_cap:['Concave payer cap','Square root after a payer cap'],bonded_quorum_hybrid:['Bonded quorum hybrid','Bond, quorum and fee multiple']};
  const model = Object.values(phase.stress).find(s => s.days), p = phase.parameters;
  root.innerHTML = heading('Reward rules','Pick an attack simulation or a real mainnet filter to see how four candidate formulas split rewards and block wash trading.',
    `<a class="btn line" href="./data/phase2_mechanisms.json" download="phase2_mechanisms.json">${roll('Rules JSON')}</a>`) + `
    <div class="scenarios">
      <div class="scenario-mode" role="group" aria-labelledby="mode-label"><p id="mode-label">Scenario type</p>${Object.entries(sets).map(([mode,[name,list]]) =>
        `<button type="button" data-mode="${mode}" aria-pressed="false">${name} (${Object.keys(list).length})</button>`).join('')}</div>
      <div class="scenario-set" id="scenario-set" role="group"></div>
    </div>
    <div class="scenario-note"><h4 id="scenario-title"></h4><p id="rule-note"></p></div>
    <div class="rules" id="matrix"></div>
    <div class="delay">
      <section>
        ${label('Confirmation delay')}
        <p class="figure"><output id="days-label" for="days"></output></p>
        <div class="slider"><input id="days" type="range" min="1" max="90" value="${lab.day}" aria-label="Days to confirm"><p aria-hidden="true"><span>1</span><span>90 days</span></p></div>
        <dl id="impact"></dl>
        <p class="delta" id="delta" role="status"></p>
      </section>
      <section>
        ${label('Misallocated FIL','<span class="legend"><i class="hold"></i>Hold previous shares<i class="now"></i>Recompute at once</span>')}
        <div id="delay-plot"></div>
      </section>
    </div>
    <details class="more"><summary>Rule parameters and payout assumptions</summary><div>
      <p>The delayed data test omits a settled $${fixed(model.omitted_base_units,6,0)} payment. Immediate recomputation locks in incomplete shares for the quarter. Raw FPV counts current volume. Retention caps new volume at $${fixed(p.newcomer_cap,6,0)} per orchestrator.</p>
      <p>The concave rule sums square roots after a $${fixed(p.payer_cap,6,0)} cap per payer. Overlap without accepted evidence receives ${fixed(p.overlap_credit_bps,2,0)}% credit.</p>
      <p>The hybrid requires a $${fixed(p.min_bond,6,0)} bond and ${p.quorum} matching reports out of three. Credit stops at ${p.fee_multiple} times fees and excludes overlap without evidence.</p>
      <p>The model holds the measured daily mint rate constant over ${num(phase.payout_model.epochs)} epochs. The service pool totals ${fixed(phase.payout_model.pool_atto_fil,18,2)} FIL.</p></div>
    </details>`;
  function updateRules() {
    const scenario = lab.scenario;
    const {mechanisms:results,orchestrators} = compareMechanisms(phase,{scenario});
    const single = orchestrators.length===1, source = phase.stress[scenario], econ = source?.mechanisms;
    const mode = source ? 'attack' : 'real', set = $('#scenario-set');
    if (set.dataset.set !== mode) {
      set.dataset.set = mode;
      set.setAttribute('aria-label',sets[mode][0]);
      set.innerHTML = Object.entries(sets[mode][1]).map(([id,name]) => `<button type="button" data-scenario="${esc(id)}">${name}</button>`).join('');
      for (const node of set.children) node.onclick = () => { choose(node.dataset.scenario); updateRules(); };
    }
    for (const node of root.querySelectorAll('[data-mode]')) node.setAttribute('aria-pressed',node.dataset.mode === mode);
    for (const node of set.children) node.setAttribute('aria-pressed',node.dataset.scenario === scenario);
    const holders = orchestrators.map(name => name.replace(/^operator:/,''));
    $('#matrix').innerHTML = Object.entries(results).map(([id,r]) => {
      const money = econ?.[id]?.economics, best = r.shares_e18.reduce((a,x,i) => BigInt(x) > BigInt(r.shares_e18[a]) ? i : a,0);
      let main, second;
      if (money) {
        const gain = BigInt(money.marginal_reward_atto_fil);
        main = ['Gain (FIL)',gain > 0n ? '+' + fil(gain) : '0',gain > 0n ? 'hot' : 'zero',fixed(gain,18) + ' FIL'];
        second = ['Breakeven (USD/FIL)',money.breakeven_micro_usd_per_fil ? '$' + fixed(money.breakeven_micro_usd_per_fil,6,6) : 'No gain'];
      } else if (single) {
        main = ['Payout (FIL)',fil(r.payouts_atto_fil[0]),'',fixed(r.payouts_atto_fil[0],18) + ' FIL'];
        second = ['Q2 target',r.credited_would_meet_q2_gate?'Met':'Below',r.credited_would_meet_q2_gate?'pass':'fail'];
      } else {
        main = ['Largest share',percent(r.shares_e18[best]),'',fixed(r.payouts_atto_fil[best],18) + ' FIL'];
        second = ['Held by',short(holders[best])];
      }
      return `<section title="${esc(id)}"><header><h5>${rules[id][0]}</h5><p>${rules[id][1]}</p></header>
        ${shareDots(r.shares_e18)}
        <ul>${r.shares_e18.map((share,i) => `<li title="${fixed(r.payouts_atto_fil[i],18)} FIL"><i class="o${i}"></i>${esc(short(holders[i]))}<b>${percent(share)}</b></li>`).join('')}</ul>
        <dl><div class="main ${main[2]}"><dt>${main[0]}</dt><dd title="${main[3]}">${main[1]}</dd></div>
          <div><dt>${second[0]}</dt><dd class="${second[2] ?? ''}">${esc(second[1])}</dd></div>
          <div><dt>Credit (USD)</dt><dd>${fixed(r.credited_total_base_units,6,2)}</dd></div></dl></section>`;
    }).join('');
    // Plain notes. Every number in them is read from the results above.
    const share = (id,i = 0) => percent(results[id].shares_e18[i]), gain = id => '+' + fixed(econ[id].economics.marginal_reward_atto_fil,18,0) + ' FIL', usd = value => '$' + fixed(value,6,0);
    const notes = {
      S1:() => 'Every payer comes back with the same volume, so three of the four rules agree on the split.',
      S2:() => `One new payer brings ${usd(source.flows.reduce((v,r) => BigInt(r.current_base_units) > v ? BigInt(r.current_base_units) : v,0n))} of ${usd(results.raw_fpv.credited_total_base_units)}. Its orchestrator gets ${share('raw_fpv')} of rewards on raw volume and ${share('retention_capped_fpv')} under the retention cap.`,
      S3:() => `One operator pays its own rail and loses only the 0.5% fee. Raw volume rewards that loop with ${gain('raw_fpv')}. The bonded rule adds nothing.`,
      S4:() => `The same loop now runs through 25 addresses, so no payer matches its operator. All four rules still pay for it, and the bonded rule adds ${gain('bonded_quorum_hybrid')}.`,
      S5:() => `One indexer misses a settled ${usd(source.omitted_base_units)} payment. Under the bonded rule, two other evaluators put it back.`,
      S6:() => `A new orchestrator arrives with eight real payers. Raw volume gives it ${share('raw_fpv',2)} of rewards, the retention cap ${share('retention_capped_fpv',2)} in its first quarter.`,
    };
    const filterNote = () => {
      const {excluded_count:out,payment_count:left,gross_base_units:gross,excludes} = phase.real_q1.scenarios[scenario], met = Object.values(results).filter(r => r.credited_would_meet_q2_gate).length;
      const what = {baseline:() => `All ${num(left)} payments count, worth ${usd(gross)}.`, drop_top_payer:() => `The top payer made ${num(out)} payments. The other ${num(left)} are worth ${usd(gross)}.`,
        drop_self_overlap_rails:() => `Payer and operator are the same address on rails ${excludes.rails.join(' and ')}. The other rails are worth ${usd(gross)}.`,
        drop_rail_2570:() => `Rail 2570 holds ${num(out)} payments. The other rails are worth ${usd(gross)}.`}[scenario]();
      return `${what} ${met === 4 ? 'All four rules' : met ? `${met} of 4 rules` : 'No rule'} would meet the $3,500 Q2 target. Q1 has one registered orchestrator, which takes the whole pool.`;
    };
    const note = source ? notes[scenario.slice(0,2)]() + ' Simulated network.' :
      (single ? filterNote() : 'A model only. Q1 has a single registered orchestrator, and here each operator competes for the pool.') +
      ` Runs on the verified Q1 baseline, epoch ${num(rpc.pinned_epoch)}.`;
    $('#scenario-title').textContent = source ? source.title : realTitles[scenario];
    $('#rule-note').textContent = note;
  }
  const slider = $('#days');
  function updateDelay() {
    const {delay} = compareMechanisms(phase,{days:lab.day});
    const delta = BigInt(delay.hold_minus_immediate_atto_fil);
    slider.value = lab.day;
    slider.style.setProperty('--at',(lab.day - 1) / 89);
    slider.setAttribute('aria-valuetext',delay.day + (delay.day===1?' day':' days'));
    $('#days-label').innerHTML = delay.day + `<span>${delay.day===1?' day':' days'}</span>`;
    $('#impact').innerHTML = `<div><dt><i class="hold"></i>Hold previous shares</dt><dd>${fil(delay.hold_misallocated_atto_fil)} FIL</dd></div>
      <div><dt><i class="now"></i>Recompute at once</dt><dd>${fil(delay.immediate_misallocated_atto_fil)} FIL</dd></div>`;
    $('#delta').className = 'delta ' + (delta < 0n ? 'pass' : 'fail');
    $('#delta').textContent = `Holding misallocates ${fil(delta < 0n ? -delta : delta)} FIL ${delta<0n?'less':'more'}`;
    redraw = () => delayPlot($('#delay-plot'),model.days,delay,day => { if (day !== lab.day) { lab.day = day; updateDelay(); } });
    redraw();
  }
  for (const node of root.querySelectorAll('[data-mode]')) node.onclick = () => { choose(lab.last[node.dataset.mode]); updateRules(); };
  slider.oninput = () => { lab.day = slider.valueAsNumber; updateDelay(); };
  updateRules();
  updateDelay();
  dotsFor(row => row.status !== 'indexer_live','Input to the real mainnet filters');
}

function verifier() {
  const presets = [
    ['Valid rail 2570 bundle','Original receipt with 11 payments'],
    ['Role mismatch simulation','Operator swapped for the payee'],
    ['Missing payment simulation','One transaction removed'],
  ];
  root.innerHTML = heading('Verify receipt','Paste or drop any Apsidal JSON bundle to recompute its SHA-256 checksum locally — your file never leaves this browser.',button('download-report','Save receipt')) + `
    <div class="verify">
      <section class="intake">
        <div class="presets" role="group" aria-label="Presets">${presets.map(([name,detail],i)=>`<button type="button" data-index="${i}" aria-pressed="false">
          <i></i><span>${name}<small>${detail}</small></span></button>`).join('')}</div>
        <div class="drop" id="drop">
          <div class="label"><h4><label for="paste">Your bundle</label></h4><button type="button" class="link" id="upload">Choose file</button></div>
          <input id="file" type="file" accept=".json,application/json" hidden>
          <textarea id="paste" spellcheck="false" autocapitalize="off" placeholder="Paste a case bundle, a live rail receipt or a signed export. You can also drop a file here. 5 MiB limit."></textarea>
          ${button('run','Verify bundle','solid')}
        </div>
      </section>
      <section id="report" aria-label="Verification result"></section>
    </div>`;
  const panel = $('#report'), area = $('#paste'), input = $('#file'), download = $('#download-report'), drop = $('#drop');
  let version = 0;
  function begin(active) {
    version++;
    for (const node of root.querySelectorAll('[data-index]')) node.setAttribute('aria-pressed',active===node);
    download.disabled = true;
    download.onclick = null;
    panel.innerHTML = '<p class="waiting" role="status">Checking bundle…</p>';
    return version;
  }
  function invalid(message) {
    panel.innerHTML = `<div class="spotlight" role="alert"><h4>Cannot check this input</h4><p class="path">${esc(message)}</p></div>`;
  }
  async function check(value,id) {
    const {report,document:doc,signature} = await verifyDocument(value);
    if (version !== id || !panel.isConnected) return;
    panel.innerHTML = reportHtml(report,doc,signature);
    download.disabled = false;
    download.onclick = () => save('apsidal_receipt_verification.json',JSON.stringify(signature ? {...report,signature} : report,null,2));
    if (matchMedia('(max-width: 960px)').matches && !$('.presets [aria-pressed="true"]')) panel.scrollIntoView({block:'nearest'});
  }
  function runText(id) {
    const text = area.value;
    if (new Blob([text]).size > 5 * 1024 * 1024) return invalid('Bundle exceeds 5 MiB');
    try {
      // Reject decimal and exponent tokens before JSON.parse loses their original form.
      const tokens = text.replace(/"(?:[^"\\]|\\.)*"/g,'');
      if (/\d[.eE]/.test(tokens)) return invalid('Use integers or decimal strings for amounts');
      return check(JSON.parse(text),id);
    } catch {
      invalid('Invalid JSON. Check your file or pasted text.');
    }
  }
  async function readFile(file) {
    if (!file) return;
    const id = begin(null);
    if (file.size > 5 * 1024 * 1024) return invalid('Bundle exceeds 5 MiB');
    try {
      const text = new TextDecoder('utf-8',{fatal:true}).decode(await file.arrayBuffer());
      if (id !== version) return;
      area.value = text;
      runText(id);
    } catch {
      if (id === version) invalid('Cannot read this file as UTF-8');
    }
  }
  for (const node of root.querySelectorAll('[data-index]')) {
    node.onclick = () => {
      const copy = structuredClone(bundle);
      if (node.dataset.index==='1') copy.roles.operator = copy.roles.payee;
      if (node.dataset.index==='2') copy.payments.splice(2,1);
      check(copy,begin(node));
    };
  }
  area.oninput = () => {
    begin(null);
    panel.innerHTML = '<p class="waiting" role="status">Select Verify bundle to check this JSON.</p>';
  };
  $('#run').onclick = () => runText(begin(null));
  $('#upload').onclick = () => input.click();
  input.onchange = () => { const [file] = input.files; readFile(file); input.value = ''; };
  drop.ondragover = event => { event.preventDefault(); drop.classList.add('over'); };
  drop.ondragleave = () => drop.classList.remove('over');
  drop.ondrop = event => { event.preventDefault(); drop.classList.remove('over'); readFile(event.dataTransfer.files[0]); };
  $('[data-index="0"]').click();
  dotsFor(row => row.rail_id === bundle.rail_id,'In the rail 2570 bundle');
}

function reportHtml(report,value,signature) {
  const {ok,first_mismatch:diff,role_checks:checks,coverage_stats:stats,recomputed_totals:totals} = report;
  const info = checks.filter(c=>c.informational);
  const fields = checks.filter(c=>!c.informational).map(c=>({...c,
    check:c.check.replace(' equals getRail','').replace(' names the same pair and orchestrator','')}));
  if (totals) {
    for (const key of ['payment_count','gross_base_units','network_fee_base_units','before_binding_gross_base_units','after_binding_gross_base_units']) {
      const display = x => key==='payment_count'?String(x):fixed(x);
      fields.push({check:key.replace('_base_units','').replaceAll('_',' '),ok:true,expected:display(totals[key]),actual:display(value.totals[key])});
    }
  }
  const format = v => typeof v==='string' ? v : JSON.stringify(v) ?? 'Missing';
  const compact = v => {
    const text = format(v);
    if (text.includes(',') && text.startsWith('0x')) return `<code title="${esc(text)}">${text.split(',').length} addresses</code>`;
    return addr(text);
  };
  const cell = row => `<tr class="${row.ok?'':'different'}">
    <td>${esc(row.check)}</td><td data-field="Expected">${compact(row.expected)}</td>
    <td data-field="Bundle">${compact(row.actual)}</td>
    <td><span class="state ${row.ok?'pass':'fail'}">${row.ok?'Match':'Differs'}</span></td></tr>`;
  const side = (name,v,other) => `<div><h5>${name}</h5>${isAddress(v) && isAddress(other) ? grid(v,other) : `<code class="long">${esc(format(v))}</code>`}</div>`;
  const claimed = report.claimed_sha256, computed = report.computed_sha256, hex = v => /^[0-9a-f]{64}$/.test(v ?? '');
  const digest = (name,v,other,id) => `<div><h5>${name}</h5><div ${id}>${hex(v) ? grid(v,hex(other)?other:undefined,true) : esc(v ?? 'Unavailable')}</div></div>`;
  return `${ok ? `<div class="spotlight clear" role="status"><h4>Checksum verified</h4><p class="path">0 mismatches</p>
      <p>${report.live ? `The raw RPC answers decode to every role and binding in this rail ${esc(value.rail_id)} receipt.` : `${stats.payments} payments, their row digests and every total agree with the bundle.`}</p></div>` :
    `<div class="spotlight" role="alert"><h4>Verification failed. First mismatch:</h4><p class="path">${esc(diff.path)}</p>
      <p>${esc(diff.reason)}</p><div class="sides">${side('Expected',diff.expected,diff.actual)}${side('Found',diff.actual,diff.expected)}</div>${isAddress(diff.expected) && isAddress(diff.actual) ? '<p class="diff-note">White cells highlight characters that differ; outlined cells match.</p>' : ''}</div>`}
    ${signature ? `<div class="seal ${signature.ok ? 'ok' : 'broken'}"><h4>${signature.ok ? 'Signature verified' : 'Signature not verified'}</h4><p>${signature.ok ? 'Signed by' : 'Claims signer'} <code>${esc(signature.signer ?? 'missing')}</code> ${esc(signature.signedAt ?? '')}</p>
      <ul>${signature.checks.map(c => `<li class="state ${c.ok ? 'pass' : 'fail'}">${esc(c.name)}</li>`).join('')}</ul></div>` : ''}
    <div class="digests">
      ${label('SHA-256',`<span class="state ${report.digest_match?'pass':'fail'}">${report.digest_match?'Digests match':'Digests differ'}</span>`)}
      <div class="sides">${digest('Recomputed here',computed,claimed,'id="digest"')}${digest('Claimed in bundle',claimed,computed,'')}</div>
    </div>
    ${fields.length?`<table class="fields"><thead><tr><th>Field</th><th>Expected</th><th>Bundle</th><th>Result</th></tr></thead>
      <tbody>${fields.map(cell).join('')}</tbody></table>`:''}
    ${info.length?`<details class="more"><summary>Published declarations</summary><div>
      <p>Branch differences are informational. The verifier checks whether each declaration reports its match correctly.</p>
      <table class="fields"><thead><tr><th>Branch check</th><th>Expected</th><th>Declared</th><th>Result</th></tr></thead>
        <tbody>${info.map(cell).join('')}</tbody></table></div></details>`:''}
    <p class="aside">This check compares the embedded RPC results with the rest of the file. It cannot authenticate the RPC source.</p>`;
}

function legalDialog() {
  const dialog = $('#legal-dialog');
  let opener;
  for (const button of document.querySelectorAll('.foot [data-legal]')) {
    button.setAttribute('aria-haspopup','dialog');
    button.setAttribute('aria-controls',dialog.id);
    button.onclick = () => {
      opener = button;
      const key = button.dataset.legal;
      $('#legal-title').textContent = $(`.foot-directory [data-legal="${key}"]`).textContent;
      for (const article of dialog.querySelectorAll('article')) article.hidden = article.id !== 'legal-' + key;
      dialog.showModal();
      dialog.scrollTop = 0;
    };
  }
  $('#legal-close').onclick = () => dialog.close();
  dialog.addEventListener('click', event => {
    if (event.target !== dialog) return;
    const b = dialog.getBoundingClientRect();
    if (event.clientX < b.left || event.clientX > b.right || event.clientY < b.top || event.clientY > b.bottom) dialog.close();
  });
  dialog.addEventListener('close', () => opener.focus({preventScroll:true}));
}

// Page furniture and artwork start before the data arrives.
if (localApi || network.offline) $('#rpc-epoch').textContent = '…';
legalDialog();
apsidalMonument($('#art-footer'));
receiptWave($('#wave'));
ledgerStack($('#art-stack'));
addressField($('#art-field'),'0xefa4ddbce66b86b821a5a4238552b6f94c61d3fe','0x9d4f07b948e87941a4bf4ab335d7a7d854843d75');
bench($('#art-bench'));
blocks($('#art-blocks'));
nodePath($('#art-path'));
const menu = $('.menu'), strip = $('#site-nav');
const setMenu = on => { menu.setAttribute('aria-expanded',on); strip.classList.toggle('open',on); menu.textContent = on ? 'Close' : 'Menu'; };
menu.onclick = () => setMenu(menu.getAttribute('aria-expanded') !== 'true');
strip.addEventListener('click',() => setMenu(false));
document.addEventListener('keydown',event => { if (event.key === 'Escape' && strip.classList.contains('open')) { setMenu(false); menu.focus(); } });
const stuck = () => $('.top').classList.toggle('stuck',scrollY > 8);
addEventListener('scroll',stuck,{passive:true});
stuck();
$('.skip').onclick = event => { event.preventDefault(); travel(false); root.focus({preventScroll:true}); };

start().catch(error => {
  $('#feed').textContent = 'Baseline files unavailable';
  $('#rpc-epoch').textContent = 'Unavailable';
  $('#sync').disabled = true;
  root.innerHTML = `<div class="spotlight" role="alert"><h3>Baseline files unavailable</h3><p>${esc(error.message)}</p>
    <p>Serve the complete web directory over HTTP and reload.</p></div>`;
});
