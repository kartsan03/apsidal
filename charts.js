// Currency and shares stay in integer units until the last step into SVG coordinates.
const E18 = 10n ** 18n;
const ratio = (value, max, length) => Number(BigInt(value) * BigInt(Math.round(length * 100)) / max) / 100;
export function fixed(value, decimals = 6, places = decimals) {
  const x = BigInt(value), sign = x < 0n ? '−' : '';
  const step = 10n ** BigInt(decimals - places), unit = 10n ** BigInt(places);
  const rounded = ((x < 0n ? -x : x) + step / 2n) / step;
  return sign + (rounded / unit).toLocaleString('en-US') +
    (places ? '.' + String(rounded % unit).padStart(places,'0') : '');
}
export const percent = share => fixed(BigInt(share) * 100n, 18, 2) + '%';
export const fil = atto => fixed(atto,18,2);
export const stamp = date => new Date(date).toLocaleDateString('en-US',{month:'short',day:'numeric',timeZone:'UTC'});
const whole = value => Number(value).toLocaleString('en-US');

// Forty notched cells. The filled width is the exact share.
export function bar(share, cells = 40) {
  const width = cells * 10, notches = Array.from({length:cells - 1},(_,i) => `M${(i + 1) * 10} 0v10`).join('');
  const fill = BigInt(share) > 0n ? Math.max(1.6, ratio(share,E18,width)) : 0;
  return `<svg class="bar" aria-hidden="true" viewBox="0 0 ${width} 10" preserveAspectRatio="none">
    <rect width="${width}" height="10" class="track"/><rect width="${fill}" height="10" class="fill"/>
    <path d="${notches}" class="notch"/></svg>`;
}

// One hundred dots split by largest remainder. Position, tone and outline all carry identity.
export function shareDots(shares) {
  const parts = shares.map((s,i) => ({i, n:Number(BigInt(s) * 100n / E18), rem:BigInt(s) * 100n % E18}));
  let spare = 100 - parts.reduce((sum,p) => sum + p.n,0);
  for (const p of [...parts].sort((a,b) => a.rem < b.rem ? 1 : a.rem > b.rem ? -1 : a.i - b.i)) if (spare-- > 0) p.n++;
  const owner = parts.flatMap(p => Array(p.n).fill(p.i));
  return `<svg class="dots" aria-hidden="true" viewBox="0 0 200 50">${owner.map((i,at) =>
    `<circle class="o${i}" cx="${Math.floor(at / 5) * 10 + 5}" cy="${at % 5 * 10 + 5}" r="${i === 2 ? 3 : 3.6}"/>`).join('')}</svg>`;
}

// Log scale from 100 to 1,000,000 USD. Display only. The gate itself compares integers.
export function gateScale(gross, target, w) {
  const at = base => Math.min(1, Math.max(0, (Math.log10(Math.max(1, Number(base) / 1e6)) - 2) / 4));
  const cells = 60, unit = w / cells, on = Math.round(at(gross) * cells), line = at(target) * w;
  return `<svg width="${w}" height="50" viewBox="0 0 ${w} 50" role="img" aria-label="Log scale. Volume ${fixed(gross,6,2)}, target ${fixed(target,6,0)} USD">
    ${Array.from({length:cells},(_,i) => `<rect x="${(i * unit).toFixed(2)}" y="16" width="${(unit - 2).toFixed(2)}" height="14" class="${i < on ? 'on' : 'off'}"/>`).join('')}
    <path class="limit" d="M${line} 2V35"/><text x="${line + 7}" y="10" class="limit-label">Target 3,500</text>
    ${[['100',0,'start'],['1k',.25,'middle'],['10k',.5,'middle'],['100k',.75,'middle'],['1M',1,'end']].map(([label,p,anchor]) =>
      `<text x="${p * w}" y="47" text-anchor="${anchor}">${label}</text>`).join('')}</svg>`;
}

const r1 = n => Math.round(n * 10) / 10;
const crisp = n => Math.round(n) + .5;
const utcOf = epoch => new Date((1598306400 + epoch * 30) * 1000);
const DAY = 2880;
// Axis labels: 0, 30K, 60K.
const kilo = units => units ? whole(units / 1000n) + 'K' : '0';
// JetBrains Mono advances exactly 0.6em, so a label box can be sized before it is drawn.
const monoWidth = (text,size = 10.5,spacing = .4) => text.length * (size * .6 + spacing);

