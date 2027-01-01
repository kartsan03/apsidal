// Wallet connection without dependencies: EIP-6963 discovery, an injected-provider fallback and a watch-only mode.
// The only signing method used is personal_sign. This file contains no transaction method.
import {checksum, personalSignParams} from './eip191.js';
import {readBalance, ZERO} from './rpc.js';
import {$, esc, roll, short} from './ui.js';
import {fixed} from './charts.js';

const CHAINS = {
  314:{name:'Filecoin Mainnet', chainId:'0x13a', rpcUrls:['https://api.node.glif.io/rpc/v1'], blockExplorerUrls:['https://filfox.info/en']},
  314159:{name:'Filecoin Calibration', chainId:'0x4cb2f', rpcUrls:['https://api.calibration.node.glif.io/rpc/v1'], blockExplorerUrls:['https://calibration.filscan.io']},
};
const WATCH = [['Orchestrator','0x97a90f5696be5e3c8d3752c92adac287c2b4484e'],['Top payer','0x5b27dbc6efefbb5ba8106fb19433048d60d6878f'],
  ['Rail 2570 operator','0x9d4f07b948e87941a4bf4ab335d7a7d854843d75']];
const STORE = 'apsidal.account';

export const wallet = {mode:null, address:null, chainId:null, name:'', rdns:'', balance:null, endpoint:() => CHAINS[314].rpcUrls[0]};
const listeners = new Set(), found = new Map();
export const onWallet = listener => listeners.add(listener);
const emit = () => { paint(); for (const listener of listeners) listener(); };
let provider = null, notice = '', after = null, opener = null, connecting = false;
const restoring = new Set();
const validAccount = address => typeof address === 'string' && /^0x[0-9a-f]{40}$/.test(address);
const chainNumber = value => Number.isSafeInteger(Number(value)) && Number(value) > 0 ? Number(value) : null;

