// LEVEL AI Gateway — Node.js 20+, development starter.
// Keep OPENAI_API_KEY on the server. Do not put it in the browser or commit .env.
const http = require('node:http');
const crypto = require('node:crypto');

const PORT = Number(process.env.PORT || 8787);
const OPENAI_API_KEY = process.env.OPENAI_API_KEY;
const LEVEL_ACCESS_TOKEN = process.env.LEVEL_ACCESS_TOKEN;
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS || '').split(',').map(x => x.trim()).filter(Boolean);
const MODEL = process.env.OPENAI_MODEL || 'gpt-4o-mini';
const WINDOW_MS = 60_000, MAX_REQUESTS = 30, MAX_BODY = 1_000_000;
const buckets = new Map();

function send(res, status, body, extra = {}) {
  res.writeHead(status, { 'Content-Type':'application/json; charset=utf-8', 'Cache-Control':'no-store', ...extra });
  res.end(JSON.stringify(body));
}
function allowedOrigin(origin) {
  if (!origin) return true; // native/local clients; protect with token in personal deployments
  return ALLOWED_ORIGINS.includes(origin);
}
function rateLimit(key) {
  const now=Date.now(), old=buckets.get(key);
  if (!old || now-old.start>WINDOW_MS) { buckets.set(key,{start:now,count:1}); return true; }
  old.count++; return old.count<=MAX_REQUESTS;
}
function safeEqual(a,b) {
  const aa=Buffer.from(String(a||'')), bb=Buffer.from(String(b||''));
  return aa.length===bb.length && crypto.timingSafeEqual(aa,bb);
}
const server=http.createServer(async (req,res)=>{
  const origin=req.headers.origin || '';
  if (!allowedOrigin(origin)) return send(res,403,{error:{message:'Origin is not allowed.'}});
  if (origin) res.setHeader('Access-Control-Allow-Origin',origin);
  res.setHeader('Vary','Origin');
  res.setHeader('Access-Control-Allow-Headers','Content-Type, X-Level-Token');
  res.setHeader('Access-Control-Allow-Methods','POST, GET, OPTIONS');
  if(req.method==='OPTIONS'){res.writeHead(204);return res.end();}
  if(req.method==='GET' && req.url==='/health') return send(res,200,{ok:true,service:'LEVEL AI Gateway'});
  if(req.method!=='POST' || req.url!=='/api/ai') return send(res,404,{error:{message:'Not found'}});
  if(LEVEL_ACCESS_TOKEN && !safeEqual(req.headers['x-level-token'],LEVEL_ACCESS_TOKEN)) return send(res,401,{error:{message:'Unauthorized'}});
  const ip=(req.headers['x-forwarded-for']||req.socket.remoteAddress||'unknown').toString().split(',')[0].trim();
  if(!rateLimit(ip)) return send(res,429,{error:{message:'Rate limit exceeded. Try again shortly.'}});
  if(!OPENAI_API_KEY) return send(res,503,{error:{message:'OPENAI_API_KEY is not configured on the server.'}});
  let raw='';
  try {
    for await (const chunk of req) { raw+=chunk; if(raw.length>MAX_BODY) return send(res,413,{error:{message:'Request too large'}}); }
    const body=JSON.parse(raw||'{}');
    if(!Array.isArray(body.messages) || body.messages.length>40) return send(res,400,{error:{message:'Invalid messages'}});
    const opts=body.options && typeof body.options==='object' ? body.options : {};
    const payload={...opts,model:MODEL,messages:body.messages};
    // Only allow known Chat Completions fields from the client.
    for(const key of Object.keys(payload)) if(!['model','messages','max_tokens','temperature','tools','tool_choice','parallel_tool_calls','response_format'].includes(key)) delete payload[key];
    const upstream=await fetch('https://api.openai.com/v1/chat/completions',{
      method:'POST',headers:{'Content-Type':'application/json','Authorization':`Bearer ${OPENAI_API_KEY}`},body:JSON.stringify(payload),signal:AbortSignal.timeout(60_000)
    });
    const data=await upstream.json().catch(()=>({error:{message:'Invalid upstream response'}}));
    return send(res,upstream.status,data);
  } catch(error) {
    console.error('LEVEL AI Gateway:',error.message);
    return send(res,500,{error:{message:'AI gateway request failed.'}});
  }
});
server.listen(PORT,()=>console.log(`LEVEL AI Gateway listening on :${PORT}`));