// One floating readout per chart. Text goes in through textContent only.
function readout(host,kind) {
  const tip = document.createElement('div');
  tip.className = 'tip ' + kind;
  tip.hidden = true;
  host.append(tip);
  return {
    show(title,rows,x,y,width) {
      tip.replaceChildren();
      const head = document.createElement('strong');
      head.textContent = title;
      const list = document.createElement('dl');
      for (const [name,value] of rows) {
        const row = document.createElement('div'), term = document.createElement('dt'), detail = document.createElement('dd');
        term.textContent = name;
        detail.textContent = value;
        row.append(term,detail);
        list.append(row);
      }
      tip.append(head,list);
      tip.hidden = false;
      const w = tip.offsetWidth, h = tip.offsetHeight, left = x + 16 + w > width ? x - 16 - w : x + 16;
      tip.style.transform = `translate(${Math.round(Math.max(0,Math.min(width - w,left)))}px,${Math.round(Math.max(0,y - h / 2))}px)`;
    },
    hide() { tip.hidden = true; },
  };
}

// The largest amount one rail added in one UTC day, if it is large enough to explain the shape of the curve.
function largestDay(points,total) {
  const days = new Map();
  for (const p of points) {
    if (!p.rail) continue;
    const key = utcOf(p.epoch).toISOString().slice(0,10) + p.rail, entry = days.get(key) ?? {rail:p.rail, sum:0n};
    entry.sum += p.amount;
    Object.assign(entry,{epoch:p.epoch, value:p.value});
    days.set(key,entry);
  }
  const best = [...days.values()].reduce((a,b) => !a || b.sum > a.sum ? b : a,null);
  return best && best.sum * 5n >= total ? best : null;
}

