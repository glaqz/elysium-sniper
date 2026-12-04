import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { formatEther, formatUnits } from './ethers.js';
import { addressOK, CHAIN, quote, rpc } from './chain.mjs';

const MAX_ORDERS = 12;
const usage = [
  'Elysium Trade Desk · chain 99901',
  '/buy CONTRACT HYPE [montra|ascend|uni] — queue a buy',
  '/sell CONTRACT TOKENS [montra|ascend|uni] — queue a sell',
  '/batch CONTRACT HYPE [montra|ascend|uni] — prepare the same buy for multiple wallets',
  '/snipe CONTRACT HYPE [montra|ascend|uni] — prepare launch settings in the browser',
  '/queue — see queued orders',
  '/quote — get live estimates for the queue',
  '/trade — open the queue for wallet approval',
  '/remove NUMBER — remove an order',
  '/clear — clear the queue',
  '/balance ADDRESS — check a public HYPE balance',
  '/status — check the Elysium RPC'
].join('\n');

function parseOrder(command,args) {
  const [address,amount,venue = 'montra',...extra] = args;
  if (extra.length || !addressOK(address ?? '') || !/^\d{1,39}(\.\d{1,18})?$/.test(amount ?? '') ||
      !(Number(amount) > 0) || !['montra','ascend','uni'].includes(venue)) return null;
  return {address:address.toLowerCase(),amount,side:command === 'buy' ? 'Buy' : 'Sell',venue:{uni:'Uniswap v4',ascend:'Ascend',montra:'Montra'}[venue]};
}

function orderLine(order,index) {
  return `${index+1}. ${order.side} ${order.amount} ${order.side === 'Buy' ? 'HYPE' : 'tokens'} · ${order.venue}\n${order.address}`;
}

function tradeLink(base,queue) {
  const url = new URL(base);
  const fragment = new URLSearchParams();
  for (const {side,address,amount,venue} of queue) fragment.append('trade',[side,address,amount,venue].join(','));
  url.hash = fragment.toString();
  return url.href;
}

