import { AbiCoder, Interface, ZeroAddress, keccak256, parseEther, parseUnits, toQuantity } from './ethers.js';

export const RPC = 'https://rpc.elysium.kinetiq.xyz';
const inBrowser = typeof window !== 'undefined';
const API = 'https://api.montramarkets.xyz';
const DEX = 'https://api.dexscreener.com';
const SAMPLE = '0xd12609ddb1cd18280c7c14fb2cb5091cfea37f2d';
const marketCache = new Map();
const tokenMeta = new Map();
export const CHAIN = '0x1863d';
export const EXPLORER = 'https://elysium.kinetiq.xyz';
const ROUTER = '0xa13f7611115752deb2b13813bdde16a5073e4b45';
const ASCEND_HOOK = '0xe0def4221b9840a610d4e7d55812a79a6431a8ec';
const ASCEND_ROUTER = '0x1b341fdd55d56f8e08409a2c25ddfad93eb03c1a';
const WHYPE = '0xba876237b0f021a6c6d852d6c26e107997cc5e81';
const ASCEND_INDEXER = 'https://indexer.ascendlaunch.xyz';
const ASCEND_DEPLOYMENT = '99901:'+ASCEND_HOOK;
const USDC = '0xb47c4c8f73f009cc0c0d3f92b388d13e293f0b65';
const ASCEND_API = 'https://api.ascendlaunch.xyz';
const PERMIT2 = '0x000000000022d473030f116ddee9f6b43ac78ba3';
const QUOTER = '0x379f556c5a748bd7cc9baf0f7a344094ac1814f5';
const HOOK = '0x6b1216a40b65c83e9c9e18a562c446697b8cf8ec';
const KNTQ = '0xe45a355d9e9cad2ad85f2d03e3ee3102a036acf0';
const TIERS = [[100,1],[500,10],[2500,50],[3000,60],[10000,200],[22000,440]];
const PATH = '(address intermediateCurrency,uint24 fee,int24 tickSpacing,address hooks,bytes hookData)[]';
const abi = new Interface([
  `function quoteExactInput((address exactCurrency,${PATH} path,uint128 exactAmount)) returns (uint256 amountOut,uint256 gasEstimate)`,
  'function execute(bytes commands,bytes[] inputs,uint256 deadline) payable',
  'function symbol() view returns (string)',
  'function decimals() view returns (uint8)',
  'function balanceOf(address) view returns (uint256)',
  'function allowance(address,address) view returns (uint256)',
  'function allowance(address,address,address) view returns (uint160,uint48,uint48)',
  'function approve(address,uint256)',
  'function approve(address,address,uint160,uint48)'
]);
const coder = AbiCoder.defaultAbiCoder();
export const addressOK = value => /^0x[0-9a-f]{40}$/i.test(value) && value.toLowerCase() !== ZeroAddress;

