const fallback = 'https://rpc.elysium.kinetiq.xyz';

export async function fetchRpc(primary, payload) {
  const options = {
    method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify(payload),redirect:'error'
  };
  const write = !Array.isArray(payload) && payload.method === 'eth_sendRawTransaction';
  const read = async (url,timeout) => {
    const response = await fetch(url,{...options,signal:AbortSignal.timeout(timeout)});
    const body = await response.text();
    let data;
    try { data = JSON.parse(body); } catch { throw Error('Non-JSON response from RPC.'); }
    return {status:response.status,body,data};
  };
  if (write || !primary || primary === fallback) return read(primary || fallback,8000);
  try {
    const result = await read(primary,3200);
    const code = result.data?.error?.code;
    if (result.status < 400 && ![429,-32005,-32601].includes(code)) return result;
  } catch { /* Retry only read-only RPC calls. */ }
  return read(fallback,6000);
}
