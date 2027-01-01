// Rail inspector. Rail 2570 opens with pinned evidence. Every other rail is read from mainnet on request.
import {canonicalJson, formatObjectionMarkdown} from './verifyReceipt.mjs';
import {$, addr, button, copyAction, date, differing, esc, grid, heading, isAddress, label, num, roll, save, short, time} from './ui.js';
import {decodeRail, readRail, rpcName, RPCS, scanAddress, utcOf, ZERO} from './rpc.js';
import {envelope, liveMarkdown, seal, signedMarkdown, signObjection, withDeclaration} from './receipts.js';
import {fil, openWallet, parseAddress, wallet} from './wallet.js';
import {bar, fixed} from './charts.js';

export const desk = {endpoint:RPCS[0].url, query:'2570', results:new Map(), signatures:new Map(), busy:null, head:0, via:RPCS[0].url};
const MONTH = 86400n;
// Exact token amount without trailing zeros.
const units = (value,decimals) => {
  const text = String(value).padStart(decimals + 1,'0'), cut = text.length - decimals;
  const whole = BigInt(text.slice(0,cut)).toLocaleString('en-US'), part = text.slice(cut).replace(/0+$/,'');
  return part ? whole + '.' + part : whole;
};
const brief = (value,decimals) => decimals > 6 ? units(BigInt(value) / 10n ** BigInt(decimals - 6),6) : units(value,decimals);
export const split = value => { const [whole,part] = fixed(value).split('.'); return whole + '<span>.' + part + '</span>'; };