export function ledgerPlot(host,snapshot,shares) {
  const {from_epoch:start,to_epoch:end} = snapshot.range, w = host.clientWidth, h = host.clientHeight;
  if (!w) return;
  const phone = w < 460, left = 40, right = w - 56, roof = 16, floor = h - 30;
  const x = epoch => r1(left + (epoch - start) * (right - left) / (end - start));
  const total = BigInt(snapshot.summary.gross_base_units);
  const tick = ((total + 19999999999n) / 20000000000n) * 5000000000n, y = value => r1(floor - ratio(value,tick * 4n,floor - roof));
  let all = 0n, value = 0n, count = 0, full = `M${left} ${floor}`, path = full;
  const points = [{epoch:start, value, count}];
  for (const row of snapshot.payments) {
    const amount = BigInt(row.gross_base_units);
    all += amount;
    full += `H${x(row.epoch)}V${y(all)}`;
    if (!Object.hasOwn(shares,row.rail_id)) continue;
    value += amount;
    count++;
    path += `H${x(row.epoch)}V${y(value)}`;
    points.push({epoch:row.epoch, value, count, rail:row.rail_id, amount});
  }
  points.push({epoch:end, value, count});
  path += 'H' + r1(right);
  const weeks = phone ? 4 : 2, dates = [];
  for (let epoch = start; epoch <= end - DAY * 2; epoch += weeks * 7 * DAY) dates.push(epoch);
  const mark = largestDay(points,total);
  let pin = '';
  if (mark) {
    const day = stamp(utcOf(mark.epoch)).toUpperCase(), sum = '+$' + fixed(mark.sum / 1000n,6,1) + 'K', lines = phone ? [`${day} · ${sum}`,`RAIL ${mark.rail}`] : [`${day} · RAIL ${mark.rail} · ${sum}`];
    const box = Math.round(Math.max(...lines.map(l => monoWidth(l))) + 20), tall = lines.length * 15 + 9, px = x(mark.epoch), py = y(mark.value), edge = Math.round(px - 30);
    const top = Math.round(Math.max(roof + 2,py - tall / 2));
    pin = `<g class="callout"><path class="stem" d="M${edge} ${crisp(py)}H${px - 5}"/><rect x="${edge - box}" y="${top}" width="${box}" height="${tall}"/>
      ${lines.map((l,i) => `<text x="${edge - box / 2}" y="${top + 16 + i * 15}" text-anchor="middle">${l}</text>`).join('')}<circle class="ring" cx="${px}" cy="${py}" r="4.5"/></g>`;
  }
  const filtered = value !== all;
  host.innerHTML = `<svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img" tabindex="0"
    aria-label="Cumulative volume from ${stamp(utcOf(start))} to ${stamp(utcOf(end))}, ${fixed(value)} axlUSDC in ${whole(count)} payments. Use the arrow keys to read single payments.">
    <defs><linearGradient id="wash" x1="0" y1="${roof}" x2="0" y2="${floor}" gradientUnits="userSpaceOnUse"><stop class="wash-top" offset="0"/><stop class="wash-end" offset="1"/></linearGradient></defs>
    ${[1,2,3,4].map(i => `<path class="hair" d="M${left} ${crisp(y(tick * BigInt(i)))}H${right}"/>`).join('')}
    ${[0,1,2,3,4].map(i => `<text class="tick" x="${left - 10}" y="${y(tick * BigInt(i)) + 4}" text-anchor="end">${kilo(tick * BigInt(i) / 1000000n)}</text>`).join('')}
    ${dates.map(epoch => `<path class="notch" d="M${crisp(x(epoch))} ${floor}v5"/><text class="tick" x="${x(epoch)}" y="${h - 7}" text-anchor="${epoch === start ? 'start' : 'middle'}">${stamp(utcOf(epoch))}</text>`).join('')}
    <path d="${path}V${floor}H${left}Z" fill="url(#wash)"/>
    <path class="base" d="M${left} ${crisp(floor)}H${right}"/>
    ${filtered ? `<path class="ghost" d="${full}H${right}"/><text class="tick" x="${right + 10}" y="${y(all) + 4}">${fixed(all / 1000n,6,1)}K</text>` : ''}
    <path class="curve" d="${path}"/>
    <circle class="dot" cx="${right}" cy="${y(value)}" r="4"/><text class="last" x="${right + 10}" y="${y(value) + (filtered && y(value) - y(all) < 14 ? 16 : 4)}">${fixed(value / 1000n,6,1)}K</text>
    ${pin}
    <g class="scrub" visibility="hidden"><path class="cross" d="M0 ${roof - 8}V${floor}"/><circle class="ring" r="5"/></g></svg>`;
  const svg = host.firstElementChild, scrub = svg.querySelector('.scrub'), [cross,ring] = scrub.children, tip = readout(host,'ink');
  let at = points.length - 1;
  const show = index => {
    at = Math.max(0,Math.min(points.length - 1,index));
    const p = points[at], px = x(p.epoch), when = utcOf(p.epoch).toISOString();
    cross.setAttribute('transform',`translate(${crisp(px)},0)`);
    ring.setAttribute('transform',`translate(${px},${y(p.value)})`);
    scrub.setAttribute('visibility','visible');
    svg.classList.add('reading');
    tip.show(`${stamp(when)}, ${when.slice(11,16)} UTC`,[['Epoch',whole(p.epoch)],['Payments',whole(p.count)],['Cumulative axlUSDC',fixed(p.value)]],
      px,roof + 74,w);
  };
  const hide = () => { scrub.setAttribute('visibility','hidden'); svg.classList.remove('reading'); tip.hide(); };
  const follow = event => {
    const px = event.clientX - host.getBoundingClientRect().left, epoch = start + (end - start) * (px - left) / (right - left);
    // Snap to the nearest payment. Several can share a pixel, and the last one carries the full step.
    let low = 0, high = points.length - 1;
    while (low < high) { const mid = (low + high + 1) >> 1; if (points[mid].epoch <= epoch) low = mid; else high = mid - 1; }
    if (low < points.length - 1 && points[low + 1].epoch - epoch < epoch - points[low].epoch) low++;
    while (low < points.length - 1 && x(points[low + 1].epoch) === x(points[low].epoch)) low++;
    show(low);
  };
  host.onpointermove = follow;
  host.onpointerdown = follow;
  host.onpointerleave = hide;
  svg.onblur = hide;
  svg.onkeydown = event => {
    const step = {ArrowLeft:-1, ArrowRight:1}[event.key];
    if (!step) return;
    event.preventDefault();
    let next = at + step;
    while (next > 0 && next < points.length - 1 && Math.abs(x(points[next].epoch) - x(points[at].epoch)) < 2) next += step;
    show(next);
  };
}