async function json(url, options = {}) {
  const response = await fetch(url, { ...options, signal: AbortSignal.timeout(9000) });
  if (!response.ok) throw Error(`Service returned HTTP ${response.status}.`);
  return response.json();
}
async function montra(path,validate) {
  const read = async url => {
    const data = await json(url);
    if (!validate(data)) throw Error('Invalid Montra response.');
    return data;
  };
  return inBrowser ? Promise.any([read(API+path),read('/montra'+path)]) : read(API+path);
}
function cached(cache,key,load) {
  const previous = cache.get(key);
  if (previous && previous.expires > Date.now()) return previous.promise;
  if (cache.size >= 256) cache.delete(cache.keys().next().value);
  const entry = {expires:Date.now()+30000,promise:load()};
  cache.set(key,entry);
  entry.promise.catch(() => { if (cache.get(key) === entry) cache.delete(key); });
  return entry.promise;
}
export const montraMarket = address => cached(marketCache,address,async () => {
  try {
    return await montra('/api/tokens/'+address,data => data.address?.toLowerCase() === address && !!data.pool);
  } catch {
    const indexed = await json(DEX+'/token-pairs/v1/elysium/'+address);
    if (!Array.isArray(indexed)) throw Error('No verified Montra pool is available.');
    const spacings = [...new Set([200,...TIERS.map(([,spacing]) => spacing)])];
    for (const pair of indexed) {
      const input = pair.quoteToken?.address?.toLowerCase();
      if (pair.chainId !== 'elysium' || pair.baseToken?.address?.toLowerCase() !== address ||
          ![ZeroAddress,KNTQ].includes(input)) continue;
      const tickSpacing = spacings.find(spacing => poolIdentity(address,input,spacing) === pair.pairAddress?.toLowerCase());
      if (tickSpacing !== undefined) return {
        ...pair.baseToken,address,priceUsd:pair.priceUsd,source:'DexScreener',poolId:pair.pairAddress,
        quote:{address:input},pool:{hook:HOOK,tickSpacing}
      };
    }
    throw Error('No verified Montra pool is available.');
  }
});
const ascendQuotes = [WHYPE,KNTQ,USDC];
const indexedAscendPools = new Map();
function ascendIdentity(token,quote,poolId) {
  return addressOK(token ?? '') && ascendQuotes.includes(quote) &&
    poolIdentity(token,quote,200,ASCEND_HOOK) === poolId?.toLowerCase();
}
function isAscendPair(pair) {
  return pair.chainId === 'elysium' && ascendIdentity(
    pair.baseToken?.address?.toLowerCase(),pair.quoteToken?.address?.toLowerCase(),pair.pairAddress);
}
function ascendIndex(path,query = {}) {
  return json(ASCEND_INDEXER+path+'?'+new URLSearchParams({...query,deployment:ASCEND_DEPLOYMENT}));
}
function isAscendPool(pool) {
  return ascendIdentity(pool.token?.toLowerCase(),pool.quote?.toLowerCase(),pool.pool_id);
}
function ascendMarketRow(pool) {
  const address = pool.token.toLowerCase();
  const quoteUsd = Number(pool.quote_usd);
  return {
    address,name:pool.name,symbol:pool.symbol,source:'Ascend',venue:'Ascend',
    quoteSymbol:pool.quote_symbol, poolId:pool.pool_id,
    marketCapUsd:Number(pool.mcap)*quoteUsd,
    priceUsd:Number(pool.last_price)*quoteUsd,
    volume24hUsd:Number(pool.volume_24h)*quoteUsd,
    marketUrl:'https://app.ascendlaunch.xyz/tokens/'+address
  };
}
export async function ascendMarkets() {
  const pools = await ascendIndex('/pools',{limit:'30'});
  if (!Array.isArray(pools)) throw Error('Ascend launches are unavailable.');
  const verified = pools.filter(isAscendPool);
  indexedAscendPools.clear();
  for (const pool of verified) {
    const key = pool.token.toLowerCase();
    if (!indexedAscendPools.has(key) || pool.quote.toLowerCase() === WHYPE) indexedAscendPools.set(key,pool);
  }
  return verified.map(ascendMarketRow);
}
function ascendPair(address) {
  const indexed = indexedAscendPools.get(address);
  if (indexed) return Promise.resolve({pairAddress:indexed.pool_id,quoteToken:{address:indexed.quote,symbol:indexed.quote_symbol}});
  return cached(marketCache,'ascend:'+address,async () => {
    try {
      const pairs = await json(DEX+'/token-pairs/v1/elysium/'+address);
      const verified = Array.isArray(pairs) ? pairs.filter(p => p.baseToken?.address?.toLowerCase() === address && isAscendPair(p)) : [];
      const pair = verified.find(p => p.quoteToken.address.toLowerCase() === WHYPE) ?? verified[0];
      if (pair) return pair;
    } catch { /* Try Ascend's own pool reads if discovery is unavailable. */ }
    const rows = await Promise.allSettled(ascendQuotes.map(quote =>
      ascendIndex('/pools/'+poolIdentity(address,quote,200,ASCEND_HOOK))));
    const pool = rows.find(row => row.status === 'fulfilled' && isAscendPool(row.value) &&
      row.value.token.toLowerCase() === address)?.value;
    if (pool) return {pairAddress:pool.pool_id,quoteToken:{address:pool.quote,symbol:pool.quote_symbol}};
    throw Error('No verified Ascend pool was found for this token.');
  });
}
export function marketDetails(token) {
  const address = token.address.toLowerCase();
  if (!addressOK(address)) throw Error('Invalid token address.');
  if (token.venue === 'Ascend') {
    const pool = ascendPair(address);
    return Promise.allSettled([
      pool.then(async ({pairAddress}) => {
        const details = await ascendIndex('/pools/'+pairAddress);
        if (!isAscendPool(details) || details.token.toLowerCase() !== address) throw Error('Ascend pool mismatch.');
        return {...ascendMarketRow(details),holders:details.holders,fee:details.base_fee_pips,
          priceQuote:details.last_price,quoteUsd:details.quote_usd};
      }),
      json(ASCEND_API+'/v1/tokens/'+address+'/metadata'),
      pool.then(({pairAddress}) => ascendIndex('/pools/'+pairAddress+'/swaps',{limit:'5'})),
      pool.then(({pairAddress}) => ascendIndex('/pools/'+pairAddress+'/candles',{tf:'1h',limit:'24'}))
    ]);
  }
  if (token.venue === 'Montra') return Promise.allSettled([
    montraMarket(address),
    ...['trades?limit=5','holders?limit=5','candles?interval=1h&limit=24','liquidity'].map(endpoint =>
      montra('/api/tokens/'+address+'/'+endpoint, data => !!data && typeof data === 'object'))
  ]);
  return Promise.allSettled([dexMarkets(address)]);
}
const marketRow = token => ({
  ...token, source:token.source ?? 'Montra',venue:'Montra',
  marketUrl:'https://montramarkets.xyz/token/'+token.address.toLowerCase()
});
export const marketExample = SAMPLE;
export async function markets() {
  const data = await montra('/api/tokens?sort=volume&limit=30',value => Array.isArray(value.tokens) && value.tokens.some(token => addressOK(token.address)));
  return data.tokens.filter(token => addressOK(token.address)).map(marketRow);
}
export async function searchMontra(query) {
  const term = query.trim().toLowerCase().slice(0,80);
  if (term.length < 2) return [];
  const data = await montra('/api/tokens?search='+encodeURIComponent(term)+'&limit=12',value => Array.isArray(value.tokens));
  return data.tokens.filter(token => addressOK(token.address) &&
    [token.name,token.symbol,token.address].some(value => String(value).toLowerCase().includes(term))).map(marketRow);
}
export async function marketByAddress(address) {
  return marketRow(await montraMarket(address));
}
export async function dexMarkets(query = 'elysium') {
  const address = query.trim().toLowerCase();
  const exact = addressOK(address);
  const payload = await json(exact
    ? DEX+'/token-pairs/v1/elysium/'+address
    : DEX+'/latest/dex/search?q='+encodeURIComponent(query));
  const pairs = (Array.isArray(payload) ? payload : payload.pairs ?? [])
    .filter(pair => pair.chainId === 'elysium' && addressOK(pair.baseToken?.address) &&
       (!exact || address === pair.baseToken.address.toLowerCase()))
    .sort((left,right) => (right.liquidity?.usd ?? 0)-(left.liquidity?.usd ?? 0));
  const unique = new Map();
  for (const pair of pairs) {
    const key = pair.baseToken.address.toLowerCase();
    const ascend = isAscendPair(pair);
    if (unique.has(key) && (!ascend || unique.get(key).venue === 'Ascend')) continue;
    const expectedDex = `https://dexscreener.com/elysium/${pair.pairAddress}`;
    unique.set(key,{
      ...pair.baseToken,address:key,priceUsd:pair.priceUsd,marketCapUsd:pair.marketCap,quoteSymbol:pair.quoteToken?.symbol,
      source:'DexScreener',venue:ascend ? 'Ascend' : 'Uniswap v4',
      marketUrl:ascend ? 'https://app.ascendlaunch.xyz/tokens/'+key : /^0x[a-f0-9]{40,64}$/i.test(pair.pairAddress) ? expectedDex : 'https://dexscreener.com/elysium'
    });
  }
  return [...unique.values()];
}
export async function rpc(method, params = []) {
  const endpoint = inBrowser ? '/rpc' : process.env.ELYSIUM_RPC_URL || RPC;
  const result = await json(endpoint, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc:'2.0', id:1, method, params })
  });
  if (result.error) throw Error(result.error.message);
  return result.result;
}
async function call(to, name, args, from) {
  const result = await rpc('eth_call', [{ to, data:abi.encodeFunctionData(name,args), ...(from && {from}) }, 'latest']);
  return abi.decodeFunctionResult(name,result);
}
const hop = (token, fee, spacing, hooks = ZeroAddress) => [token,fee,spacing,hooks,'0x'];
const pathsTo = token => TIERS.map(([fee, spacing]) => [hop(token,fee,spacing)]);
function poolIdentity(token,input,spacing,hook = HOOK) {
  return keccak256(coder.encode(['address','address','uint24','int24','address'],
    [...[token,input].sort(),8388608,spacing,hook]));
}

