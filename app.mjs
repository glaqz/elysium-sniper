import { formatEther, formatUnits, Wallet, HDNodeWallet, Interface, parseUnits, toQuantity } from './ethers.js';
import { CHAIN, EXPLORER, RPC, addressOK, amountIn, markets, marketByAddress, marketExample, marketDetails, ascendMarkets, searchMontra, dexMarkets, warmMarket, quote, rpc, transaction, nextSellApproval } from './chain.mjs';

const $ = selector => document.querySelector(selector);
const rows = [];
const hashes = new Set();
let catalog = [];
let marketSearch = [];
let searchTimer;
let searchGeneration = 0;
const MAX_WALLETS = 100;
const RPC_CONCURRENCY = 8;

async function inGroups(items, work) {
  const output = [];
  for (let index=0; index<items.length; index+=RPC_CONCURRENCY) {
    output.push(...await Promise.all(items.slice(index,index+RPC_CONCURRENCY).map(work)));
  }
  return output;
}
let account = '';
let extensionAccounts = [];
const localWallets = new Map();
let wallet = window.ethereum;
let busy = false;
let revision = 0;

function status(message, failed = false) {
  $('#status').textContent = message;
  $('#status').className = failed ? 'error' : '';
}

function amountLabel(amount, decimals) {
  const full = formatUnits(amount, decimals);
  const [whole, fraction] = full.split('.');
  if (!fraction) return full;
  const trimmed = fraction.slice(0, 8).replace(/0+$/, '');
  return trimmed ? `${whole}.${trimmed}` : whole === '0' && amount ? '<0.00000001' : whole;
}

function availableAccounts() {
  return [...new Set([...extensionAccounts.map(value => value.toLowerCase()), ...localWallets.keys()])];
}

function localTransactionParameters(from) {
  return Promise.all([rpc('eth_getTransactionCount',[from,'pending']),rpc('eth_gasPrice')]);
}
async function send(tx, gas, parameters) {
  const local = localWallets.get(tx.from.toLowerCase());
  if (!local) return wallet.request({method:'eth_sendTransaction',params:[{...tx,gas}]});
  const [nonce,gasPrice] = parameters ?? await localTransactionParameters(tx.from);
  const signed = await local.signTransaction({
    to:tx.to,data:tx.data ?? '0x',value:tx.value ?? 0,chainId:99901,nonce:Number(BigInt(nonce)),
    gasPrice:BigInt(gasPrice),gasLimit:BigInt(gas)*120n/100n,type:0
  });
  return rpc('eth_sendRawTransaction',[signed]);
}

async function waitReceipt(hash,label = 'Token approval') {
  if (!/^0x[0-9a-f]{64}$/i.test(hash)) throw Error('No valid transaction hash returned.');
  for (let attempt=0; attempt<25; attempt++) {
    const receipt = await rpc('eth_getTransactionReceipt',[hash]);
    if (receipt) {
      if (receipt.status !== '0x1') throw Error(label+' reverted.');
      return;
    }
    await new Promise(resolve => setTimeout(resolve,1200));
  }
  throw Error(label+' is still pending. Check Activity before retrying.');
}

function renderControls() {
  const active = rows.filter(row => !row.locked);
  $('#count').textContent = rows.length;
  const total = active.reduce((sum,row) => {
    try { return row.side === 'Sell' ? sum : sum + amountIn(row.amount); } catch { return sum; }
  },0n);
  $('#total').textContent = formatEther(total) + ' HYPE';
  $('#submit').disabled = busy || !active.length || active.some(row => !row.preview || !row.signer);
  $('#quotes').disabled = busy || !active.length;
  $('#add').disabled = busy || rows.length >= MAX_WALLETS;
  $('#wallet').disabled = busy;
  $('#sniper-arm').disabled = busy || Boolean(sniper);
  $('#wallet').textContent = account ? account.slice(0,6) + '…' + account.slice(-4) : 'Connect wallet';
  $('#wallet').title = account;
  $('#slippage').disabled = busy;
  for (const row of rows) {
    for (const field of row.element.querySelectorAll('input, select')) field.disabled = busy || row.locked;
    row.element.querySelector('.remove').disabled = busy;
    row.element.querySelector('.all-wallets').disabled = busy || row.locked || row.side !== 'Buy' || availableAccounts().length < 2;
    const signer = row.element.querySelector('.signer');
    const options = availableAccounts();
    if (!row.locked && !options.includes(row.signer)) row.signer = options[0] ?? '';
    if (!row.locked) {
      signer.replaceChildren(...(options.length ? options : ['']).map(value =>
        new Option(value ? value.slice(0,8)+'…'+value.slice(-5) : 'No wallet',value)));
      signer.value = row.signer;
    }
  }
  for (const button of document.querySelectorAll('.market button')) button.disabled = busy || rows.length >= MAX_WALLETS;
}

function result(row, message, css = '') {
  const node = row.element.querySelector('.result');
  node.textContent = message;
  node.className = 'result ' + css;
}

function clearPreview(row) {
  row.preview = null;
  if (!row.locked) result(row,'');
}

function addRow(token, reuseEmpty = true, update = true) {
  if (busy || rows.length >= MAX_WALLETS) return;
  const empty = reuseEmpty && token && rows.find(row => !row.address && !row.locked);
  if (empty) {
    empty.address = token.address;
    empty.venue = token.venue ?? 'Montra';
    empty.element.querySelector('.address').value = empty.address;
    empty.element.querySelector('.venue').value = empty.venue;
    empty.element.querySelector('.order-label').textContent = token.symbol;
    clearPreview(empty);
    empty.element.querySelector('.amount').focus();
    renderControls();
    return;
  }
  const element = $('#row-template').content.firstElementChild.cloneNode(true);
  const row = { element, address:token?.address ?? '', amount:token?.amount ?? '', venue:token?.venue ?? 'Montra', side:token?.side ?? 'Buy', signer:token?.signer ?? availableAccounts()[0] ?? '', preview:null, locked:false };
  element.querySelector('.order-label').textContent = token?.symbol ?? 'Token buy';
  element.querySelector('.amount-unit').textContent = row.side === 'Sell' ? 'Amount (tokens)' : 'Amount (HYPE)';
  for (const field of ['address','amount','venue','side','signer']) {
    const input = element.querySelector('.' + field);
    input.value = row[field];
    input.addEventListener('input', () => {
      row[field] = input.value.trim();
      element.querySelector('.amount-unit').textContent = row.side === 'Sell' ? 'Amount (tokens)' : 'Amount (HYPE)';
      if (field === 'address') element.querySelector('.order-label').textContent = 'Token buy';
      clearPreview(row);
      status('');
      renderControls();
    });
  }
  element.querySelector('.all-wallets').addEventListener('click', () => {
    try {
      if (!addressOK(row.address)) throw Error('Enter a token contract before copying this buy.');
      amountIn(row.amount);
      const others = availableAccounts().filter(signer => signer !== row.signer &&
        !rows.some(other => !other.locked && other.side === 'Buy' && other.signer === signer &&
          other.address.toLowerCase() === row.address.toLowerCase() && other.venue === row.venue &&
          other.amount === row.amount));
      if (rows.length + others.length > MAX_WALLETS) throw Error('The resulting queue would exceed 100 orders.');
      for (const signer of others) addRow({...row,signer},false,false);
      renderControls();
      status(others.length ? `Added the buy to ${others.length} more wallet(s). Get fresh quotes before submitting.` : 'This buy is already queued for each wallet.');
    } catch (error) { status(error.message,true); }
  });
  element.querySelector('.remove').addEventListener('click', () => {
    rows.splice(rows.indexOf(row),1);
    element.remove();
    if (!rows.length) addRow();
    renderControls();
  });
  rows.push(row);
  $('#rows').append(element);
  if (update) renderControls();
}