// Linear scale from zero. Rails that are switched off keep their row and lose their fill.
export function railPlot(host,snapshot,shares) {
  const w = host.clientWidth, h = host.clientHeight, rails = snapshot.rails;
  if (!w) return;
  const phone = w < 460, left = phone ? 52 : 138, right = w - 84, roof = 8, floor = h - 30, band = (floor - roof) / rails.length, thick = Math.min(18,band * .44);
  const most = BigInt(rails[0].gross_base_units), tick = ((most + 19999999999n) / 20000000000n) * 5000000000n, x = value => r1(ratio(value,tick * 4n,right - left));
  host.innerHTML = `<svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img" aria-label="Gross axlUSDC by rail. ${rails.map(r => `Rail ${r.rail_id}: ${fixed(r.gross_base_units,6,2)}`).join('. ')}">
    ${[1,2,3,4].map(i => `<path class="hair" d="M${crisp(left + x(tick * BigInt(i)))} ${roof}V${floor}"/>`).join('')}
    ${[0,1,2,3,4].map(i => `<text class="tick" x="${left + x(tick * BigInt(i))}" y="${h - 7}" text-anchor="middle">${kilo(tick * BigInt(i) / 1000000n)}</text>`).join('')}
    ${rails.map((r,i) => {
      const on = Object.hasOwn(shares,r.rail_id), mid = roof + band * (i + .5), size = Math.max(2,x(r.gross_base_units)), top = Math.round(mid - thick / 2);
      return `<g class="lane${on ? '' : ' out'}" data-lane="${i}"><rect class="hit" x="0" y="${roof + band * i}" width="${w}" height="${band}"/>
        <text class="lane-name" x="0" y="${mid + 5}">${r.rail_id}</text>${phone ? '' : `<text class="lane-payer" x="${left - 14}" y="${mid + 4}" text-anchor="end">${r.payer.slice(0,6)}…${r.payer.slice(-4)}</text>`}
        <rect class="lane-bar" x="${left}" y="${top}" width="${size}" height="${Math.round(thick)}"/>
        <text class="lane-value" x="${left + size + 10}" y="${mid + 4}">${fixed(r.gross_base_units,6,2)}</text></g>`;
    }).join('')}
    <path class="base" d="M${crisp(left)} ${roof}V${floor}"/></svg>`;
  const tip = readout(host,'ink');
  let current = -1;
  host.onpointermove = host.onpointerdown = event => {
    const index = Number(event.target.closest?.('[data-lane]')?.dataset.lane ?? -1);
    if (index !== current) for (const lane of host.querySelectorAll('.lane')) lane.classList.toggle('over',Number(lane.dataset.lane) === index);
    current = index;
    if (index < 0) return tip.hide();
    const r = rails[index], share = shares[r.rail_id];
    tip.show('Rail ' + r.rail_id,[['Operator',r.operator.slice(0,6) + '…' + r.operator.slice(-4)],['Payments',whole(r.payment_count)],['axlUSDC',fixed(r.gross_base_units)],['Share',share ? percent(share) : 'Left out']],
      event.clientX - host.getBoundingClientRect().left,roof + band * (index + .5),w);
  };
  host.onpointerleave = () => { current = -1; tip.hide(); for (const lane of host.querySelectorAll('.over')) lane.classList.remove('over'); };
}