export function amountIn(value) {
  if (!/^\d+(\.\d{1,18})?$/.test(value)) throw Error('Enter a positive HYPE amount with up to 18 decimal places.');
  const amount = parseEther(value);
  if (amount <= 0n || amount >= 2n ** 128n) throw Error('Enter a valid positive HYPE amount.');
  return amount;
}
function metadataFor(token) {
  return cached(tokenMeta,token,async () => {
    const [[decimals],symbol] = await Promise.all([
      call(token,'decimals',[]),
      call(token,'symbol',[]).then(result => result[0]).catch(() => 'TOKEN')
    ]);
    return {decimals:Number(decimals),symbol};
  });
}
export function warmMarket(row) {
  return Promise.allSettled([
    metadataFor(row.address),
    ...(row.venue === 'Montra' ? [montraMarket(row.address)] : row.venue === 'Ascend' ? [ascendPair(row.address)] : [])
  ]);
}
async function quotePaths(token,venue,sell,ascendInput) {
  if (venue === 'Ascend') {
    const input = ascendInput;
    const launch = hop(sell ? input : token,8388608,200,ASCEND_HOOK);
    if (input === WHYPE) return [[launch]];
    return sell ? pathsTo(ZeroAddress).map(path => [launch,...path]) : pathsTo(input).map(path => [...path,launch]);
  }
  if (venue !== 'Montra') return pathsTo(sell ? ZeroAddress : token);
  const market = await montraMarket(token);
  const input = market.quote?.address?.toLowerCase();
  const {hook,tickSpacing} = market.pool ?? {};
  if (market.address?.toLowerCase() !== token || hook?.toLowerCase() !== HOOK ||
      !Number.isInteger(tickSpacing) || ![ZeroAddress,KNTQ].includes(input)) {
    throw Error('This Montra pool is outside the supported HYPE or KNTQ routes.');
  }
  if (poolIdentity(token,input,tickSpacing) !== market.poolId?.toLowerCase()) throw Error('Pool identity could not be verified.');
  const launch = hop(sell ? input : token,8388608,tickSpacing,HOOK);
  if (input === ZeroAddress) return [[launch]];
  return sell ? pathsTo(ZeroAddress).map(path => [launch,...path]) : pathsTo(KNTQ).map(path => [...path,launch]);
}
export async function quote(row,account) {
  const token = row.address.trim().toLowerCase();
  if (!addressOK(token)) throw Error('Enter a valid token contract address.');
  if (!/^\d+(\.\d{1,18})?$/.test(row.amount)) throw Error('Enter a positive trade amount.');
  const sell = row.side === 'Sell';
  const ascend = row.venue === 'Ascend';
  const ascendInput = ascend ? ascendPair(token).then(pair => pair.quoteToken.address.toLowerCase()) : null;
  const metadata = metadataFor(token);
  const amount = sell ? metadata.then(({decimals}) => parseUnits(row.amount,decimals)) : amountIn(row.amount);
  const trade = Promise.all([ascendInput,amount]).then(async ([input,value]) => {
    if (value <= 0n || value >= 2n ** 128n) throw Error('Enter a valid positive trade amount.');
    const quoteCurrency = input === WHYPE ? WHYPE : ZeroAddress;
    const currencyIn = sell ? token : quoteCurrency;
    const currencyOut = sell ? quoteCurrency : token;
    const paths = await quotePaths(token,row.venue,sell,input);
    return bestQuote(paths,{token,amount:value,currencyIn,currencyOut,sell,ascend},account);
  });
  const [result,{decimals,symbol}] = await Promise.all([trade,metadata]);
  return {...result,decimals:sell ? 18 : decimals,symbol};
}