// EIP-6963. Names and icons come from extensions, so they are escaped and only data: icons are shown.
addEventListener('eip6963:announceProvider',event => {
  const {info,provider:source} = event.detail ?? {};
  if (typeof source?.request !== 'function' || !info?.name || [...found.values()].some(w => w.provider === source)) return;
  found.set(info.uuid ?? info.rdns ?? info.name,{name:String(info.name).slice(0,40), rdns:String(info.rdns ?? '').slice(0,60),
    icon:/^data:image\//.test(info.icon ?? '') ? info.icon : '', provider:source});
  restore();
  if ($('#wallet-dialog').open) paint();
});
function discover() {
  dispatchEvent(new Event('eip6963:requestProvider'));
  const injected = window.ethereum;
  const sources = Array.isArray(injected?.providers) && injected.providers.length ? injected.providers : [injected];
  for (const [i,source] of sources.entries()) {
    if (typeof source?.request !== 'function' || [...found.values()].some(w => w.provider === source)) continue;
    const name = source.isRabby ? 'Rabby' : source.isCoinbaseWallet ? 'Coinbase Wallet' : source.isRainbow ? 'Rainbow' : source.isMetaMask ? 'MetaMask' : 'Browser wallet';
    found.set('injected-' + i,{name, rdns:'', icon:'', provider:source});
  }
}

const reason = error => error?.code === 4001 ? 'Request declined in the wallet.' :
  error?.code === -32002 ? 'The wallet already has a request open. Finish it there first.' : 'Wallet error: ' + String(error?.message ?? error).slice(0,140);
// Persist only the public address. A new tab without a provider selection can
// watch that address, but must never promote it to a signing wallet by itself.
function remember({mode, address, rdns, name} = wallet) {
  try {
    if (mode) localStorage.setItem(STORE,address);
    else localStorage.removeItem(STORE);
    if (mode === 'wallet') sessionStorage.setItem(STORE,JSON.stringify({address, rdns, name}));
    else sessionStorage.removeItem(STORE);
  } catch { /* storage can be blocked */ }
}
function recall() {
  try {
    let address = localStorage.getItem(STORE);
    if (address?.startsWith('{')) {
      const previous = JSON.parse(address);
      if (!validAccount(previous.address) || !['wallet','watch'].includes(previous.mode)) return null;
      remember(previous);
      address = previous.address;
    }
    if (!validAccount(address)) return null;
    const choice = JSON.parse(sessionStorage.getItem(STORE));
    return choice?.address === address ? {...choice, mode:'wallet'} : {mode:'watch', address};
  } catch { return null; }
}
// Restore only an account that this provider still exposes to this origin.
async function restore() {
  const last = recall();
  if (wallet.mode || connecting || !validAccount(last?.address)) return;
  if (last.mode === 'watch') { Object.assign(wallet,{mode:'watch', address:last.address, chainId:314, name:'Watch only', rdns:''}); emit(); return; }
  if (last.mode !== 'wallet') return;
  for (const entry of found.values()) {
    if (entry.rdns !== (last.rdns || '')) continue;
    if (!last.rdns && last.name && entry.name !== last.name) continue;
    if (restoring.has(entry.provider)) continue;
    restoring.add(entry.provider);
    try {
      const accounts = await entry.provider.request({method:'eth_accounts'});
      if (wallet.mode || connecting || recall()?.address !== last.address) return;
      if (accounts?.[0]?.toLowerCase() !== last.address) continue;
      attach(entry,last.address);
      emit();
      return;
    } catch { /* a locked or unavailable wallet stays disconnected */ }
    finally { restoring.delete(entry.provider); }
  }
}

const onAccounts = accounts => {
  const next = accounts?.[0]?.toLowerCase?.();
  if (!validAccount(next)) return disconnect();
  if (next === wallet.address) return;
  Object.assign(wallet,{address:next, balance:null});
  remember();
  emit();
  refreshBalance();
};
const onChain = id => { wallet.chainId = chainNumber(id); emit(); };
function detach() {
  for (const [name,handler] of [['accountsChanged',onAccounts],['chainChanged',onChain]]) provider?.removeListener?.(name,handler);
  provider = null;
}
function attach(entry,address) {
  detach();
  provider = entry.provider;
  Object.assign(wallet,{mode:'wallet', address, chainId:null, name:entry.name, rdns:entry.rdns, balance:null});
  for (const [name,handler] of [['accountsChanged',onAccounts],['chainChanged',onChain]]) provider.on?.(name,handler);
  // A slow or unsupported chain read must never hold the account dialog open.
  readChain(entry.provider);
}
async function readChain(source) {
  try {
    const id = await source.request({method:'eth_chainId'});
    if (source === provider && wallet.chainId === null) onChain(id);
  } catch { /* the account can still sign messages */ }
}
export function disconnect() {
  detach();
  Object.assign(wallet,{mode:null, address:null, chainId:null, name:'', rdns:'', balance:null});
  notice = '';
  remember();
  emit();
}
export async function refreshBalance() {
  const {address} = wallet;
  if (!address) return;
  try {
    const wei = await readBalance(address,wallet.endpoint());
    if (wallet.address === address) { wallet.balance = wei; emit(); }
  } catch { /* the chip simply shows no balance */ }
}
async function connect(entry) {
  if (connecting) return;
  connecting = true;
  notice = 'Confirm the connection in ' + entry.name + '.';
  paint();
  try {
    const accounts = await entry.provider.request({method:'eth_requestAccounts'});
    const address = accounts?.[0]?.toLowerCase();
    if (!validAccount(address)) throw new Error('The wallet returned no account');
    if (wallet.mode || !$('#wallet-dialog').open) return;
    attach(entry,address);
    notice = '';
    remember();
    emit();
    finish();
    refreshBalance();
  } catch (error) {
    notice = reason(error);
    paint();
  } finally { connecting = false; }
}
export async function switchChain(id) {
  const chain = CHAINS[id], source = provider;
  if (!chain || !source) return false;
  const request = (method,params) => {
    if (source !== provider) throw new Error('Wallet disconnected');
    return source.request({method,params});
  };
  notice = `Confirm ${chain.name} in ${wallet.name}.`;
  paint();
  try {
    try {
      await request('wallet_switchEthereumChain',[{chainId:chain.chainId}]);
    } catch (error) {
      // 4902 means the wallet does not know the chain yet. Some wallets nest the code.
      if (error?.code === 4001) throw error;
      if ((error?.data?.originalError?.code ?? error?.code) !== 4902 && !/unrecognized chain/i.test(error?.message ?? '')) throw error;
      await request('wallet_addEthereumChain',[{chainId:chain.chainId, chainName:chain.name, rpcUrls:chain.rpcUrls,
        nativeCurrency:{name:'Filecoin', symbol:id === 314 ? 'FIL' : 'tFIL', decimals:18}, blockExplorerUrls:chain.blockExplorerUrls}]);
      if (Number(await request('eth_chainId')) !== id) await request('wallet_switchEthereumChain',[{chainId:chain.chainId}]);
    }
    const current = await request('eth_chainId');
    if (source !== provider) return false;
    wallet.chainId = chainNumber(current);
    notice = wallet.chainId === id ? '' : 'The wallet stayed on chain ' + wallet.chainId + '.';
    emit();
    return wallet.chainId === id;
  } catch (error) {
    if (source === provider) { notice = reason(error); paint(); }
    return false;
  }
}
export function parseAddress(text) {
  const value = text.trim();
  if (!/^0x[0-9a-f]{40}$/i.test(value)) throw new Error('Enter a full 0x address with 40 hex characters.');
  const body = value.slice(2);
  if (body !== body.toLowerCase() && body !== body.toUpperCase() && checksum(value) !== value) throw new Error('This address fails its checksum. Look for a typo.');
  if (value.toLowerCase() === ZERO) throw new Error('The zero address has no rails.');
  return value.toLowerCase();
}
function watch(text) {
  try {
    const address = parseAddress(text);
    detach();
    Object.assign(wallet,{mode:'watch', address, chainId:314, name:'Watch only', rdns:'', balance:null});
    notice = '';
    remember();
    emit();
    refreshBalance();
    finish();
  } catch (error) {
    notice = error.message;
    paint();
  }
}
wallet.sign = async text => {
  if (!provider) throw new Error('Connect a wallet to sign.');
  try {
    const signature = await provider.request({method:'personal_sign', params:personalSignParams(text,wallet.address)});
    if (typeof signature !== 'string' || !/^0x(?:[0-9a-f]{2})+$/i.test(signature)) throw new Error('The wallet returned no signature');
    return signature;
  } catch (error) { throw new Error(reason(error)); }
};

export const fil = wei => fixed(wei,18,BigInt(wei) >= 10n ** 21n ? 0 : 2) + ' FIL';
const tag = () => (wallet.mode === 'watch' ? 'WATCH · ' : '') + short(wallet.address) + (wallet.chainId === null || wallet.mode === 'watch' ? '' : ' · ' + wallet.chainId);

export function openWallet(then = null) {
  after = then;
  notice = '';
  opener = document.activeElement;
  discover();
  paint();
  $('#wallet-dialog').showModal();
}
function finish() {
  const next = after;
  after = null;
  $('#wallet-dialog').close();
  next?.();
}
function paint() {
  const on = Boolean(wallet.mode);
  $('#wallet-slot').innerHTML = on ? `<div class="account${wallet.mode === 'watch' ? ' watching' : ''}"><button type="button" id="account" title="${esc(wallet.address)}" aria-label="Account ${esc(wallet.address)}, open wallet panel">
      <code>${esc(tag())}</code>${wallet.balance === null ? '' : `<span id="balance">${fil(wallet.balance)}</span>`}</button>
      <button type="button" id="disconnect" aria-label="Disconnect" title="Disconnect"><svg viewBox="0 0 10 10" aria-hidden="true"><path d="M1 1l8 8M9 1L1 9"/></svg></button></div>` :
    `<button type="button" class="btn solid" id="connect">${roll('Connect wallet')}</button>`;
  $('#wallet-slot').onclick = event => {
    if (event.target.closest('#disconnect')) { disconnect(); $('#connect').focus(); }
    else if (event.target.closest('button')) openWallet();
  };
  const live = wallet.mode === 'wallet', list = [...found.entries()], typed = $('#watch-input')?.value ?? '';
  const network = wallet.chainId === null ? 'Chain unavailable' : 'Chain ' + wallet.chainId;
  $('#wallet-title').textContent = live ? wallet.name : on ? 'Watching an address' : 'Connect a wallet';
  $('#wallet-body').innerHTML = `${on ? `<div class="holder"><code>${esc(checksum(wallet.address))}</code>
      <p><span>${live ? network : 'Read only'}</span><span>${wallet.balance === null ? '' : fil(wallet.balance) + ' on mainnet'}</span></p></div>` :
    `<ul class="wallets">${list.map(([key,w]) => `<li><button type="button" data-wallet="${esc(key)}">${w.icon ? `<img src="${esc(w.icon)}" alt="" width="28" height="28">` : `<i>${esc(w.name[0])}</i>`}
      <span>${esc(w.name)}<small>${esc(w.rdns || 'Injected provider')}</small></span><b>Connect</b></button></li>`).join('') ||
      '<li class="none">No browser wallet found here. You can watch any address below.</li>'}</ul>`}
    ${live ? `<section><h3>Sign on any network. Switching is optional.</h3>
      <div class="networks" role="group" aria-label="Network">
        ${wallet.chainId === 314 ? '' : '<button type="button" data-chain="314">Switch to Filecoin 314</button>'}
        ${wallet.chainId === 314159 ? '' : '<button type="button" data-chain="314159">Switch to Calibration 314159</button>'}
      </div></section>` : ''}
    <section><h3><label for="watch-input">Watch an address</label></h3>
      <form class="watch" id="watch-form"><input id="watch-input" type="text" placeholder="0x…" maxlength="42" spellcheck="false" autocomplete="off" autocapitalize="off"><button type="submit" class="btn dark">${roll('Watch')}</button></form>
      <ul class="quick">${WATCH.map(([name,address]) => `<li><button type="button" data-watch="${address}"><span>${name}</span><code>${short(address)}</code></button></li>`).join('')}</ul></section>
    <p class="notice" role="status">${esc(notice)}</p>
    ${on ? `<button type="button" class="btn line wide" data-leave>${roll('Disconnect')}</button>` : ''}`;
  $('#watch-input').value = typed;
}
export function startWallet() {
  const dialog = $('#wallet-dialog');
  paint();
  dialog.addEventListener('click',event => {
    const hit = name => event.target.closest(`[data-${name}]`)?.dataset[name];
    if (event.target === dialog || event.target.closest('#wallet-close')) return dialog.close();
    if (hit('wallet')) connect(found.get(hit('wallet')));
    else if (hit('watch')) watch(hit('watch'));
    else if (hit('leave') !== undefined) { disconnect(); dialog.close(); }
    else if (hit('chain')) switchChain(Number(hit('chain')));
  });
  dialog.addEventListener('submit',event => { event.preventDefault(); watch($('#watch-input').value); });
  dialog.addEventListener('close',() => { after = null; notice = ''; if (opener?.isConnected) opener.focus(); else $('#wallet-slot button')?.focus(); });
  const discoverAndRestore = () => { discover(); restore(); };
  addEventListener('ethereum#initialized',discoverAndRestore);
  discoverAndRestore();
}