function mergeMarkets(...sources) {
  const unique = new Map();
  for (const token of sources.flat()) {
    if (!addressOK(token.address)) continue;
    const address = token.address.toLowerCase();
    const prior = unique.get(address);
    if (!prior || prior.source === 'DexScreener' && (token.source !== 'DexScreener' || token.venue !== 'Uniswap v4')) {
      unique.set(address,{...token,address});
    }
  }
  return [...unique.values()];
}
const usd = new Intl.NumberFormat('en-US',{style:'currency',currency:'USD',maximumSignificantDigits:5});
const marketCapFormat = new Intl.NumberFormat('en-US',{style:'currency',currency:'USD',notation:'compact',maximumFractionDigits:2});
function renderMarkets() {
  const query = $('#search').value.toLowerCase().trim();
  const host = $('#markets');
  host.replaceChildren();
  const local = catalog.filter(token => [token.name,token.symbol,token.address].some(value => String(value).toLowerCase().includes(query)));
  const venue = $('#market-venue').value;
  const filtered = mergeMarkets(local,query ? marketSearch : []).filter(token => !venue || token.venue === venue).slice(0,60);
  if (!filtered.length) host.textContent = query ? 'No Elysium matches. Search by contract address or add it to a trade.' : 'Market feeds unavailable. Retry or search by contract address.';
  for (const token of filtered) {
    const row = document.createElement('div');
    row.className = 'market';
    const icon = document.createElement('span');
    icon.className = 'coin';
    icon.textContent = (token.symbol || '?').slice(0,3);
    const label = document.createElement('div');
    const name = document.createElement('a');
    name.className = 'market-name';
    name.href = token.marketUrl;
    name.target = '_blank';
    name.rel = 'noopener';
    name.textContent = token.symbol;
    const detail = document.createElement('small');
    const cap = Number(token.marketCapUsd);
    detail.textContent = token.source + (token.quoteSymbol ? ' · '+token.quoteSymbol : '') +
      (cap > 0 && Number.isFinite(cap) ? ' · MCap ' + marketCapFormat.format(cap) : '') +
      ' · ' + token.address.slice(0,6) + '…' + token.address.slice(-4);
    label.append(name,detail);
    const button = document.createElement('button');
    button.textContent = '+';
    button.setAttribute('aria-label', 'Add ' + token.symbol);
    button.addEventListener('click', () => {
      addRow(token);
      void warmMarket(token);
    });
    const info = document.createElement('button');
    info.textContent = 'Details';
    info.setAttribute('aria-label','Details for '+token.symbol);
    info.addEventListener('click', () => void showMarketDetails(token));
    const actions = document.createElement('div');
    actions.className = 'market-actions';
    actions.append(info,button);
    row.append(icon,label,actions);
    host.append(row);
  }
  renderControls();
}
async function refreshMarkets() {
  if ($('#refresh').disabled) return;
  $('#refresh').disabled = true;
  const update = (items,primary) => {
    catalog = primary ? mergeMarkets(items,catalog) : mergeMarkets(catalog,items);
    renderMarkets();
  };
  const tasks = [
    markets().then(items => update(items,true)),
    marketByAddress(marketExample).then(item => update([item],true)),
    ascendMarkets().then(items => update(items,true)),
    dexMarkets().then(items => update(items,false)),
    dexMarkets('ascend').then(items => update(items.filter(item => item.venue === 'Ascend'),false))
  ];
  const results = await Promise.allSettled(tasks);
  if (results.every(result => result.status === 'rejected') && !catalog.length) renderMarkets();
  $('#refresh').disabled = false;
}
function searchMarkets() {
  const query = $('#search').value.trim();
  const generation = ++searchGeneration;
  marketSearch = [];
  clearTimeout(searchTimer);
  renderMarkets();
  if (query.length < 2) return;
  searchTimer = setTimeout(async () => {
    const reads = [dexMarkets(query)];
    reads.unshift(addressOK(query) ? marketByAddress(query.toLowerCase()).then(token => [token]) : searchMontra(query));
    const results = await Promise.allSettled(reads);
    if (generation !== searchGeneration) return;
    marketSearch = mergeMarkets(...results.flatMap(result => result.status === 'fulfilled' ? [result.value] : []));
    renderMarkets();
  },250);
}

function drawMarketCapChart(token,market,candles) {
  const figure = $('#market-chart');
  const canvas = $('#market-chart-canvas');
  const ascend = token.venue === 'Ascend';
  const supplyBasis = Number(market?.marketCapUsd)/Number(market?.priceUsd);
  const source = ascend ? candles : candles?.candles;
  const points = (Array.isArray(source) ? source : []).map(candle => {
    const close = Number(ascend ? candle.c : candle.close);
    const rate = Number(ascend ? market?.quoteUsd : candle.quoteUsd);
    return {time:Number(candle.t)*(ascend ? 1000 : 1),cap:close*rate*supplyBasis};
  }).filter(point => point.cap > 0 && Number.isFinite(point.cap) && Number.isFinite(point.time))
    .sort((a,b) => a.time-b.time).slice(-24);
  if (points.length < 2) return;
  figure.hidden = false;
  const width = Math.max(1,canvas.clientWidth);
  const height = 126;
  const scale = Math.min(window.devicePixelRatio || 1,2);
  canvas.width = width*scale;
  canvas.height = height*scale;
  const ctx = canvas.getContext('2d');
  ctx.scale(scale,scale);
  const min = Math.min(...points.map(point => point.cap));
  const max = Math.max(...points.map(point => point.cap));
  const start = points[0].time;
  const end = points.at(-1).time;
  const xy = (point,index) => [
    5+(end === start ? index/(points.length-1) : (point.time-start)/(end-start))*(width-10),
    max === min ? height/2 : height-8-(point.cap-min)/(max-min)*(height-16)
  ];
  for (const y of [8,height/2,height-8]) {
    ctx.fillStyle = '#dbe6f9';
    ctx.fillRect(0,y,width,1);
  }
  ctx.beginPath();
  points.forEach((point,index) => {
    const [x,y] = xy(point,index);
    if (index === 0) ctx.moveTo(x,y);
    else ctx.lineTo(x,y);
  });
  ctx.strokeStyle = '#2459c8';
  ctx.lineWidth = 2.5;
  ctx.lineJoin = 'round';
  ctx.stroke();
  $('#market-chart-range').textContent = marketCapFormat.format(min) + ' – ' + marketCapFormat.format(max);
  $('#market-chart-note').textContent = ascend
    ? 'Estimated with the current supply basis and quote-to-USD rate.'
    : 'Estimated with the current supply basis and each candle’s quote-to-USD rate.';
  canvas.setAttribute('aria-label',`Estimated hourly market cap ranged from ${marketCapFormat.format(min)} to ${marketCapFormat.format(max)} across ${points.length} points.`);
}