async function bestQuote(paths, trade, account) {
  const args = path => [[trade.currencyIn,path,trade.amount]];
  let quoted;
  if (inBrowser && paths.length > 1) {
    try {
      const batch = paths.map((path,id) => ({
        jsonrpc:'2.0',id,method:'eth_call',
        params:[{to:QUOTER,data:abi.encodeFunctionData('quoteExactInput',args(path)),...(account && {from:account})},'latest']
      }));
      const replies = await json('/rpc',{
        method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(batch)
      });
      if (!Array.isArray(replies) || replies.length !== paths.length) throw Error('Invalid quote batch.');
      const byId = new Map(replies.map(reply => [reply.id,reply]));
      quoted = paths.map((_,id) => {
        const result = byId.get(id)?.result;
        return result && result !== '0x' ? abi.decodeFunctionResult('quoteExactInput',result)[0] : 0n;
      });
    } catch { /* Continue with independent RPC requests if batching is unavailable. */ }
  }
  if (!quoted) {
    quoted = await Promise.all(paths.map(path =>
      call(QUOTER,'quoteExactInput',args(path),account).then(([output]) => output).catch(() => 0n)
    ));
  }
  const best = quoted.reduce((best,output,index) =>
    output > 0n && output < 2n ** 128n && (!best || output > best.output) ? {path:paths[index],output} : best, null);
  if (!best) throw Error('No live quote for the supported pools. Check the token and try again.');
  return { ...best, ...trade, at:Date.now() };
}

