// Shared markup helpers. Every value that reaches innerHTML passes through esc().
export const $ = selector => document.querySelector(selector);
export const calm = matchMedia('(prefers-reduced-motion: reduce)');
export const esc = value => String(value).replace(/[&<>"']/g, c =>
  ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
export const short = value => value.length > 16 ? value.slice(0,6) + '…' + value.slice(-4) : value;
export const addr = value => `<code title="${esc(value)}">${esc(short(value))}</code>`;
export const num = n => Number(n).toLocaleString('en-US');
export const date = utc => new Date(utc).toLocaleDateString('en-GB',{day:'numeric', month:'short',year:'numeric',timeZone:'UTC'});
export const time = utc => date(utc) + ' ' + utc.slice(11,16) + ' UTC';
export const roll = text => `<span class="roll" data-t="${esc(text)}">${esc(text)}</span>`;
export const button = (id,text,kind='line') => `<button type="button" class="btn ${kind}" id="${id}">${roll(text)}</button>`;
export const heading = (title,note,side='') => `<header class="view-head"><div><h3>${title}</h3><p>${note}</p></div><div class="actions">${side}</div></header>`;
export const label = (text,side='') => `<div class="label"><h4>${text}</h4>${side}</div>`;
export const toggle = (kind,name,body) => `<button type="button" class="tog ${kind}" role="switch" aria-checked="true" aria-label="${esc(name)}"><i></i><span>${body}</span></button>`;
export const isAddress = v => /^0x[0-9a-f]{40}$/.test(v);

// One cell per character, four to a group. Characters that differ from the reference are filled.
export function grid(value, against, wide = false) {
  const prefix = value.startsWith('0x') ? 2 : 0, body = value.slice(prefix), other = against?.slice(prefix), groups = [];
  for (let i = 0; i < body.length; i += 4) {
    groups.push('<span>' + Array.from(body.slice(i,i+4),(c,j) => {
      const tag = other && other[i+j] !== c ? 'b' : 'i';
      return `<${tag}>${esc(c)}</${tag}>`;
    }).join('') + '</span>');
  }
  return `<code class="grid${wide ? ' wide' : ''}" role="img" aria-label="${esc(value)}" title="${esc(value)}">${groups.join('')}</code>`;
}
export const differing = (a,b) => Array.from(a).filter((c,i) => c !== b[i]).length;

export function save(filename, body, type='application/json') {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([body], {type:type + ';charset=utf-8'}));
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1500);
}
export function copyAction(node,read) {
  const before = node.innerHTML;
  let timer;
  node.onclick = async () => {
    clearTimeout(timer);
    const text = read();
    let done = true;
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const field = document.createElement('textarea');
      field.value = text;
      node.after(field);
      field.select();
      done = document.execCommand('copy');
      field.remove();
      node.focus();
    }
    node.textContent = done ? 'Copied' : 'Use download';
    timer = setTimeout(() => { node.innerHTML = before; },1500);
  };
}