let detailRevision = 0;
let detailedMarket;
async function showMarketDetails(token) {
  const dialog = $('#market-dialog');
  detailedMarket = token;
  $('#market-use-sniper').disabled = Boolean(sniper);
  const revision = ++detailRevision;
  const metrics = $('#market-metrics');
  const trades = $('#market-trades');
  const status = $('#market-detail-status');
  $('#market-title').textContent = token.symbol + ' · ' + token.venue;
  $('#market-contract').textContent = token.address;
  $('#market-external').href = token.marketUrl;
  $('#market-docs').href = token.venue === 'Montra' ? 'https://montramarkets.xyz/docs/api'
    : token.venue === 'Ascend' ? 'https://docs.ascendlaunch.xyz/integration.md' : 'https://docs.dexscreener.com/api/reference';
  metrics.replaceChildren();
  trades.replaceChildren();
  $('#market-trades-section').hidden = true;
  $('#market-chart').hidden = true;
  status.textContent = 'Loading market details…';
  dialog.showModal();

  function metric(name,value) {
    if (value === undefined || value === null || value === '') return;
    const label = document.createElement('dt');
    const figure = document.createElement('dd');
    label.textContent = name;
    figure.textContent = value;
    metrics.append(label,figure);
  }
  function dollars(value) {
    const number = Number(value);
    return number > 0 && Number.isFinite(number) ? usd.format(number) : undefined;
  }
  try {
    const [summary,extra,holders,candles,liquidity] = (await marketDetails(token)).map(entry => entry.value);
    if (revision !== detailRevision || !dialog.open) return;
    const market = Array.isArray(summary) ? summary[0] : summary;
    metric('Market cap',dollars(market?.marketCapUsd ?? token.marketCapUsd));
    if (token.venue === 'Montra') {
      metric('24h volume',dollars(market?.volume24hUsd));
      metric('Holders',market?.holders ?? holders?.count);
      metric('Pool fee',Number.isFinite(market?.totalFeePips) ? market.totalFeePips/10000+'%' : null);
      const latest = liquidity?.hours?.at(-1);
      metric('Outside liquidity',Number.isFinite(latest?.outsideShareBps) ? latest.outsideShareBps/100+'%' : null);
      for (const entry of extra?.trades?.slice(0,5) ?? []) {
        if (!/^0x[0-9a-f]{64}$/i.test(entry.txHash)) continue;
        const item = document.createElement('li');
        const a = document.createElement('a');
        a.href = EXPLORER+'/tx/'+entry.txHash;
        a.target = '_blank';
        a.rel = 'noopener';
        a.textContent = `${entry.isBuy ? 'Buy' : 'Sell'} · ${new Date(entry.t).toLocaleTimeString()}`;
        item.append(a);
        trades.append(item);
      }
      $('#market-trades-section').hidden = !trades.childElementCount;
    } else if (token.venue === 'Ascend') {
      metric('Metadata',extra?.name || extra?.symbol);
      metric('24h volume',dollars(market?.volume24hUsd));
      metric('Holders',market?.holders);
      metric('Base pool fee',Number.isFinite(market?.fee) ? market.fee/10000+'%' : null);
      metric('Pool quote asset',market?.quoteSymbol ?? token.quoteSymbol);
    }
    if (market) drawMarketCapChart(token,market,candles);
    status.textContent = market ? 'Source: '+(market.source ?? (token.venue === 'Montra' ? 'Montra' : 'DexScreener'))
      : 'Live details are unavailable. Showing the last market cap when available.';
  } catch {
    if (revision === detailRevision && dialog.open) status.textContent = 'Market details are unavailable.';
  }
}

function slippageBps() {
  const value = $('#slippage').value.trim();
  if (!/^\d+(\.\d{1,2})?$/.test(value) || Number(value) > 25) throw Error('Set slippage between 0% and 25%.');
  return BigInt(Math.round(Number(value) * 100));
}

async function network() {
  if (await wallet.request({method:'eth_chainId'}) === CHAIN) return;
  try {
    await wallet.request({method:'wallet_switchEthereumChain',params:[{chainId:CHAIN}]});
  } catch (error) {
    if (error.code !== 4902 && error.data?.originalError?.code !== 4902) throw error;
    await wallet.request({method:'wallet_addEthereumChain',params:[{
      chainId:CHAIN, chainName:'Elysium', rpcUrls:[RPC], blockExplorerUrls:[EXPLORER],
      nativeCurrency:{name:'HYPE',symbol:'HYPE',decimals:18}
    }]});
    if (await wallet.request({method:'eth_chainId'}) !== CHAIN) {
      await wallet.request({method:'wallet_switchEthereumChain',params:[{chainId:CHAIN}]});
    }
  }
}

function walletChanged() {
  revision++;
  rows.forEach(clearPreview);
  renderControls();
}

$('#wallet').addEventListener('click', async () => {
  if (!wallet) { status('Open this page in a browser with an EVM wallet extension.',true); return; }
  busy = true;
  renderControls();
  try {
    await wallet.request({method:'eth_requestAccounts'});
    await network();
    extensionAccounts = await wallet.request({method:'eth_accounts'});
    [account = ''] = extensionAccounts;
    if (!account) throw Error('No wallet account is available.');
    walletChanged();
    status('Wallet connected to Elysium.');
  } catch (error) { status(error.message,true); }
  finally { busy = false; renderControls(); }
});
wallet?.on?.('accountsChanged', accounts => {
  extensionAccounts = accounts;
  [account = ''] = accounts;
  walletChanged();
});
wallet?.on?.('chainChanged', walletChanged);

$('#quotes').addEventListener('click', async () => {
  busy = true;
  const currentRevision = revision;
  const started = performance.now();
  renderControls();
  try {
    const bps = slippageBps();
    const chainCheck = rpc('eth_chainId').then(value => value === CHAIN,() => false);
    const active = rows.filter(row => !row.locked);
    active.forEach(row => { clearPreview(row); result(row,'Quoting…'); });
    status('Reading live pool quotes…');
    await inGroups(active,async row => {
      try {
        const [live,correctChain] = await Promise.all([quote(row,row.signer || undefined),chainCheck]);
        if (!correctChain) throw Error('Could not verify the Elysium RPC chain.');
        if (revision !== currentRevision) return;
        const minimum = live.output * (10000n - bps) / 10000n;
        if (!minimum) throw Error('Increase the amount to get a positive minimum output.');
        row.preview = {...live, minimum};
        row.element.querySelector('.order-label').textContent = live.symbol;
        result(row,`Estimated ${amountLabel(live.output,live.decimals)} ${live.sell ? 'HYPE' : live.symbol} · minimum ${amountLabel(minimum,live.decimals)}`,'ok');
      } catch (error) {
        if (revision === currentRevision) result(row,error.message,'error');
      }
    });
    if (revision !== currentRevision) status('Wallet changed. Get fresh quotes.',true);
    else if (active.every(row => row.preview)) {
      const duration = ((performance.now()-started)/1000).toFixed(1);
      const next = availableAccounts().length ? 'Review the minimum amounts before submitting.' : 'Connect or create a wallet to submit.';
      status(`Quotes ready. ${next} Quote time ${duration} s.`);
    }
    else status('Check the orders with quote errors and try again.',true);
  } catch (error) { status(error.message,true); }
  finally { busy = false; renderControls(); }
});

async function track(hash, symbol) {
  if (hashes.has(hash)) return;
  hashes.add(hash);
  void fetch('/activity',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({hash,label:symbol.slice(0,120)})}).catch(()=>{});
  $('#activity-empty').hidden = true;
  const entry = document.createElement('li');
  const label = document.createElement('span');
  const link = document.createElement('a');
  label.textContent = symbol + ' · submitted · ';
  link.href = EXPLORER + '/tx/' + hash;
  link.target = '_blank';
  link.rel = 'noopener';
  link.textContent = hash.slice(0,10) + '…';
  entry.append(label,link);
  $('#activity').prepend(entry);
  for (let attempt = 0; attempt < 45; attempt++) {
    try {
      const receipt = await rpc('eth_getTransactionReceipt',[hash]);
      if (receipt) {
        label.textContent = symbol + (receipt.status === '0x1' ? ' · confirmed · ' : ' · reverted · ');
        return;
      }
    } catch { /* A temporary RPC error does not change transaction status. */ }
    await new Promise(resolve => setTimeout(resolve,2000));
  }
  label.textContent = symbol + ' · confirmation pending · ';
}