export function createHandler({desk,allowed = new Set(),read = rpc,price = quote} = {}) {
  // Queues hold public order details for this process only.
  const queues = new Map();
  const active = new Set();
  return async message => {
    const id = message?.from?.id;
    if (!id || message.chat?.type !== 'private' || message.chat.id !== id ||
        typeof message.text !== 'string' || !message.text.startsWith('/')) return null;
    const [first,...args] = message.text.trim().split(/\s+/);
    const command = first.toLowerCase().split('@')[0].slice(1);
    const reply = text => ({chat_id:id,text});
    if (!allowed.has(String(id))) return command === 'start' || command === 'id'
      ? reply(`Your Telegram user ID is ${id}. Ask the bot operator to enable your account.`)
      : null;
    if (active.has(id)) return reply('A request is already running. Try again in a moment.');
    active.add(id);
    try {
      const queue = queues.get(id) ?? [];
      switch (command) {
        case 'start':
        case 'help': return {...reply(usage),reply_markup:{keyboard:[
          [{text:'/queue'},{text:'/quote'},{text:'/trade'}],
          [{text:'/status'},{text:'/help'}]
        ],resize_keyboard:true}};
        case 'id': return reply(`Your Telegram user ID is ${id}.`);
        case 'snipe': {
          const order = parseOrder('buy',args);
          if (!order) return reply('Use /snipe CONTRACT HYPE [montra|ascend|uni].');
          if (!desk) return reply('The browser Trade Desk has no URL configured.');
          const url = new URL(desk);
          url.hash = new URLSearchParams({snipe:[order.address,order.amount,order.venue].join(',')}).toString();
          return {...reply('Open the browser sniper to set the minimum output, fee cap and expiry. Wallet keys and launch execution stay in your browser.'),
            reply_markup:{inline_keyboard:[[{text:'Open launch sniper',url:url.href}]]}};
        }
        case 'batch': {
          const order = parseOrder('buy',args);
          if (!order) return reply('Use /batch CONTRACT HYPE [montra|ascend|uni]. HYPE is the amount per wallet.');
          if (!desk) return reply('The browser Trade Desk has no URL configured.');
          return {...reply(orderLine(order,0)+'\nAmount is per wallet. Open the desk, connect or unlock your wallets, then use Copy to all wallets → Get quotes → Submit trades.'),
            reply_markup:{inline_keyboard:[[{text:'Open batch buy',url:tradeLink(desk,[order])}]]}};
        }
        case 'buy':
        case 'sell': {
          const order = parseOrder(command,args);
          if (!order) return reply(`Use /${command} CONTRACT AMOUNT [montra|ascend|uni].`);
          if (queue.length >= MAX_ORDERS) return reply('The queue holds up to 12 orders. Remove one to continue.');
          queue.push(order);
          queues.set(id,queue);
          return reply(orderLine(order,queue.length-1)+'\nQueued. Use /quote or /trade.');
        }
        case 'queue': return reply(queue.map(orderLine).join('\n\n') || 'The queue is empty.');
        case 'clear': queues.delete(id); return reply('Queue cleared.');
        case 'remove': {
          const index = Number(args[0])-1;
          if (args.length !== 1 || !Number.isInteger(index) || index < 0 || index >= queue.length) return reply('Use /remove followed by an order number from /queue.');
          queue.splice(index,1);
          return reply('Order removed.');
        }
        case 'trade': {
          if (!desk) return reply('The browser Trade Desk has no URL configured. Quotes still work here.');
          const response = reply('Open the Trade Desk in the browser where you keep your wallets. Quotes refresh there before approval.');
          response.reply_markup = {inline_keyboard:[[{text:'Open Trade Desk',url:tradeLink(desk,queue)}]]};
          return response;
        }
        case 'quote': {
          if (!queue.length) return reply('Nothing to quote. Add an order with /buy or /sell.');
          const start = performance.now();
          const estimates = await Promise.allSettled(queue.map(order => price(order)));
          const lines = estimates.map((result,index) => {
            if (result.status !== 'fulfilled') return `${index+1}. ${queue[index].side} · no live quote for this route`;
            const trade = result.value;
            const symbol = trade.sell ? 'HYPE' : String(trade.symbol).replace(/[\p{C}\p{Zl}\p{Zp}]/gu,'').slice(0,32);
            return `${index+1}. ${queue[index].side} · estimated ${formatUnits(trade.output,trade.decimals)} ${symbol}`;
          });
          return reply(lines.join('\n')+`\n\nQuoted in ${((performance.now()-start)/1000).toFixed(1)} s. Use /trade to review minimums and approve.`);
        }
        case 'balance': {
          if (args.length !== 1 || !addressOK(args[0])) return reply('Use /balance followed by a public Elysium wallet address.');
          return reply(`${formatEther(BigInt(await read('eth_getBalance',[args[0],'latest'])))} HYPE\n${args[0]}`);
        }
        case 'status': {
          const start = performance.now();
          const block = await read('eth_blockNumber');
          return reply(`Elysium · chain 99901 · block ${BigInt(block)} · ${Math.round(performance.now()-start)} ms RPC response`);
        }
        default: return reply(usage);
      }
    } catch {
      return reply('The RPC or market service did not respond. Try again shortly.');
    } finally {
      active.delete(id);
    }
  };
}

async function run() {
  const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
  if (!token || !/^\d+:[\w-]+$/.test(token)) throw Error('Configure TELEGRAM_BOT_TOKEN with a BotFather token.');
  if (await rpc('eth_chainId') !== CHAIN) throw Error('The configured RPC did not return Elysium chain 99901.');
  const desk = process.env.TRADE_DESK_URL;
  if (desk && new URL(desk).protocol !== 'https:') throw Error('TRADE_DESK_URL must be HTTPS.');
  const allowed = new Set((process.env.TELEGRAM_ALLOWED_USER_IDS ?? '').split(',').map(id => id.trim()).filter(id => /^\d+$/.test(id)));
  const handle = createHandler({desk,allowed});
  async function telegram(method, body) {
    let res;
    try {
      const response = await fetch(`https://api.telegram.org/bot${token}/${method}`,{
        method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify(body),signal:AbortSignal.timeout(38000)
      });
      res = await response.json();
    } catch { throw Error(`${method} could not reach Telegram.`); }
    if (!res.ok) throw Object.assign(Error(`${method} failed (Telegram code ${Number(res.error_code) || 'unknown'}).`),{code:res.error_code});
    return res.result;
  }
  const me = await telegram('getMe',{});
  console.log(`Polling @${me.username} on Elysium. ${allowed.size} authorized user(s).`);
  let offset = 0;
  while (true) {
    try {
      const updates = await telegram('getUpdates',{offset,timeout:25,limit:20,allowed_updates:['message']});
      for (const update of updates) {
        const response = await handle(update.message);
        if (response) {
          try { await telegram('sendMessage',response); }
          catch (error) {
            // Advance after a reply failure to avoid applying a queue command twice.
            console.error(error.message);
          }
        }
        offset = update.update_id+1;
      }
    } catch (error) {
      if (error.code === 401 || error.code === 409) throw error;
      console.error(error.message);
      await delay(3000);
    }
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  run().catch(error => { console.error(error.message); process.exitCode = 1; });
}
