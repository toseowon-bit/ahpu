import http from 'node:http';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {createCatalogFromEnv} from './providers/index.js';
import {productSafety} from './matching.js';
import {createLookupProviders} from './providers/lookup.js';
import {createRateLimiter, clientKey} from './rate-limit.js';
import {PARTNERS_DISCLOSURE} from './providers/coupang-partners.js';
import {productSearchTerm} from '../public/allergen-keywords.js';
export const assets = {
 '/':['index.html','text/html; charset=utf-8'],
 '/app.js':['app.js','text/javascript; charset=utf-8'],
 '/tokens.css':['tokens.css','text/css; charset=utf-8'],
 '/styles.css':['styles.css','text/css; charset=utf-8'],
 '/landing':['landing.html','text/html; charset=utf-8'],
 '/landing.html':['landing.html','text/html; charset=utf-8'],
 '/landing.js':['landing.js','text/javascript; charset=utf-8'],
 '/landing.css':['landing.css','text/css; charset=utf-8'],
 '/favicon.svg':['favicon.svg','image/svg+xml'],
 '/ahpu-mark.svg':['ahpu-mark.svg','image/svg+xml'],
 '/demo':['demo.html','text/html; charset=utf-8'],
 '/demo.html':['demo.html','text/html; charset=utf-8'],
 '/demo.js':['demo.js','text/javascript; charset=utf-8'],
 '/demo.css':['demo.css','text/css; charset=utf-8'],
 '/allergen-keywords.js':['allergen-keywords.js','text/javascript; charset=utf-8'],
 '/route.js':['route.js','text/javascript; charset=utf-8'],
 '/catalog.js':['catalog.js','text/javascript; charset=utf-8'],
 '/fonts/outfit-400.woff2':['fonts/outfit-400.woff2','font/woff2'],
 '/fonts/outfit-700.woff2':['fonts/outfit-700.woff2','font/woff2'],
 '/fonts/outfit-800.woff2':['fonts/outfit-800.woff2','font/woff2'],
 '/fonts/noto-sans-kr-400.woff2':['fonts/noto-sans-kr-400.woff2','font/woff2'],
 '/fonts/noto-sans-kr-900.woff2':['fonts/noto-sans-kr-900.woff2','font/woff2']
};
export function createHandler({provider = createCatalogFromEnv(), lookup = createLookupProviders(), limiter = createRateLimiter(), catalogLimiter = createRateLimiter({perClient: 60, total: 600})} = {}) {
 return async (req,res)=> {
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('Referrer-Policy','no-referrer');
  res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self'; font-src 'self'; connect-src 'self'; img-src 'self' data: https://*.coupangcdn.com; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
  const json = (code,data) => {res.writeHead(code,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});res.end(JSON.stringify(data));};
  try {
   if (req.method !== 'GET') return json(405,{error:'GET 요청만 지원합니다.'});
   const url = new URL(req.url,'http://localhost');
   const meta = {provider:provider.kind,liveVerified:false,snapshotAt:null};
   const real = provider.kind !== 'demo';
   if (url.pathname === '/api/status') {
    const recalls=real && provider.recallStatus ? await provider.recallStatus().catch(()=>({connected:false,lastSyncedAt:null})) : null;
    return json(200,{...meta,notifications:'not-implemented',...(recalls?{recalls}:{}),message: real
    ? `제품은 식품안전나라 공개 자료를 정리한 실제 데이터(영유아·어린이 제품)입니다. 알레르기 표시는 검증하지 않았고 ${recalls?.connected ? '회수·판매중지는 식품안전나라 공고를 주기적으로 받아 옵니다' : '회수 정보는 아직 연결하지 않았습니다'}. 포장지를 직접 확인하세요.`
    : '가상 제품 및 가상 회수 사례입니다. 실제 식품 구매·섭취 판단에 사용할 수 없습니다.'});
   }
   // 실제 DB를 읽는 제품 API는 남용을 막기 위해 요청 수를 제한한다(가상 카탈로그는 제한하지 않음).
   if (real && (url.pathname.startsWith('/api/products') || url.pathname === '/api/recalls')) {
    const r=catalogLimiter(clientKey(req));
    if (!r.ok) {res.setHeader('Retry-After',String(r.retryAfter));return json(429,{error:`요청이 많아요. ${r.retryAfter}초 뒤에 다시 시도해 주세요.`});}
   }
   if (url.pathname === '/api/products' && url.searchParams.has('ids')) {
    // 관심 제품·최근 확인 목록: 쉼표로 구분한 제품 id(최대 50개)를 한 번에 조회한다.
    const ids=(url.searchParams.get('ids')||'').split(',').map(s=>s.trim()).filter(Boolean);
    if (!ids.length || ids.length>50 || ids.some(id=>id.length>64)) return json(400,{error:'제품 id는 1~50개까지 보낼 수 있어요.'});
    if (!provider.getMany) return json(200,{meta,items:[]});
    return json(200,{meta,items:await provider.getMany(ids)});
   }
   if (url.pathname === '/api/products') {
    const q=url.searchParams.get('q')||'',manufacturer=url.searchParams.get('manufacturer')||'';
    if (q.length>100 || manufacturer.length>100) return json(400,{error:'검색어는 100자 이하로 입력해 주세요.'});
    return json(200,{meta,items:await provider.search({q,manufacturer})});
   }
   if (url.pathname === '/api/lookup/status') return json(200,{coupang:lookup.coupang.kind,materials:lookup.materials.kind,validated:false,disclosure:PARTNERS_DISCLOSURE});
   if (url.pathname === '/api/coupang/search' || url.pathname === '/api/materials/search') {
    const r=limiter(clientKey(req));
    if (!r.ok) {res.setHeader('Retry-After',String(r.retryAfter));return json(429,{error:`요청이 많아요. ${r.retryAfter}초 뒤에 다시 시도해 주세요.`});}
   }
   if (url.pathname === '/api/coupang/search') {
    const q=(url.searchParams.get('q')||'').trim();
    if (!q || q.length>50) return json(400,{error:'검색어는 1~50자로 입력해 주세요.'});
    try {return json(200,{meta:{source:lookup.coupang.kind,validated:false,disclosure:PARTNERS_DISCLOSURE},items:await lookup.coupang.search(q,10)});}
    catch (e) {return json(502,{error:e.message});}
   }
   if (url.pathname === '/api/materials/search') {
    const q=(url.searchParams.get('q')||'').trim();
    if (!q || q.length>200) return json(400,{error:'제품명은 1~200자로 입력해 주세요.'});
    const term=productSearchTerm(q);
    if (!term) return json(422,{error:'상품명에서 검색어를 만들지 못해 식품안전나라를 조회하지 않았어요. 포장지의 원재료명과 알레르기 표시를 직접 확인해 주세요.'});
    try {return json(200,{meta:{source:lookup.materials.kind,validated:false,searchTerm:term},items:await lookup.materials.searchByName(term,10)});}
    catch (e) {return json(502,{error:e.message});}
   }
   if (url.pathname === '/api/recalls') {
    if (!real) return json(200,{meta,items:await provider.listEvents()});
    const recalls=provider.recallStatus ? await provider.recallStatus() : {connected:false,lastSyncedAt:null};
    return json(200,{meta,recalls,coverage:recalls.connected?'mfds:I0490':'not-connected',items:recalls.connected?await provider.listEvents():[]});
   }
   if (url.pathname.startsWith('/api/products/')) {
    const id=decodeURIComponent(url.pathname.slice('/api/products/'.length));
    const product=await provider.getProduct(id);
    if (!product) return json(404,{error:'제품을 찾지 못했습니다.'});
    const safety=provider.safety ? await provider.safety(product) : productSafety(product,await provider.listEvents());
    return json(200,{meta,product,safety});
   }
   if (assets[url.pathname]) {
    const [file,type]=assets[url.pathname];
    const content=await readFile(new URL('../public/'+file,import.meta.url));
    res.writeHead(200,{'Content-Type':type});return res.end(content);
   }
   return json(404,{error:'경로를 찾지 못했습니다.'});
  } catch (e) {
   // 원인은 서버 로그에만 남긴다(Supabase 오류 메시지는 키를 가린 상태). 사용자에게는 일반 문구만 보낸다.
   if (provider.kind !== 'demo') console.error('[ahpu] catalog error:', e?.message);
   return json(500,{error:'정보를 불러오지 못했습니다. 다시 시도해 주세요.'});
  }
 };
}
export function createApp(options) {
 return http.createServer(createHandler(options));
}
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
 const server=createApp();
 const port=Number(process.env.PORT || 3000),host=process.env.HOST || '127.0.0.1';
 server.listen(port,host,()=>console.log(`어푸 MVP: http://${host}:${server.address().port} (제품 데이터: ${process.env.SUPABASE_PUBLISHABLE_KEY || process.env.SUPABASE_ANON_KEY ? 'Supabase' : '예시'})`));
}