async function submitOrder(item, expectedRevision) {
  const {row,from,preview} = item;
  let requesting = false;
  try {
    if (revision !== expectedRevision) throw Error('Wallet changed. Refresh quotes for the remaining orders.');
    if (Date.now() - preview.at > 60000) throw Error('Quote expired. Get fresh quotes.');
    const local = localWallets.has(from);
    if (!local && (await wallet.request({method:'eth_chainId'}) !== CHAIN ||
        !(await wallet.request({method:'eth_accounts'})).some(value => value.toLowerCase() === from))) {
      throw Error('The order wallet is unavailable on Elysium.');
    }
    if (item.preview.sell) {
      for (let step = 0; step < 2; step++) {
        if (revision !== expectedRevision) throw Error('Wallet changed. Refresh quotes.');
        const approval = await nextSellApproval(item.preview,from);
        if (!approval) break;
        result(row,'Confirm the token spending approval…');
        const approvalGas = await rpc('eth_estimateGas',[approval]);
        if (revision !== expectedRevision) throw Error('Wallet changed. Refresh quotes.');
        const approvalHash = await send(approval,approvalGas);
        if (/^0x[0-9a-f]{64}$/i.test(approvalHash)) void track(approvalHash,item.preview.symbol+' approval');
        await waitReceipt(approvalHash);
      }
    }
    if (Date.now() - preview.at > 60000) throw Error('Quote expired after approvals. Get fresh quotes.');
    result(row,'Simulating…');
    const tx = transaction(preview,from,preview.minimum);
    const [gas,parameters] = await Promise.all([
      rpc('eth_estimateGas',[tx]),local ? localTransactionParameters(from) : undefined
    ]);
    if (revision !== expectedRevision) throw Error('Wallet changed. Refresh quotes.');
    result(row,local ? 'Submitting…' : 'Approve the trade in your wallet…');
    requesting = true;
    const hash = await send(tx,gas,parameters);
    if (!/^0x[0-9a-f]{64}$/i.test(hash)) throw Error('No valid transaction hash was returned.');
    row.locked = true;
    result(row,'Submitted. Track confirmation in Activity.','ok');
    void track(hash,preview.symbol);
  } catch (error) {
    row.preview = null;
    if (requesting && error.code !== 4001) {
      row.locked = true;
      result(row,'Submission status unknown. Check your wallet history before retrying.','error');
    } else {
      result(row,error.code === 4001 ? 'Wallet approval declined.' : error.message,'error');
    }
    throw error;
  }
}

$('#submit').addEventListener('click', async () => {
  busy = true;
  renderControls();
  try {
    const queue = rows.filter(row => !row.locked).map(row => ({row,preview:row.preview,from:row.signer}));
    const extension = queue.filter(item => !localWallets.has(item.from));
    if (extension.length) await network();
    const expectedRevision = revision;
    if (queue.some(item => !item.from || !item.preview || item.row.preview !== item.preview || Date.now() - item.preview.at > 60000)) {
      throw Error('Get fresh quotes before approving. Quotes expire after 60 seconds.');
    }
    const groups = new Map();
    for (const item of queue) {
      if (!groups.has(item.from)) groups.set(item.from,[]);
      groups.get(item.from).push(item);
    }
    const balances = new Map(await inGroups([...groups],async ([from,orders]) => {
      const value = orders.reduce((sum,{preview}) => sum + (preview.sell ? 0n : preview.amount),0n);
      try { return [from, BigInt(await rpc('eth_getBalance',[from,'pending'])) > value ? '' : 'Wallet needs HYPE on Elysium for orders and gas.']; }
      catch { return [from,'Wallet balance could not be checked.']; }
    }));
    status(`Submitting ${queue.length} order(s) across ${groups.size} wallet(s)…`);
    const lanes = [...groups].filter(([from]) => localWallets.has(from)).map(([,orders]) => orders);
    if (extension.length) lanes.push(extension);
    const outcomes = await inGroups(lanes,async orders => {
      const outcome = {sent:0, error:''};
      for (const item of orders) {
        const balanceError = balances.get(item.from);
        if (balanceError) {
          item.row.preview = null;
          result(item.row,balanceError,'error');
          outcome.error = balanceError;
          continue;
        }
        try { await submitOrder(item,expectedRevision); outcome.sent++; }
        catch (error) {
          outcome.error = error.code === 4001 ? 'Wallet approval declined.' : 'Check the orders with errors.';
          break;
        }
      }
      return outcome;
    });
    const sent = outcomes.reduce((sum,outcome) => sum+outcome.sent,0);
    const error = outcomes.find(outcome => outcome.error)?.error;
    if (error) {
      // Require a new review before submitting any unsent rows.
      for (const row of rows) if (!row.locked) row.preview = null;
      status((sent ? `${sent} submitted. ` : '')+error,true);
    } else status(`${sent} ${sent === 1 ? 'trade' : 'trades'} submitted.`);
  } catch (error) {
    rows.forEach(clearPreview);
    status(error.message,true);
  } finally { busy = false; renderControls(); }
});

const dialog = $('#wallet-dialog');
const backupLink = $('#download-wallet');
let backupUrl;
function clearBackupLink() {
  if (backupUrl) URL.revokeObjectURL(backupUrl);
  backupUrl = undefined;
  backupLink.removeAttribute('href');
  backupLink.hidden = true;
}
const vaultKey = 'elysium.encrypted-wallets.v1';
const unlockedGroups = new Set();
function vaultEntries() {
  try {
    const items = JSON.parse(localStorage.getItem(vaultKey) ?? '[]');
    return Array.isArray(items) ? items.filter(entry =>
      addressOK(entry?.id ?? '') && Array.isArray(entry.addresses) && typeof entry.backup === 'string') : [];
  } catch { return []; }
}
function saveWalletGroup(signers,backup) {
  const addresses = signers.map(signer => signer.address.toLowerCase());
  const id = addresses[0];
  const groups = vaultEntries();
  const previous = groups.find(group => group.id === id);
  if (!previous || previous.addresses.length <= addresses.length) {
    localStorage.setItem(vaultKey,JSON.stringify([...groups.filter(group => group.id !== id),{id,addresses,backup}]));
  }
  if (!previous || previous.addresses.length <= addresses.length || previous.addresses.every(address => localWallets.has(address))) {
    unlockedGroups.add(id);
  }
}
function renderVault() {
  const entries = vaultEntries();
  const stored = new Set(entries.flatMap(entry => entry.addresses));
  const locked = [...stored].filter(address => !localWallets.has(address)).length;
  $('#vault-status').textContent = stored.size
    ? `${stored.size} saved · ${localWallets.size} unlocked · ${locked} locked in this browser`
    : 'Generate or restore a wallet to save its encrypted backup in this browser.';
  $('#unlock-wallets').disabled = !entries.some(entry => !unlockedGroups.has(entry.id) && entry.addresses.some(address => !localWallets.has(address)));
  $('#lock-wallets').disabled = !localWallets.size;
}
function openWalletDialog(mode) {
  if (busy) return;
  const restore = mode === 'restore';
  const unlock = mode === 'unlock';
  const generate = mode === 'generate';
  if (unlock) {
    const locked = vaultEntries().filter(entry => !unlockedGroups.has(entry.id) && entry.addresses.some(address => !localWallets.has(address)));
    if (!locked.length) return;
    $('#vault-group').replaceChildren(...locked.map(entry => new Option(
      `${entry.addresses.length} wallet(s) · ${entry.id.slice(0,8)}…${entry.id.slice(-4)}`,entry.id)));
  }
  $('#wallet-title').textContent = unlock ? 'Unlock saved wallets' : restore ? 'Restore backup' : 'Generate wallet';
  $('#wallet-instructions').textContent = unlock ? 'Enter this group’s backup password to use its wallets again.'
    : restore ? 'Choose the encrypted JSON backup you saved and enter its password.'
    : 'Set a backup password of at least 12 characters. An encrypted backup will also be downloaded.';
  $('#vault-group-field').hidden = !unlock;
  $('#backup-file-field').hidden = !restore;
  $('#wallet-count-field').hidden = !generate;
  $('#backup-password').autocomplete = generate ? 'new-password' : 'current-password';
  $('#create-wallet').hidden = !generate;
  $('#import-wallet').hidden = !restore;
  $('#unlock-wallet-group').hidden = !unlock;
  $('#wallet-status').textContent = '';
  dialog.showModal();
  $(restore ? '#backup-file' : '#backup-password').focus();
}
$('#manage').addEventListener('click', () => openWalletDialog('generate'));
$('#restore-wallet').addEventListener('click', () => openWalletDialog('restore'));
$('#unlock-wallets').addEventListener('click', () => openWalletDialog('unlock'));
$('#lock-wallets').addEventListener('click', () => {
  if (busy) return;
  if (sniper) finishSniper(sniper,'Idle','Wallets locked. Sniper disarmed.');
  unlockedGroups.clear();
  localWallets.clear();
  $('#wallets').replaceChildren();
  walletChanged();
  renderSniperWallets();
  renderVault();
});
window.addEventListener('storage',event => { if (event.key === vaultKey) renderVault(); });
dialog.addEventListener('close', () => {
  $('#backup-password').value = '';
  $('#backup-file').value = '';
  clearBackupLink();
});
dialog.addEventListener('cancel', event => { if (busy) event.preventDefault(); });

