import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { neon } from '@neondatabase/serverless';
import { readFile } from 'node:fs/promises';
import { timingSafeEqual } from 'node:crypto';
import { fetchRpc } from './rpc-upstream.mjs';

const rpc = process.env.ELYSIUM_RPC_URL || 'https://rpc.elysium.kinetiq.xyz';
const sql = process.env.DATABASE_URL ? neon(process.env.DATABASE_URL) : null;
const deskPassword = process.env.DESK_PASSWORD;
const needsPassword = process.env.NODE_ENV === 'production' && (!deskPassword || deskPassword.length < 12);
const auth = deskPassword ? Buffer.from('Basic '+Buffer.from('desk:'+deskPassword).toString('base64')) : null;
const montra = 'https://api.montramarkets.xyz';
const methods = new Set(['eth_chainId','eth_blockNumber','eth_gasPrice','eth_getTransactionCount','eth_sendRawTransaction','eth_call','eth_getBalance','eth_estimateGas','eth_getTransactionReceipt']);
const files = new Map([
  ['/',['index.html','text/html']],
  ['/style.css',['style.css','text/css']],
  ['/app.mjs',['app.mjs','text/javascript']],
  ['/chain.mjs',['chain.mjs','text/javascript']],
  ['/ethers.js',['ethers.js','text/javascript']]
]);

async function forward(response,url,options) {
  const upstream = await fetch(url,{...options,signal:AbortSignal.timeout(8000)});
  const body = await upstream.text();
  response.writeHead(upstream.status,{'Content-Type':'application/json'});
  response.end(body);
}

function fail(response,status,message) {
  response.writeHead(status,{'Content-Type':'application/json'});
  response.end(JSON.stringify({error:{message}}));
}

export async function handleRequest(request,response) {
  response.setHeader('X-Content-Type-Options','nosniff');
  response.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self' https://api.montramarkets.xyz https://api.dexscreener.com https://api.ascendlaunch.xyz https://indexer.ascendlaunch.xyz; frame-ancestors 'self'; base-uri 'none'");
  try {
    response.setHeader('Cache-Control','no-store');
    const url = new URL(request.url,'http://localhost');
    const path = url.pathname;
    if (request.method === 'GET' && path === '/healthz') {
      response.writeHead(200,{'Content-Type':'application/json'}).end('{"ok":true}');
      return;
    }
    if (needsPassword) return fail(response,503,'Set DESK_PASSWORD to at least 12 characters.');
    if (auth) {
      const supplied = Buffer.from(request.headers.authorization ?? '');
      if (supplied.length !== auth.length || !timingSafeEqual(auth,supplied)) {
        response.setHeader('WWW-Authenticate','Basic realm="Elysium Desk"');
        fail(response,401,'Sign in to the Trade Desk.');
        return;
      }
    }
    if (path === '/activity' && request.method === 'GET') {
      const rows = sql ? await sql`SELECT tx_hash,label FROM trade_activity ORDER BY submitted_at DESC LIMIT 30` : [];
      response.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify(rows));
      return;
    }
    if (path === '/activity' && request.method === 'POST') {
      if (!request.headers['content-type']?.startsWith('application/json')) return fail(response,415,'Expected JSON.');
      if (!sql) { response.writeHead(204).end(); return; }
      let body = '';
      for await (const chunk of request) {
        body += chunk;
        if (body.length > 2000) return fail(response,413,'Request too large.');
      }
      let entry;
      try { entry = JSON.parse(body); } catch { return fail(response,400,'Invalid JSON.'); }
      if (!/^0x[0-9a-f]{64}$/i.test(entry?.hash) || typeof entry.label !== 'string' || !entry.label || entry.label.length > 120) {
        return fail(response,400,'Invalid activity entry.');
      }
      await sql`INSERT INTO trade_activity (tx_hash,label) VALUES (${entry.hash.toLowerCase()},${entry.label}) ON CONFLICT DO NOTHING`;
      response.writeHead(204).end();
      return;
    }
    if (request.method === 'GET' && files.has(path)) {
      const [file,type] = files.get(path);
      response.writeHead(200,{'Content-Type':type+'; charset=utf-8'});
      response.end(await readFile(new URL(file,import.meta.url)));
      return;
    }
    if (request.method === 'GET' && path === '/montra/api/tokens') {
      const search = url.searchParams.get('search')?.trim().slice(0,80);
      const query = search ? '?search='+encodeURIComponent(search)+'&limit=12' : '?sort=volume&limit=30';
      return await forward(response,montra+'/api/tokens'+query);
    }
    if (request.method === 'GET' && /^\/montra\/api\/tokens\/0x[0-9a-f]{40}\/(trades|holders|candles|liquidity)$/.test(path)) {
      const endpoint = path.split('/').at(-1);
      const query = endpoint === 'candles' ? '?interval=1h&limit=24' : endpoint === 'liquidity' ? '' : '?limit=5';
      return await forward(response,montra+path.slice('/montra'.length)+query);
    }
    if (request.method === 'GET' && /^\/montra\/api\/tokens\/0x[0-9a-f]{40}$/.test(path)) {
      return await forward(response,montra+path.slice('/montra'.length));
    }
    if (request.method === 'POST' && path === '/rpc') {
      let body = '';
      for await (const chunk of request) {
        body += chunk;
        if (body.length > 16000) return fail(response,413,'Request too large.');
      }
      let payload;
      try { payload = JSON.parse(body); }
      catch { return fail(response,400,'Invalid JSON.'); }
      if (Array.isArray(payload)) {
        if (!payload.length || payload.length > 6 || !payload.every(entry =>
          entry?.method === 'eth_call' && Number.isInteger(entry.id) && Array.isArray(entry.params))) {
          return fail(response,400,'Unsupported RPC batch.');
        }
        const batch = payload.map(({id,method,params}) => ({jsonrpc:'2.0',id,method,params}));
        const upstream = await fetchRpc(rpc,batch);
        response.writeHead(upstream.status,{'Content-Type':'application/json'}).end(upstream.body);
        return;
      }
      const { method, params } = payload ?? {};
      if (!methods.has(method) || !Array.isArray(params) ||
          (method === 'eth_sendRawTransaction' && (params.length !== 1 || !/^0x[0-9a-f]{2,4096}$/i.test(params[0])))) return fail(response,400,'Unsupported RPC request.');
      const upstream = await fetchRpc(rpc,{jsonrpc:'2.0',id:1,method,params});
      response.writeHead(upstream.status,{'Content-Type':'application/json'}).end(upstream.body);
      return;
    }
    if (path === '/favicon.ico') { response.writeHead(204).end(); return; }
    fail(response,404,'Page not found.');
  } catch {
    if (!response.headersSent) fail(response,502,'Upstream service unavailable.');
    else response.end();
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  createServer(handleRequest).listen(Number(process.env.PORT || 3000),'0.0.0.0');
}