export function parseQuery(text) {
  const value = text.trim().replace(/^(rail\s*)?#?\s*(?=\d)/i,m => /^0x/i.test(text.trim()) ? m : '');
  if (/^\d{1,20}$/.test(value)) return String(BigInt(value));
  if (/^0x/i.test(value)) return parseAddress(value);
  throw new Error('Enter a rail ID such as 2570, or a 0x address.');
}

export function createInspector({root, state, show, onRead}) {
  const {bundle,proof,report} = state, q1 = () => state.ledger();

  const toolbar = () => `<form class="query" id="query" novalidate>
      <div class="ask"><label for="ask">Rail ID or address</label><input id="ask" type="text" value="${esc(desk.query)}" maxlength="42" spellcheck="false" autocomplete="off" autocapitalize="off">
        <button type="submit" class="btn solid" id="query-run">${roll('Query mainnet RPC')}</button></div>
      <div class="source"><label for="endpoint">RPC endpoint</label><input id="endpoint" type="url" value="${esc(desk.endpoint)}" spellcheck="false" autocomplete="off">
        <span role="group" aria-label="RPC presets">${RPCS.map(r => `<button type="button" data-rpc="${r.url}" aria-pressed="${r.url === desk.endpoint}">${r.name}</button>`).join('')}</span></div>
      <div class="chips" role="group" aria-label="Quick queries">${[['2570','Role mismatch'],['3572'],['3580'],['2925','Live']].map(([id,name]) =>
        `<button type="button" data-ask="${id}" aria-pressed="${desk.query === id}">${id}${name ? ` <span>${name}</span>` : ''}</button>`).join('')}<button type="button" id="check-wallet" aria-pressed="${desk.query === wallet.address}">Check my wallet</button></div>
      <p class="progress" id="progress" role="status"></p></form>`;

  function say(text,bad = false) {
    const line = $('#progress');
    if (!line) return;
    line.textContent = text;
    line.classList.toggle('bad',bad);
  }
  function endpoint() {
    const text = $('#endpoint')?.value.trim() ?? desk.endpoint;
    const url = URL.canParse(text) ? new URL(text) : null;
    if (!url || !(url.protocol === 'https:' || (url.protocol === 'http:' && ['localhost','127.0.0.1'].includes(url.hostname)))) throw new Error('Use an https RPC URL, or http on localhost.');
    return desk.endpoint = text;
  }

  async function run(text) {
    let query, url;
    try { query = parseQuery(text); url = endpoint(); } catch (error) { say(error.message,true); $('#ask')?.focus(); return; }
    const ticket = desk.busy = Symbol(query), began = performance.now();
    desk.query = query;
    show(query);
    const host = $('#result');
    host.setAttribute('aria-busy','true');
    $('#query-run').disabled = true;
    say(`Reading ${isAddress(query) ? short(query) : 'rail ' + query} from ${rpcName(url)}…`);
    let result;
    try {
      if (isAddress(query)) result = {kind:'address', ...await scanAddress(query,state.pinned.rails,url)};
      else {
        const live = await readRail(query,url);
        result = live.missing ? {kind:'missing', epoch:live.epoch} : {kind:'rail', ...live, receipt:await seal(live.receipt)};
      }
      result.ms = Math.round(performance.now() - began);
    } catch (error) {
      result = {kind:'failed', message:error.message, pinned:await archived(query)};
    }
    desk.results.set(query,result);
    const epoch = Number(result.epoch ?? result.receipt?.epoch ?? 0);
    if (epoch > desk.head) { Object.assign(desk,{head:epoch, via:result.endpoint ?? url}); onRead(); }
    if (desk.busy !== ticket) return;
    desk.busy = null;
    if (root.dataset.view === 'inspector' && desk.query === query) render();
  }
  // The RPC proof file holds raw getRail answers for the five Q1 rails, so those stay readable offline.
  async function archived(id) {
    const row = proof.rails.find(r => r.rail_id === id);
    if (!row) return null;
    const {token,payer,payee,operator,...terms} = decodeRail(row.get_rail.result);
    return {kind:'rail', pinned:true, endpoint:proof.rpc_endpoint, receipt:await seal({schema:'apsidal/live-rail/v1', rail_id:id, chain_id:314, epoch:row.get_rail.epoch,
      captured_at:proof.captured_at, rpc_endpoint:proof.rpc_endpoint, roles_source:'getRail', roles:{payer,operator,payee,token}, terms, token:{symbol:'axlUSDC', decimals:6},
      payer_equals_operator:payer === operator, onchain_proof:{get_rail:{to:row.get_rail.to, data:row.get_rail.data, epoch:row.get_rail.epoch, result:row.get_rail.result},
        binding_of:[{to:row.binding_of.to, data:row.binding_of.data, epoch:row.binding_of.epoch, payer, operator, second_argument_role:'operator', result:row.binding_of.result, bound_to:row.binding_of.bound_to}]}})};
  }

  function checkWallet() {
    if (wallet.address) run(wallet.address);
    else openWallet(() => run(wallet.address));
  }

  // Two figures in an open result come from the ledger. refresh() swaps them in place when a sync lands.
  const counted = id => { const row = q1().rails.find(r => r.rail_id === id); return row ? `${fixed(row.gross_base_units,6,2)} axlUSDC counted in Q1` : 'Outside the Q1 ledger'; };
  const paid = who => fixed(q1().rails.reduce((sum,r) => r.payer === who ? sum + BigInt(r.gross_base_units) : sum,0n),6,2) + ' axlUSDC';
  function refresh() {
    for (const node of root.querySelectorAll('[data-counted]')) node.textContent = counted(node.dataset.counted);
    for (const node of root.querySelectorAll('[data-paid]')) node.textContent = paid(node.dataset.paid);
    dots();
  }
  const origin = r => r.pinned ? 'Baseline read' : rpcName(r.endpoint);
  const bindingStrip = (payer,calls) => `<div class="binding"><p><span>Payer</span>${addr(payer)}</p>${calls.map(call => {
    const none = call.bound_to === ZERO;
    return `<p><span>bindingOf(payer, ${esc(call.second_argument_role)})</span><i class="${none ? '' : 'joined'}"></i>${none ? '<em>Unbound</em>' : addr(call.bound_to)}</p>`;
  }).join('')}</div>`;

  function terms(receipt) {
    const t = receipt.terms, {symbol,decimals} = receipt.token, days = epochs => fixed(BigInt(epochs) * 100n / 2880n,2,0) + ' days';
    const none = value => value === ZERO ? 'None' : addr(value);
    return `<dl class="terms" id="terms">${[
      ['Token',`${esc(symbol)} ${addr(receipt.roles.token)}`],
      ...(t.payment_rate === undefined ? [] : [['Rate',t.payment_rate === '0' ? 'No streaming rate' : `<span title="${esc(t.payment_rate)} base units per epoch">${brief(BigInt(t.payment_rate) * MONTH,decimals)} ${esc(symbol)} / 30 days</span>`]]),
      ['Settled up to',`Epoch ${num(t.settled_up_to)}, ${date(utcOf(t.settled_up_to))}`],
      ['Lockup',days(t.lockup_period) + (t.lockup_fixed && t.lockup_fixed !== '0' ? ` + ${brief(t.lockup_fixed,decimals)} ${esc(symbol)}` : '')],
      ['End',t.end_epoch === '0' ? 'Open' : `Epoch ${num(t.end_epoch)}, ${date(utcOf(t.end_epoch))}`],
      ['Validator',none(t.validator)],
      ['Commission',fixed(t.commission_rate_bps,2,2) + '%' + (t.service_fee_recipient === ZERO ? '' : ' to ' + addr(t.service_fee_recipient))],
    ].map(([name,value]) => `<div><dt>${name}</dt><dd>${value}</dd></div>`).join('')}</dl>`;
  }
  // Lifetime totals come from the Filecoin Pay API and load after the chain answer is already on screen.
  function lifetime(result) {
    const {receipt,history} = result;
    if (!history) return;
    history.then(row => {
      const list = $('#terms');
      if (!list || !row || desk.query !== receipt.rail_id) return;
      const amount = value => row.decimals === null ? brief(value,receipt.token.decimals) : String(value).replace(/(\.\d{6})\d+$/,'$1');
      const same = ['payer','operator','payee'].every(role => String(row[role]).toLowerCase() === receipt.roles[role]);
      list.insertAdjacentHTML('beforeend',[['Settled in total',`${esc(amount(row.totalSettledAmount))} ${esc(receipt.token.symbol)}`],
        ...(Number(row.totalOneTimeAmount) ? [['One-time payments',`${esc(amount(row.totalOneTimeAmount))} ${esc(receipt.token.symbol)}`]] : []),
        ['Created',date(row.createdAt)],['Filecoin Pay API',same ? 'Same three roles' : 'Roles differ from this read']]
        .map(([name,value]) => `<div><dt>${name}</dt><dd>${value}</dd></div>`).join(''));
    }).catch(() => {});
  }

  // Signing works for the archived case bundle and for any live receipt.
  function exportPanel(title,text) {
    return `<section class="export"><h4>${title}</h4><p>${text}</p><div id="sign-state"></div>
      <div class="pair">${button('download-md','Download Markdown','line')}${button('copy-md','Copy')}</div>
      <div class="pair">${button('download-json','Receipt JSON','line')}${button('copy-json','Copy')}</div></section>`;
  }
  function bindExport(doc,markdown,names) {
    const signed = () => desk.signatures.get(doc.digest.sha256);
    const md = () => signed() ? signedMarkdown(markdown,signed()) : markdown;
    const json = () => signed() ? JSON.stringify(envelope(doc,markdown,signed()),null,2) : canonicalJson(doc);
    $('#download-md').onclick = () => save(signed() ? names[0].replace('.md','_signed.md') : names[0],md(),'text/markdown');
    $('#download-json').onclick = () => save(signed() ? names[1].replace('.json','_signed.json') : names[1],json());
    copyAction($('#copy-md'),md);
    copyAction($('#copy-json'),json);
    let note = '', waiting = false;
    const paint = () => {
      const host = $('#sign-state'), s = signed();
      if (!host) return;
      const good = s && s.recovered === s.signer;
      host.innerHTML = (s ? `<div class="signed${good ? '' : ' weak'}" role="status"><strong>${good ? 'Signature verified' : 'Signature attached'}</strong>
          <p>${good ? `Recovers to ${addr(s.signer)}. Both exports include it.` : `It does not recover to ${addr(s.signer)}. A contract wallet can sign this way. Both exports include it.`}</p>
          <code title="${esc(s.signature)}">${esc(s.signature.slice(0,18))}…${esc(s.signature.slice(-8))}</code></div>` : '') +
        `<button type="button" class="btn solid tall" id="sign" ${waiting ? 'disabled' : ''}>${roll(waiting ? 'Confirm in wallet' : s ? 'Sign again' : 'Sign objection (EIP-191)')}</button>` + (note ? `<p class="note" role="status">${esc(note)}</p>` : '');
      $('#sign').onclick = async () => {
        if (!wallet.mode) return openWallet();
        if (wallet.mode === 'watch') { note = 'Connect an injected wallet to sign off-chain. The unsigned Markdown and JSON exports stay active.'; return paint(); }
        note = '';
        waiting = true;
        paint();
        try { desk.signatures.set(doc.digest.sha256,await signObjection(doc,wallet)); } catch (error) { note = error.message; }
        waiting = false;
        paint();
      };
    };
    paint();
  }

  function caseView(live) {
    const {roles,declarations,totals,binding_event:event} = bundle, r = live?.receipt, operator = r?.roles.operator ?? roles.operator;
    const names = ['Full Q1 under FIP-0118','Only after binding','Without rail 2570'], rows = bundle.payments.filter(row => row.before_binding);
    const scenarios = Object.values(bundle.scenarios), full = BigInt(scenarios[0].gross_base_units);
    const same = r && ['payer','operator','payee','token'].every(role => r.roles[role] === roles[role]);
    $('#result').innerHTML = `<div class="evidence">
      ${declarations.map(d => { const off = differing(d.declared_operator,operator); return `<section class="${off ? 'mismatch' : ''}">
        ${label(d.ref === 'main' ? 'main PR #' + bundle.correction.number : 'launch (archived)')}
        <p class="verdict">${off ? 'Lists the payee' : 'Matches operator'} <code>${short(d.declared_operator)}</code></p>
        ${grid(d.declared_operator,operator)}
        <p class="foot-note"><span>Commit ${esc(d.commit.slice(0,12))}</span><span>${off ? off + ' of 40 differ (highlighted)' : '0 characters differ'}</span></p></section>`; }).join('')}
      <section>
        ${label('getRail(2570)',`<button type="button" class="link" id="recheck">Re-check on ${esc(rpcName(desk.endpoint))} RPC</button>`)}
        <p class="verdict">${r && !same ? 'Changed since the baseline' : 'Operator on chain'} <code>${short(operator)}</code></p>
        ${grid(operator)}
        <p class="foot-note" id="recheck-state"><span>${r ? 'Live epoch ' : 'Epoch '}${num(r?.epoch ?? bundle.pinned_epoch)}</span><span>${r ? (same ? 'Same four roles as the baseline' : 'Roles differ from the baseline') : 'Baseline RPC read'}</span></p>
      </section></div>
    ${bindingStrip(roles.payer,r?.onchain_proof.binding_of ?? bundle.onchain_proof.binding_of)}
    <div class="reconcile">${scenarios.map((s,i) => { const gap = BigInt(s.gross_base_units) - full; return `<section>
        <h4>${names[i]}</h4><p class="figure">${split(s.gross_base_units)}</p>${bar(BigInt(s.gross_base_units) * 10n ** 18n / full,30)}
        <p class="foot-note"><span>axlUSDC</span><span>${gap ? fixed(gap) : `Counts all ${num(state.pinned.summary.payment_count)} payments`}</span></p></section>`; }).join('')}</div>
    <div class="ledger-split">
      <section>
        ${label(`${rows.length} of ${totals.payment_count} payments before binding`,`<span>Bound ${time(event.utc)}</span>`)}
        <table class="transactions">
          <thead><tr><th>Date</th><th>Transaction</th><th class="n">Log</th><th class="n">axlUSDC</th></tr></thead>
          <tbody>${rows.map(row => `<tr><td>${date(row.utc).slice(0,-5)}</td><td>${addr(row.tx_hash)}</td><td class="n">${row.log_index}</td><td class="n">${fixed(row.gross_base_units)}</td></tr>`).join('')}</tbody>
          <tfoot><tr><th colspan="3">Total before binding</th><td class="n">${fixed(totals.before_binding_gross_base_units)}</td></tr></tfoot>
        </table>
        <p class="aside">FIP-0118 §2.2 includes earlier payments in the same quarter when the pair registers before the cutoff.</p>
        <details class="more"><summary>Full addresses</summary><div>
          ${Object.entries({...roles,orchestrator:event.orchestrator,'binding transaction':event.tx_hash}).map(([key,v]) => `<p>${esc(key)}<br><code>${esc(v)}</code></p>`).join('')}</div></details>
      </section>
      ${exportPanel('Objection draft','Asks for a correction to <code>launch</code> and for confirmation of how the quarter counts these payments. Nothing is submitted.')}
    </div>`;
    $('#recheck').onclick = () => run('2570');
    bindExport(bundle,formatObjectionMarkdown(bundle,report),['apsidal_dispute_2570.md','apsidal_bundle_2570.json']);
  }

  function railView(result) {
    const r = result.receipt, {roles} = r, past = r.roles_source !== 'getRail', same = r.payer_equals_operator, bound = r.onchain_proof.binding_of[0].bound_to;
    const card = (role,hit,note) => `<section class="${hit ? 'mismatch' : ''}">${label(role[0].toUpperCase() + role.slice(1))}
      <p class="verdict small"><code>${short(roles[role])}</code></p>${grid(roles[role])}<p class="foot-note"><span>${note}</span></p></section>`;
    $('#result').innerHTML = `<div class="headline"><h4>Rail ${esc(r.rail_id)}</h4>
        <p>${same ? 'Payer and operator are the same address.' : 'Payer and operator are different addresses.'} ${bound === ZERO ? 'This pair has no bound orchestrator.' : 'The pair is bound to ' + addr(bound) + '.'}</p>
        <p class="meta"><b>${result.pinned ? 'Baseline' : past ? 'Settled rail' : 'Live'}</b><span>Epoch ${num(r.epoch)}</span><span>${esc(origin(result))}${result.ms ? ' in ' + (result.ms / 1000).toFixed(1) + ' s' : ''}</span></p></div>
      <div class="evidence roles">${card('payer',false,past ? 'From the Filecoin Pay API' : 'Returned by getRail')}${card('operator',same,same ? 'Same address as the payer' : past ? 'From the Filecoin Pay API' : 'Returned by getRail')}
        ${card('payee',false,`<span data-counted="${esc(r.rail_id)}">${counted(r.rail_id)}</span>`)}</div>
      ${bindingStrip(roles.payer,r.onchain_proof.binding_of)}
      <div class="ledger-split"><section>
          <form class="declare" id="declare"><label for="declared">Compare a published operator</label>
            <div><input id="declared" type="text" placeholder="0x…" maxlength="42" spellcheck="false" autocomplete="off" autocapitalize="off" value="${esc(r.declaration?.declared_operator ?? '')}"><button type="submit" class="btn dark">${roll('Compare')}</button></div>
            <p class="notice" id="declare-note" role="status"></p></form><div id="declared-diff"></div>
          ${terms(r)}</section>
        ${exportPanel(r.declaration && !r.declaration.matches_onchain_operator ? 'Objection draft' : 'Receipt and objection','Holds both raw RPC answers, the epoch and a SHA-256 digest. Nothing is submitted.')}</div>`;
    if (r.declaration) {
      const d = r.declaration, off = differing(d.declared_operator,roles.operator);
      $('#declared-diff').innerHTML = `<div class="diff ${off ? 'off' : 'same'}"><div><h5>Published</h5>${grid(d.declared_operator,roles.operator)}</div><div><h5>On chain</h5>${grid(roles.operator,d.declared_operator)}</div>
        <p>${off ? `${off} of 40 characters differ.${d.declared_operator === roles.payee ? ' The published address is the payee.' : ''}` : 'Both addresses match.'}</p></div>`;
    }
    $('#declare').onsubmit = async event => {
      event.preventDefault();
      try {
        const text = $('#declared').value.trim();
        result.receipt = await withDeclaration(r,text ? parseAddress(text) : null);
        render();
      } catch (error) { $('#declare-note').textContent = error.message; }
    };
    bindExport(r,liveMarkdown(r),[`apsidal_dispute_${r.rail_id}.md`,`apsidal_bundle_${r.rail_id}.json`]);
    lifetime(result);
  }

  function addressView(result) {
    const {address:who,rails,represented} = result, has = role => rails.filter(r => r[role] === who), more = role => result.cut.includes(role) ? '+' : '';
    const tile = (name,count,note) => `<section class="${count ? 'hit' : ''}"><h4>${name}</h4><strong>${count || 'No'}</strong><p>${note}</p></section>`;
    const roleNames = r => ['payer','operator','payee'].filter(role => r[role] === who).join(', ');
    $('#result').innerHTML = `<div class="headline"><h4><code>${esc(short(who))}</code></h4>
        <p>${represented.length ? `Registered orchestrator for ${represented.length} Q1 rails.` : rails.length ? 'Appears on Filecoin Pay rails.' : 'No Filecoin Pay role found for this address.'}</p>
        <p class="meta"><b>Live</b><span>Epoch ${num(result.epoch)}</span><span>${esc(rpcName(result.endpoint))} in ${(result.ms / 1000).toFixed(1)} s</span></p></div>
      <div class="tiles">${[['payer','Payer'],['operator','Operator'],['payee','Payee']].map(([role,name]) => tile(name,has(role).length ? has(role).length + more(role) : 0,has(role).length ? 'Filecoin Pay rails' : 'Not on any listed rail')).join('')}
        ${tile('Orchestrator',represented.length,represented.length ? 'Q1 rails through bindingOf' : 'No Q1 pair is bound to it')}</div>
      <div class="holding"><p><span>FIL balance</span><b>${fil(result.balance)}</b></p><p><span>Q1 rails as payer</span><b data-paid="${esc(who)}">${paid(who)}</b></p></div>
      ${rails.length || represented.length ? `<table class="found"><thead><tr><th>Rail</th><th>Role</th><th>Payer</th><th>Operator</th><th>Orchestrator</th><th></th></tr></thead><tbody>
        ${[...rails,...state.pinned.rails.filter(r => represented.includes(r.rail_id) && !rails.some(x => x.rail_id === r.rail_id)).map(r => ({...r, q1:true, bound_to:who}))].slice(0,30).map(r => `<tr><td><b>${esc(r.rail_id)}</b>${r.q1 ? '<small>Q1</small>' : ''}</td>
          <td data-field="Role">${roleNames(r) || 'orchestrator'}</td><td data-field="Payer">${addr(r.payer)}</td><td data-field="Operator">${addr(r.operator)}</td>
          <td data-field="Orchestrator">${r.bound_to === null ? 'Not read' : r.bound_to === ZERO ? 'Unbound' : addr(r.bound_to)}</td><td><button type="button" class="link" data-ask="${esc(r.rail_id)}">Inspect</button></td></tr>`).join('')}</tbody></table>` : ''}
      <p class="aside">${result.complete ? 'Rails come from the Filecoin Pay API, 25 per role at most.' : 'The Filecoin Pay API did not answer, so only Q1 rails are listed.'} Orchestrators come from bindingOf at the epoch above.</p>`;
  }

  // The toolbar stays in place while results change under it.
  function shell() {
    root.innerHTML = heading('Rail inspector','Look up any Filecoin Pay rail or 0x wallet on mainnet RPC, check role bindings, and export a signed dispute.') + toolbar() + '<div id="result"></div>';
    $('#query').onsubmit = event => { event.preventDefault(); run($('#ask').value); };
    for (const node of root.querySelectorAll('.chips [data-ask]')) node.onclick = () => run(node.dataset.ask);
    for (const node of root.querySelectorAll('[data-rpc]')) node.onclick = () => { desk.endpoint = node.dataset.rpc; $('#endpoint').value = desk.endpoint; mark(); };
    $('#endpoint').oninput = mark;
    $('#check-wallet').onclick = checkWallet;
  }
  function mark() {
    for (const node of root.querySelectorAll('[data-rpc]')) node.setAttribute('aria-pressed',node.dataset.rpc === $('#endpoint').value.trim());
    for (const node of root.querySelectorAll('.chips [data-ask]')) node.setAttribute('aria-pressed',node.dataset.ask === desk.query);
    $('#check-wallet').setAttribute('aria-pressed',desk.query === wallet.address);
  }

  function render() {
    const query = desk.query, result = desk.results.get(query), pinnedCase = query === '2570' && (!result || result.kind === 'failed');
    if (!$('#query')) shell();
    const host = $('#result'), again = host.contains(document.activeElement) || $('#query').contains(document.activeElement);
    host.removeAttribute('aria-busy');
    $('#query-run').disabled = false;
    $('#ask').value = query;
    $('#endpoint').value = desk.endpoint;
    say('');
    mark();
    if (query === '2570' && (!result || result.kind !== 'missing')) caseView(result?.kind === 'rail' ? result : null);
    else if (!result) host.innerHTML = `<div class="empty"><h4>${isAddress(query) ? short(query) : 'Rail ' + esc(query)}</h4><p>This rail is not loaded. Select Query mainnet RPC to read it from Filecoin.</p></div>`;
    else if (result.kind === 'rail') railView(result);
    else if (result.kind === 'address') addressView(result);
    else if (result.kind === 'missing') host.innerHTML = `<div class="empty"><h4>Rail ${esc(query)} was not found</h4><p>getRail reverts at epoch ${num(result.epoch)} and the Filecoin Pay API has no record of this ID.</p></div>`;
    else if (result.pinned) railView(result.pinned);
    else host.innerHTML = `<div class="empty"><h4>Mainnet did not answer</h4><p>${esc(result.message)}. Check the connection or choose the other endpoint.</p></div>`;
    if (result?.kind === 'failed') say(`${result.message}. ${pinnedCase || result.pinned ? 'Showing the baseline read from epoch ' + num(proof.pinned_epoch) + '.' : 'Nothing was changed.'}`,true);
    else if (result?.replaced) say(`${rpcName(result.replaced)} did not answer, so ${rpcName(result.endpoint)} was used.`);
    else if (result) say(`Read from ${rpcName(result.endpoint ?? desk.endpoint)} at epoch ${num(result.epoch ?? result.receipt.epoch)}.`);
    for (const node of host.querySelectorAll('[data-ask]')) node.onclick = () => run(node.dataset.ask);
    if (again && !$('#query').contains(document.activeElement)) $('#query-run').focus({preventScroll:true});
    dots();
  }
  function dots() {
    const query = desk.query, result = desk.results.get(query);
    if (isAddress(query)) { const ids = new Set([...(result?.rails ?? []).map(r => r.rail_id),...(result?.represented ?? [])]); state.dots(row => ids.has(row.rail_id),'Q1 payments on its rails'); }
    else state.dots(row => row.rail_id === query,q1().rails.some(r => r.rail_id === query) ? `Rail ${query} across the quarter` : `Rail ${query} is outside the Q1 ledger`);
  }
  return {render, run, checkWallet, refresh};
}