function addLocalWallet(signer) {
  const key = signer.address.toLowerCase();
  if (localWallets.has(key)) return;
  localWallets.set(key,signer);
  const entry = document.createElement('li');
  const label = document.createElement('span');
  label.textContent = signer.address;
  const copy = document.createElement('button');
  copy.textContent = 'Copy address';
  copy.addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(signer.address); copy.textContent = 'Copied'; }
    catch { copy.textContent = 'Select address to copy'; }
  });
  entry.append(label,copy);
  $('#wallets').append(entry);
}

function deriveWallets(first,count) {
  if (!first.mnemonic?.phrase) throw Error('The backup has no seed phrase.');
  const parent = HDNodeWallet.fromPhrase(first.mnemonic.phrase,first.mnemonic.password,"m/44'/60'/0'/0");
  if (parent.deriveChild(0).address !== first.address) throw Error('The backup derivation path does not match.');
  return Array.from({length:count},(_,index) => parent.deriveChild(index));
}
async function readEncryptedWallets(data,password) {
  if (data.format === 'elysium-hd-wallets-v1') {
    if (!Number.isInteger(data.count) || data.count < 1 || data.count > MAX_WALLETS) throw Error('Invalid wallet count.');
    const first = await Wallet.fromEncryptedJson(JSON.stringify(data.root),password);
    return {signers:deriveWallets(first,data.count),root:first};
  }
  const wallets = data.format === 'elysium-wallets-v1' ? data.wallets : [data];
  if (!Array.isArray(wallets) || wallets.length < 1 || wallets.length > 12) throw Error('Invalid backup.');
  const signers = [];
  for (const value of wallets) signers.push(await Wallet.fromEncryptedJson(JSON.stringify(value),password));
  return {signers};
}
async function encryptedWalletBackup({signers,root},password) {
  if (root) {
    const entry = JSON.parse(await root.encrypt(password));
    return JSON.stringify(signers.length === 1 ? entry : {format:'elysium-hd-wallets-v1',count:signers.length,root:entry});
  }
  const wallets = [];
  for (const signer of signers) wallets.push(JSON.parse(await signer.encrypt(password)));
  return JSON.stringify(wallets.length === 1 ? wallets[0] : {format:'elysium-wallets-v1',wallets});
}
async function manageWallet(mode) {
  if (busy) return;
  const generate = mode === 'generate';
  const restore = mode === 'restore';
  const unlock = mode === 'unlock';
  const password = $('#backup-password').value;
  const feedback = $('#wallet-status');
  const file = $('#backup-file').files[0];
  const group = unlock ? vaultEntries().find(entry => entry.id === $('#vault-group').value) : null;
  const count = Number($('#wallet-count').value);
  if (!password || (generate && password.length < 12)) {
    feedback.textContent = generate ? 'Use a backup password of at least 12 characters.' : 'Enter the backup password.';
    return;
  }
  if (generate && (!Number.isInteger(count) || count < 1 || count > MAX_WALLETS)) {
    feedback.textContent = 'Generate 1 to 100 wallets at a time.';
    return;
  }
  if (restore && (!file || file.size > 64000) || unlock && !group) {
    feedback.textContent = unlock ? 'This saved wallet group is unavailable.' : 'Choose an encrypted wallet JSON backup.';
    return;
  }
  busy = true;
  renderControls();
  for (const button of dialog.querySelectorAll('button')) button.disabled = true;
  feedback.textContent = generate ? 'Encrypting the wallet backup…' : 'Unlocking wallets…';
  try {
    const root = generate ? Wallet.createRandom() : null;
    const decoded = generate ? {signers:deriveWallets(root,count),root}
      : await readEncryptedWallets(JSON.parse(unlock ? group.backup : await file.text()),password);
    const {signers} = decoded;
    const backup = unlock ? null : await encryptedWalletBackup(decoded,password);
    if (generate) {
      clearBackupLink();
      backupUrl = URL.createObjectURL(new Blob([backup],{type:'application/json'}));
      backupLink.href = backupUrl;
      backupLink.download = count === 1 ? 'elysium-'+signers[0].address+'.json' : 'elysium-'+count+'-wallets.json';
      backupLink.hidden = false;
      backupLink.click();
    }
    for (const signer of signers) addLocalWallet(signer);
    let saved = true;
    if (unlock) unlockedGroups.add(group.id);
    else {
      try { saveWalletGroup(signers,backup); }
      catch { saved = false; }
    }
    walletChanged();
    renderSniperWallets();
    renderVault();
    const label = signers.length === 1 ? 'Wallet' : `${signers.length} wallets`;
    feedback.textContent = label+(generate ? ' generated.' : unlock ? ' unlocked.' : ' restored.')+
      (saved ? '' : ' Browser storage failed. Keep the encrypted backup to restore later.');
  } catch { feedback.textContent = 'Wallet backup could not be unlocked or created. Check your password and try again.'; }
  finally {
    busy = false;
    $('#backup-password').value = '';
    for (const button of dialog.querySelectorAll('button')) button.disabled = false;
    renderControls();
  }
}
$('#create-wallet').addEventListener('click',()=>void manageWallet('generate'));
$('#import-wallet').addEventListener('click',()=>void manageWallet('restore'));
$('#unlock-wallet-group').addEventListener('click',()=>void manageWallet('unlock'));
renderVault();
const fundDialog = $('#fund-dialog');
const fundABI = new Interface([
  'function decimals() view returns (uint8)',
  'function symbol() view returns (string)',
  'function balanceOf(address) view returns (uint256)',
  'function transfer(address,uint256) returns (bool)'
]);
let fundingPlan;
function fundStatus(text,failed = false) {
  $('#fund-status').textContent = text;
  $('#fund-status').className = failed ? 'error' : '';
}
function clearFundingPlan() {
  fundingPlan = undefined;
  $('#fund-send').disabled = true;
  $('#fund-plan').replaceChildren();
  fundStatus('');
}
function recipientFields() {
  const from = $('#fund-source').value;
  const custom = $('#fund-mode').value === 'custom';
  const list = $('#fund-recipients');
  const previous = new Map([...list.querySelectorAll('label')].map(entry => [
    entry.dataset.address,[entry.querySelector('[type=checkbox]').checked,entry.querySelector('[type=text]').value]
  ]));
  list.replaceChildren();
  for (const [address,signer] of localWallets) {
    if (address === from) continue;
    const row = document.createElement('label');
    row.dataset.address = address;
    const check = document.createElement('input');
    check.type = 'checkbox';
    check.checked = previous.get(address)?.[0] ?? true;
    const name = document.createElement('span');
    name.textContent = signer.address;
    const amount = document.createElement('input');
    amount.type = 'text';
    amount.inputMode = 'decimal';
    amount.placeholder = '0.00';
    amount.setAttribute('aria-label','Amount for '+signer.address);
    amount.value = previous.get(address)?.[1] ?? '';
    amount.hidden = !custom;
    row.append(check,name,amount);
    list.append(row);
  }
  if (!list.childElementCount) list.textContent = 'Generate or restore a recipient wallet first.';
}
function fundingFields() {
  $('#fund-token-field').hidden = $('#fund-kind').value === 'native';
  $('#fund-amount-field').hidden = $('#fund-mode').value === 'custom';
  $('#fund-amount-label').textContent = $('#fund-mode').value === 'total' ? 'Total amount to split' : 'Amount per wallet';
  recipientFields();
  clearFundingPlan();
}
$('#fund-wallets').addEventListener('click', () => {
  if (busy) return;
  const sources = availableAccounts();
  const select = $('#fund-source');
  const previous = select.value;
  select.replaceChildren(...sources.map(address => new Option(address,address)));
  if (!sources.length) select.append(new Option('Connect or restore a source wallet',''));
  else select.value = previous && sources.includes(previous) ? previous : sources[0];
  fundingFields();
  fundDialog.showModal();
});
for (const selector of ['#fund-source','#fund-kind','#fund-mode']) $(selector).addEventListener('change',fundingFields);
for (const selector of ['#fund-token','#fund-amount','#fund-recipients']) $(selector).addEventListener('input',clearFundingPlan);
fundDialog.addEventListener('cancel',event => { if (busy) event.preventDefault(); });