export function transaction(result, from, minimum) {
  const deadline = BigInt(Math.floor(Date.now()/1000) + 120);
  const swap = coder.encode([`(address currencyIn,${PATH} path,uint256[] minHopPriceX36,uint128 amountIn,uint128 amountOutMinimum)`],
    [[result.currencyIn,result.path,[],result.amount,minimum]]);
  const sender = '0x0000000000000000000000000000000000000001';
  const router = '0x0000000000000000000000000000000000000002';
  if (result.ascend && (result.currencyIn === WHYPE || result.currencyOut === WHYPE)) {
    const settle = result.sell
      ? coder.encode(['address','uint256'], [result.currencyIn,result.amount])
      : coder.encode(['address','uint256','bool'], [WHYPE,result.amount,false]);
    const take = result.sell
      ? coder.encode(['address','address','uint256'], [WHYPE,router,0n])
      : coder.encode(['address','uint256'], [result.token,minimum]);
    const v4 = coder.encode(['bytes','bytes[]'], [result.sell ? '0x070c0e' : '0x070b0f',[swap,settle,take]]);
    const unwrap = coder.encode(['address','uint256'],[sender,result.sell ? minimum : 0n]);
    const wrap = coder.encode(['address','uint256'],[router,result.amount]);
    const [commands,inputs] = result.sell ? ['0x100c',[v4,unwrap]] : ['0x0b100c',[wrap,v4,unwrap]];
    return {from,to:ASCEND_ROUTER,value:result.sell ? '0x0' : toQuantity(result.amount),
      data:abi.encodeFunctionData('execute',[commands,inputs,deadline])};
  }
  const settle = coder.encode(['address','uint256'], [result.currencyIn,result.amount]);
  const take = coder.encode(['address','uint256'], [result.currencyOut,minimum]);
  const v4 = coder.encode(['bytes','bytes[]'], ['0x070c0f',[swap,settle,take]]);
  const sweep = coder.encode(['address','address','uint256'],
    [ZeroAddress,'0x0000000000000000000000000000000000000001',0n]);
  return { from, to:result.ascend ? ASCEND_ROUTER : ROUTER, value:result.sell ? '0x0' : toQuantity(result.amount), data:abi.encodeFunctionData('execute',['0x1004',[v4,sweep],deadline]) };
}

export async function nextSellApproval(trade, from) {
  const {token,amount} = trade;
  const spender = trade.ascend ? ASCEND_ROUTER : ROUTER;
  const [[balance],[approved],[permitted,expiry]] = await Promise.all([
    call(token,'balanceOf',[from]),
    call(token,'allowance(address,address)',[from,PERMIT2]),
    call(PERMIT2,'allowance(address,address,address)',[from,token,spender])
  ]);
  if (balance < amount) throw Error('This wallet has insufficient tokens for the sell.');
  if (approved < amount) {
    return {from,to:token,data:abi.encodeFunctionData('approve(address,uint256)',[PERMIT2,amount])};
  }
  const now = Math.floor(Date.now()/1000);
  if (permitted < amount || expiry < BigInt(now + 120)) {
    return {from,to:PERMIT2,data:abi.encodeFunctionData('approve(address,address,uint160,uint48)',[token,spender,amount,now+600])};
  }
  return null;
}