export function delayPlot(host,days,delay,pick) {
  const w = host.clientWidth, h = host.clientHeight;
  if (!w) return;
  const left = 40, right = w - 16, roof = 34, floor = h - 30, hold = 'hold_misallocated_atto_fil', now = 'immediate_misallocated_atto_fil';
  const x = day => r1(left + (day - 1) * (right - left) / 89), big = (a,b) => a > b ? a : b;
  const peak = days.reduce((max,d) => big(max,big(BigInt(d[hold]),BigInt(d[now]))),0n), tick = ((peak + 50000n * E18 - 1n) / (50000n * E18)) * 10000n * E18;
  const y = value => r1(floor - ratio(value,tick * 5n,floor - roof));
  const line = (field,list = days) => list.map(d => `${x(d.day)},${y(d[field])}`).join(' ');
  const cross = delay.breakeven_day, split = cross ?? 90, before = days.slice(0,split), later = days.slice(split - 1), ribbon = list => `${line(hold,list)} ${line(now,[...list].reverse())}`;
  const k = value => fixed(BigInt(value) / 1000n,18,1) + 'K', day = delay.day, holdFirst = BigInt(delay[hold]) >= BigInt(delay[now]);
  // The larger value is labelled above its dot and the smaller one below, so the two never meet near breakeven.
  const near = (field,above) => { const flip = x(day) > right - 64, px = x(day) + (above ? -10 : 10) * (flip && !above ? -1 : 1);
    return `<text class="value" x="${px}" y="${Math.min(floor - 8,y(delay[field]) + (above ? -11 : 19))}" text-anchor="${above ? (x(day) < left + 52 ? 'start' : 'end') : flip ? 'end' : 'start'}">${k(delay[field])}</text>`; };
  const tag = 'DAY ' + day, size = Math.round(monoWidth(tag) + 14), tagAt = Math.round(Math.max(left,Math.min(right - size,x(day) - size / 2)));
  const flag = cross ? `DAY ${cross} · BREAKEVEN` : '', wide = Math.round(monoWidth(flag) + 20);
  host.innerHTML = `<svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img" aria-label="Cumulative misallocated FIL over 90 days. ${cross ? `Holding previous shares reaches immediate recomputation on day ${cross}` : 'No crossing in 90 days'}">
    <polygon class="saving" points="${ribbon(before)}"/><polygon class="penalty" points="${ribbon(later)}"/>
    ${[1,2,3,4,5].map(i => `<path class="hair" d="M${left} ${crisp(y(tick * BigInt(i)))}H${right}"/>`).join('')}
    ${[0,1,2,3,4,5].map(i => `<text class="tick" x="${left - 10}" y="${y(tick * BigInt(i)) + 4}" text-anchor="end">${kilo(tick * BigInt(i) / E18)}</text>`).join('')}
    ${(w < 450 ? [1,30,60,90] : [1,15,30,45,60,75,90]).map(d => `<path class="notch" d="M${crisp(x(d))} ${floor}v5"/><text class="tick" x="${x(d)}" y="${h - 7}" text-anchor="${d === 90 ? 'end' : 'middle'}">${d}</text>`).join('')}
    <path class="base" d="M${left} ${crisp(floor)}H${right}"/>
    ${cross ? `<path class="limit" d="M${crisp(x(cross))} 20V${floor}"/><g class="callout"><rect x="${Math.round(x(cross) - wide / 2)}" y="0" width="${wide}" height="22"/><text x="${x(cross)}" y="15" text-anchor="middle">${flag}</text></g>` : ''}
    <polyline class="instant" points="${line(now)}"/><polyline class="curve" points="${line(hold)}"/>
    <path class="cross" d="M${crisp(x(day))} ${roof}V${floor}"/>
    <circle class="dot ink" cx="${x(day)}" cy="${y(delay[now])}" r="4.5"/><circle class="ring" cx="${x(day)}" cy="${y(delay[hold])}" r="5"/>
    ${near(hold,holdFirst)}${near(now,!holdFirst)}
    <g class="callout"><rect x="${tagAt}" y="${floor + 6}" width="${size}" height="20"/><text x="${tagAt + size / 2}" y="${floor + 20}" text-anchor="middle">${tag}</text></g></svg>`;
  const choose = event => {
    const at = event.clientX - host.getBoundingClientRect().left;
    pick(Math.max(1,Math.min(90,Math.round(1 + (at - left) * 89 / (right - left)))));
  };
  host.onpointerdown = event => { host.setPointerCapture(event.pointerId); choose(event); };
  host.onpointermove = event => { if (host.hasPointerCapture(event.pointerId)) choose(event); };
}