async function tokenRead(token,method,args = []) {
  const data = fundABI.encodeFunctionData(method,args);
  const raw = await rpc('eth_call',[{to:token,data},'latest']);
  return fundABI.decodeFunctionResult(method,raw)[0];
}
function transferAmount(value,decimals) {
  if (!/^\d{1,78}(\.\d{1,80})?$/.test(value)) throw Error('Enter a valid positive distribution amount.');
  const amount = parseUnits(value,decimals);
  if (amount <= 0n || amount >= 2n ** 256n) throw Error('Distribution amount is out of range.');
  return amount;
}
function freezeFunding(locked) {
  busy = locked;
  renderControls();
  for (const input of fundDialog.querySelectorAll('input,select,button')) input.disabled = locked;
  $('#fund-send').disabled = locked || !fundingPlan;
}
async function verifyFunding(plan) {
  if (!availableAccounts().includes(plan.from)) throw Error('Source wallet is unavailable.');
  const gasEstimates = await inGroups(plan.items, async item => {
    if (plan.token) {
      const raw = await rpc('eth_call',[item.tx,'pending']);
      if (raw !== '0x' && !fundABI.decodeFunctionResult('transfer',raw)[0]) throw Error('The token rejected a transfer.');
    }
    return await rpc('eth_estimateGas',[item.tx]);
  });
  const [native,gasPrice,tokens] = await Promise.all([
    rpc('eth_getBalance',[plan.from,'pending']).then(BigInt),
    rpc('eth_gasPrice').then(BigInt),
    plan.token ? tokenRead(plan.token,'balanceOf',[plan.from]) : null
  ]);
  const gas = gasEstimates.reduce((sum,value) => sum + BigInt(value)*120n/100n*gasPrice,0n);
  if (native < gas + (plan.token ? 0n : plan.total)) throw Error('Insufficient HYPE for the transfers and estimated gas.');
  if (plan.token && tokens < plan.total) throw Error('Insufficient token balance for the selected recipients.');
  return {gas,gasEstimates};
}
$('#fund-review').addEventListener('click',async () => {
  clearFundingPlan();
  freezeFunding(true);
  try {
    const from = $('#fund-source').value;
    if (!addressOK(from)) throw Error('Connect or restore a source wallet first.');
    const selected = [...$('#fund-recipients').querySelectorAll('label')].filter(row => row.querySelector('[type=checkbox]').checked);
    if (!selected.length || selected.length > MAX_WALLETS) throw Error('Select 1 to 100 recipient wallets.');
    const token = $('#fund-kind').value === 'token' ? $('#fund-token').value.trim().toLowerCase() : '';
    if ($('#fund-kind').value === 'token' && !addressOK(token)) throw Error('Enter a valid ERC-20 token contract.');
    const [decimals,symbol] = token ? await Promise.all([
      tokenRead(token,'decimals').then(Number),
      tokenRead(token,'symbol').then(value => value.slice(0,20)).catch(() => 'tokens')
    ]) : [18,'HYPE'];
    if (decimals > 80) throw Error('This token uses unsupported decimals.');
    const mode = $('#fund-mode').value;
    const amount = mode === 'custom' ? 0n : transferAmount($('#fund-amount').value.trim(),decimals);
    const size = BigInt(selected.length);
    if (mode === 'total' && amount < size) throw Error('The total is too small to split across the selected wallets.');
    const items = selected.map((entry,index) => {
      const address = entry.dataset.address;
      const value = mode === 'total' ? amount/size + (BigInt(index) < amount%size ? 1n : 0n) :
        mode === 'each' ? amount : transferAmount(entry.querySelector('[type=text]').value.trim(),decimals);
      const tx = token
        ? {from,to:token,value:'0x0',data:fundABI.encodeFunctionData('transfer',[address,value])}
        : {from,to:address,value:toQuantity(value)};
      return {address,value,tx};
    });
    const total = items.reduce((sum,item) => sum + item.value,0n);
    const plan = {from,token,items,total,symbol,decimals};
    const {gas} = await verifyFunding(plan);
    for (const {address,value} of items) {
      const item = document.createElement('li');
      item.textContent = `${formatUnits(value,decimals)} ${symbol} → ${address}`;
      $('#fund-plan').append(item);
    }
    fundingPlan = plan;
    fundStatus(`Review ${formatUnits(total,decimals)} ${symbol} to ${items.length} wallet(s). Gas budget estimated at ${formatEther(gas)} HYPE.`);
  } catch (error) { fundStatus(error.message,true); }
  finally { freezeFunding(false); }
});
$('#fund-send').addEventListener('click',async () => {
  const plan = fundingPlan;
  if (!plan || busy) return;
  fundingPlan = undefined;
  freezeFunding(true);
  let confirmed = 0;
  let submitted = 0;
  let attempting = false;
  try {
    const local = localWallets.has(plan.from);
    if (!local) await network();
    const {gasEstimates} = await verifyFunding(plan);
    const output = [...$('#fund-plan').children];
    for (const [index,item] of plan.items.entries()) {
      if (!local && (await wallet.request({method:'eth_chainId'}) !== CHAIN ||
          !(await wallet.request({method:'eth_accounts'})).some(value => value.toLowerCase() === plan.from))) {
        throw Error('The source wallet changed.');
      }
      fundStatus(`Sending transfer ${index+1} of ${plan.items.length}…`);
      attempting = true;
      const hash = await send(item.tx,gasEstimates[index]);
      if (!/^0x[0-9a-f]{64}$/i.test(hash)) throw Error('No transaction hash returned.');
      attempting = false;
      submitted++;
      const link = document.createElement('a');
      link.href = EXPLORER+'/tx/'+hash;
      link.target = '_blank';
      link.rel = 'noopener';
      link.textContent = ' · Submitted ↗';
      output[index].append(link);
      void track(hash,`${plan.symbol} funding to ${item.address.slice(0,8)}…`);
      await waitReceipt(hash,'Transfer');
      link.textContent = ' · Confirmed ↗';
      confirmed++;
    }
    fundStatus(`${confirmed} transfers confirmed.`);
  } catch (error) {
    const message = error.code === 4001 ? 'Wallet approval declined.' :
      attempting ? 'The last submission is uncertain. Check wallet history before creating another distribution.' : error.message;
    fundStatus(`${confirmed} confirmed, ${submitted} submitted. ${message}`,true);
  } finally { freezeFunding(false); }
});
let sniper;
let sniperTimer;
let sniperClock;
let checkingSniperQuote = false;
const sniperSettings = [...document.querySelectorAll('.sniper-fields input,.sniper-fields select')];
const sniperFields = [...sniperSettings,$('#sniper-consent')];
const sniperSettingsKey = 'elysium.sniper-settings.v1';
try {
  const saved = JSON.parse(localStorage.getItem(sniperSettingsKey) ?? '{}');
  for (const field of sniperSettings) {
    if (typeof saved[field.id] === 'string' && saved[field.id].length <= 128 && field.id !== 'sniper-start') field.value = saved[field.id];
  }
} catch { /* Storage may be disabled. */ }
$('#sniper-consent').checked = false;
function saveSniperSettings() {
  try {
    localStorage.setItem(sniperSettingsKey,JSON.stringify(Object.fromEntries(sniperSettings
      .filter(field => field.id !== 'sniper-start').map(field => [field.id,field.value]))));
  } catch { /* The current session still works. */ }
}
for (const field of sniperSettings) field.addEventListener('change',saveSniperSettings);

function sniperStatus(message,failed = false) {
  $('#sniper-status').textContent = message;
  $('#sniper-status').className = failed ? 'error' : '';
}
function sniperRecipients() {
  return [...$('#sniper-wallets').querySelectorAll('input:checked')].map(input => input.value);
}
function updateSniperTotal() {
  const recipients = sniperRecipients();
  $('#sniper-wallet-count').textContent = localWallets.size ? `Browser wallets · ${recipients.length} of ${localWallets.size} selected` : 'Select browser wallets';
  try {
    const total = amountIn($('#sniper-spend').value.trim()) * BigInt(recipients.length);
    const gas = amountIn($('#sniper-gas').value.trim()) * BigInt(recipients.length);
    $('#sniper-total').textContent = `Maximum ${formatEther(total)} HYPE spend + ${formatEther(gas)} HYPE gas.`;
  } catch { $('#sniper-total').textContent = ''; }
}
function renderSniperWallets() {
  const container = $('#sniper-wallets');
  const existing = new Map([...container.querySelectorAll('input')].map(input => [input.value,input.checked]));
  container.replaceChildren();
  if (!localWallets.size) container.textContent = 'Generate or restore browser wallets first.';
  const all = document.createElement('button');
  all.type = 'button';
  all.textContent = 'Select all';
  all.disabled = Boolean(sniper);
  all.addEventListener('click',() => {
    for (const input of container.querySelectorAll('input')) input.checked = true;
    updateSniperTotal();
  });
  const clear = document.createElement('button');
  clear.type = 'button';
  clear.textContent = 'Clear selection';
  clear.disabled = Boolean(sniper);
  clear.addEventListener('click',() => {
    for (const input of container.querySelectorAll('input')) input.checked = false;
    updateSniperTotal();
  });
  if (localWallets.size) container.append(all,clear);
  for (const [address,signer] of localWallets) {
    const label = document.createElement('label');
    const check = document.createElement('input');
    check.type = 'checkbox';
    check.value = address;
    check.checked = existing.get(address) ?? false;
    check.disabled = Boolean(sniper);
    const name = document.createElement('span');
    name.textContent = signer.address;
    label.append(check,name);
    container.append(label);
  }
  updateSniperTotal();
}
function sniperState(state) {
  $('#sniper-state').textContent = state;
  $('#launch-sniper').dataset.state = state.toLowerCase();
  for (const field of [...sniperFields,...$('#sniper-wallets').querySelectorAll('input,button')]) field.disabled = Boolean(sniper);
  $('#sniper-arm').disabled = busy || Boolean(sniper);
  $('#sniper-check').disabled = Boolean(sniper) || checkingSniperQuote;
  $('#sniper-stop').disabled = !sniper || Boolean(sniper.stopAfterWave);
  $('#sniper-stop').textContent = sniper?.broadcasting ? 'Stop remaining' : 'Disarm';
}
function updateSniperClock() {
  const now = Date.now();
  const startsLater = sniper && now < sniper.startAt;
  $('#sniper-time-label').textContent = startsLater ? 'Starts in' : 'Time remaining';
  const seconds = sniper ? Math.max(0,Math.ceil(((startsLater ? sniper.startAt : sniper.expires)-now)/1000)) : 0;
  $('#sniper-time').textContent = sniper
    ? `${Math.floor(seconds/60)}:${String(seconds%60).padStart(2,'0')}`
    : '—';
}
function showSniperQuote(probe) {
  $('#sniper-quote').textContent = `${amountLabel(probe.output,probe.decimals)} ${probe.symbol}`;
}
function readSniperOrder() {
  const address = $('#sniper-token').value.trim().toLowerCase();
  if (!addressOK(address)) throw Error('Enter a valid token contract.');
  const amount = $('#sniper-spend').value.trim();
  amountIn(amount);
  return {address,amount,venue:$('#sniper-venue').value,side:'Buy'};
}
$('#market-use-sniper').addEventListener('click',() => {
  if (!detailedMarket || sniper) return;
  $('#sniper-token').value = detailedMarket.address;
  $('#sniper-venue').value = detailedMarket.venue;
  $('#sniper-quote').textContent = '—';
  $('#sniper-ready').textContent = '—';
  $('#sniper-consent').checked = false;
  $('#market-dialog').close();
  $('#launch-sniper').scrollIntoView({block:'start'});
  $('#sniper-spend').focus({preventScroll:true});
});
$('#sniper-check').addEventListener('click',async () => {
  if (sniper || checkingSniperQuote) return;
  checkingSniperQuote = true;
  $('#sniper-check').disabled = true;
  try {
    const order = readSniperOrder();
    sniperStatus('Checking the live route…');
    const [probe,chain] = await Promise.all([quote(order,sniperRecipients()[0]),rpc('eth_chainId')]);
    if (chain !== CHAIN) throw Error('Could not verify Elysium chain 99901.');
    if (sniper || JSON.stringify(order) !== JSON.stringify(readSniperOrder())) return;
    showSniperQuote(probe);
    sniperStatus('Quote checked. Set your entry limits and arm when ready.');
  } catch (error) {
    if (!sniper) sniperStatus(error.message,true);
  } finally {
    checkingSniperQuote = false;
    $('#sniper-check').disabled = Boolean(sniper);
  }
});
function finishSniper(run,state,message,failed = false) {
  if (sniper !== run) return;
  sniper = null;
  clearTimeout(sniperTimer);
  clearInterval(sniperClock);
  updateSniperClock();
  $('#sniper-consent').checked = false;
  sniperState(state);
  sniperStatus(message,failed);
}
function retrySniper(run,message) {
  if (sniper !== run) return;
  sniperStatus(message);
  const delay = Math.max(run.interval,Math.min(15000,run.startAt-Date.now()));
  sniperTimer = setTimeout(() => void checkSniper(run),delay);
}
async function checkSniper(run) {
  if (sniper !== run) return;
  if (Date.now() >= run.expires) {
    finishSniper(run,'Expired','Watch window ended. No buys were submitted.');
    return;
  }
  if (Date.now() < run.startAt) { retrySniper(run,'Waiting for the scheduled start'); return; }
  if (busy) { retrySniper(run,'Waiting for the active wallet operation'); return; }
  let ownsBusy = false;
  try {
    if (!(await run.chain)) throw Error('Could not verify Elysium chain 99901.');
    // One live probe avoids quoting every wallet before a launch pool is usable.
    const probe = await quote(run.order,run.wallets[0]);
    if (sniper !== run) return;
    showSniperQuote(probe);
    const minimum = transferAmount(run.minimum,probe.decimals);
    if (probe.output < minimum) { retrySniper(run,'Waiting for your minimum output'); return; }
    if (sniper !== run || busy || Date.now() >= run.expires) { retrySniper(run,'Waiting for a fresh entry'); return; }
    busy = true;
    ownsBusy = true;
    renderControls();
    sniperState('Preflight');
    sniperStatus('Checking each wallet’s quote, balance and gas limit…');
    const prepared = await inGroups(run.wallets,async from => {
      if (sniper !== run) return {from,error:'Disarmed.'};
      try {
        const live = from === run.wallets[0] ? probe : await quote(run.order,from);
        if (live.output < minimum) throw Error('Output below your minimum.');
        const slipMinimum = live.output*(10000n-run.slippage)/10000n;
        const tx = transaction(live,from,slipMinimum > minimum ? slipMinimum : minimum);
        const [gas,parameters,balance] = await Promise.all([
          rpc('eth_estimateGas',[tx]),localTransactionParameters(from),rpc('eth_getBalance',[from,'pending'])
        ]);
        const fee = BigInt(gas)*120n/100n*BigInt(parameters[1]);
        if (fee > run.gasCap) throw Error('Estimated gas exceeds your cap.');
        if (BigInt(balance) < live.amount+fee) throw Error('Wallet has insufficient HYPE.');
        return {from,tx,gas,parameters,at:live.at,symbol:live.symbol};
      } catch (error) { return {from,error:error.message}; }
    });
    if (sniper !== run) return;
    const ready = prepared.filter(item => !item.error);
    $('#sniper-ready').textContent = `${ready.length} / ${run.wallets.length}`;
    if (!ready.length) {
      const reason = prepared[0]?.error ?? 'No wallet passed preflight.';
      busy = false;
      renderControls();
      sniperState('Armed');
      retrySniper(run,reason);
      return;
    }
    if (Date.now() >= run.expires) {
      finishSniper(run,'Expired','Watch window ended before broadcast. No buys were submitted.');
      return;
    }
    run.broadcasting = true;
    sniperState('Submitting');
    sniperStatus(`Submitting ${ready.length} ready wallet(s)…`);
    const sent = await inGroups(ready,async item => {
      if (run.stopAfterWave || Date.now() >= run.expires || Date.now()-item.at > 60000) return 'skipped';
      try {
        const hash = await send(item.tx,item.gas,item.parameters);
        if (!/^0x[0-9a-f]{64}$/i.test(hash)) return 'unknown';
        void track(hash,item.symbol+' sniper · '+item.from.slice(0,8)+'…');
        return 'submitted';
      } catch { return 'unknown'; }
    });
    const count = sent.filter(value => value === 'submitted').length;
    const uncertain = sent.filter(value => value === 'unknown').length;
    const skipped = run.wallets.length-count-uncertain;
    finishSniper(run,run.stopAfterWave ? 'Stopped' : 'Complete',`${count} submitted, ${skipped} skipped, ${uncertain} uncertain.${uncertain ? ' Check wallet history before rearming.' : ' Track confirmations in Activity.'}`,uncertain > 0);
  } catch (error) {
    if (sniper !== run) return;
    if (run.broadcasting) finishSniper(run,'Stopped','Batch status may be incomplete. Check Activity and wallet history before rearming.',true);
    else if (!(await run.chain)) finishSniper(run,'Stopped',error.message,true);
    else {
      sniperState('Armed');
      retrySniper(run,'Waiting for a verified quote');
    }
  } finally {
    if (ownsBusy) { busy = false; renderControls(); }
  }
}
$('#sniper-arm').addEventListener('click',() => {
  if (sniper || busy) return;
  try {
    const order = readSniperOrder();
    const wallets = sniperRecipients();
    if (!wallets.length) throw Error('Select at least one unlocked browser wallet.');
    if (!$('#sniper-consent').checked) throw Error('Authorize the one-shot entry before arming.');
    const gasCap = amountIn($('#sniper-gas').value.trim());
    const minimum = $('#sniper-min').value.trim();
    if (!/^\d{1,39}(\.\d{1,18})?$/.test(minimum) || !(Number(minimum) > 0)) throw Error('Set a positive minimum token output.');
    const slip = $('#sniper-slip').value.trim();
    if (!/^\d+(\.\d{1,2})?$/.test(slip) || Number(slip) > 25) throw Error('Set slippage between 0% and 25%.');
    const minutes = Number($('#sniper-window').value);
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > 60) throw Error('Choose a watch window from 1 to 60 minutes.');
    const startValue = $('#sniper-start').value;
    const startAt = startValue ? new Date(startValue).getTime() : Date.now();
    if (!Number.isFinite(startAt) || startValue && startAt <= Date.now()) throw Error('Choose a future start time or leave it empty.');
    const interval = Number($('#sniper-interval').value);
    if (![1500,3000,5000].includes(interval)) throw Error('Choose a valid quote interval.');
    saveSniperSettings();
    sniper = {
      order,wallets,minimum,startAt,interval,
      gasCap,slippage:BigInt(Math.round(Number(slip)*100)),expires:startAt+minutes*60000,
      chain:rpc('eth_chainId').then(value => value === CHAIN,() => false)
    };
    $('#sniper-ready').textContent = '—';
    $('#sniper-quote').textContent = '—';
    updateSniperClock();
    sniperClock = setInterval(updateSniperClock,1000);
    sniperState('Armed');
    sniperStatus(startValue ? 'Waiting for the scheduled start.' : 'Watching for a verified entry…');
    void checkSniper(sniper);
  } catch (error) { sniperStatus(error.message,true); }
});
$('#sniper-stop').addEventListener('click',() => {
  if (!sniper) return;
  if (!sniper.broadcasting) {
    finishSniper(sniper,'Idle','Sniper disarmed.');
    return;
  }
  sniper.stopAfterWave = true;
  sniperState('Submitting');
  sniperStatus('Stopping after the current group. Already submitted trades will remain in Activity.');

});
window.addEventListener('pagehide',() => {
  if (!sniper) return;
  if (sniper.broadcasting) sniper.stopAfterWave = true;
  else finishSniper(sniper,'Idle','Page closed. Sniper disarmed.');
});
for (const selector of ['#sniper-wallets','#sniper-spend','#sniper-gas']) $(selector).addEventListener('input',updateSniperTotal);
for (const selector of ['#sniper-token','#sniper-venue','#sniper-spend']) $(selector).addEventListener('input',() => {
  $('#sniper-quote').textContent = '—';
  $('#sniper-ready').textContent = '—';
  $('#sniper-consent').checked = false;
});
renderSniperWallets();
$('#slippage').addEventListener('input', () => { rows.forEach(clearPreview); renderControls(); });
$('#add').addEventListener('click', () => addRow());
$('#refresh').addEventListener('click', refreshMarkets);
$('#search').addEventListener('input', searchMarkets);
$('#market-venue').addEventListener('change',renderMarkets);
const handoff = new URLSearchParams(location.hash.slice(1));
for (const line of handoff.getAll('trade').slice(0,12)) {
  const [side,address,amount,venue,...extra] = line.split(',');
  if (extra.length || !['Buy','Sell'].includes(side) || !addressOK(address) ||
      !['Montra','Ascend','Uniswap v4'].includes(venue) || !/^\d{1,39}(\.\d{1,18})?$/.test(amount) ||
      !(Number(amount) > 0)) continue;
  addRow({address,amount,side,venue,symbol:side+' '+address.slice(0,8)+'…'});
}
const [snipeAddress,snipeAmount,snipeVenue] = (handoff.get('snipe') ?? '').split(',');
if (addressOK(snipeAddress ?? '') && /^\d{1,39}(\.\d{1,18})?$/.test(snipeAmount ?? '') &&
    ['Montra','Ascend','Uniswap v4'].includes(snipeVenue)) {
  $('#sniper-token').value = snipeAddress;
  $('#sniper-spend').value = snipeAmount;
  $('#sniper-venue').value = snipeVenue;
  $('#launch-sniper').scrollIntoView();
}
if (handoff.has('trade') || handoff.has('snipe')) history.replaceState(null,'',location.pathname+location.search);
if (!rows.length) addRow();
void refreshMarkets();
setInterval(() => { if (!document.hidden) void refreshMarkets(); },45000);

async function loadActivity() {
  try {
    const response = await fetch('/activity');
    if (!response.ok) return;
    for (const {tx_hash,label} of await response.json()) {
      if (!/^0x[0-9a-f]{64}$/.test(tx_hash) || hashes.has(tx_hash)) continue;
      hashes.add(tx_hash);
      const item = document.createElement('li');
      const link = document.createElement('a');
      link.href = EXPLORER+'/tx/'+tx_hash;
      link.target = '_blank';
      link.rel = 'noopener';
      link.textContent = tx_hash.slice(0,10)+'…';
      item.append(label+' · ',link);
      $('#activity').append(item);
      $('#activity-empty').hidden = true;
    }
  } catch { /* Live activity still works if storage is unavailable. */ }
}
void loadActivity();
