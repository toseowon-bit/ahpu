import test from 'node:test';
import assert from 'node:assert/strict';
import {SupabaseRest, createSupabaseReadFromEnv} from '../src/db/supabase.js';
import {createSupabaseCatalog, searchTokens, searchLogic, toApiProduct} from '../src/providers/supabase-catalog.js';
import {createCatalogFromEnv} from '../src/providers/index.js';
import {createApp} from '../src/server.js';

const UUID = '3f0c3a52-8a1e-4b5e-9a0e-1c2d3e4f5a6b';
const PUB = 'sb_publishable_0123456789abcdefghij';
const ROW = {id: UUID, name: '우리쌀 아기 과자', manufacturer: '가나식품', food_type: '과자', capacity: '30g', report_number: '0012345',
 origin_source: 'HACCP', official_category_ids: [2], keyword_category_ids: [2, 5], haccp_linked: true, allergy_kind: '없음',
 license_number: '19990001', barcodes: ['8801234567890'], raw_materials: '쌀가루, 우유', reported_on: '20200101', changed_on: '20240101',
 label_text: '알레르기 유발물질 없음', nutrient: null, seller: null, dataset_version: 'v1', fetched_at: '2026-12-07T00:00:00Z', source_url: 'http://x'};

function fakeRest(rows = [ROW], {events = [], links = []} = {}) {
 const calls = [];
 const pick = table => table === 'product_categories' ? [{id: 2, name: '과자류'}, {id: 5, name: '영유아'}]
  : table === 'safety_events' ? events : table === 'product_event_links' ? links : rows;
 return {calls, select: async (table, opts) => { calls.push({table, opts}); return pick(table); },
  selectOne: async (table, opts) => { calls.push({table, opts}); return pick(table)[0] ?? null; }};
}

test('검색어는 글자·숫자·하이픈만 남겨 PostgREST 논리식을 깨지 못한다', () => {
 assert.deepEqual(searchTokens('  우리 쌀,과자) or(*  '), ['우리', '쌀과자', 'or']);
 assert.deepEqual(searchTokens('a b c d e f g'), ['a', 'b', 'c', 'd', 'e']);
 assert.equal(searchLogic('우리 쌀'), '(or(name.ilike.*우리*,manufacturer.ilike.*우리*),or(name.ilike.*쌀*,manufacturer.ilike.*쌀*))');
 assert.equal(searchLogic('', '가나'), '(manufacturer.ilike.*가나*)');
 assert.equal(searchLogic('***', ''), '');
});

test('Supabase 카탈로그 검색: 정리된 제품만, 최대 30개, 분류 이름 연결. 빈 검색어는 DB를 부르지 않는다', async () => {
 const rest = fakeRest();
 const cat = createSupabaseCatalog({rest});
 assert.deepEqual(await cat.search({q: '  '}), []);
 assert.equal(rest.calls.length, 0);
 const items = await cat.search({q: '쌀 과자'});
 const call = rest.calls.find(c => c.table === 'products');
 assert.deepEqual(call.opts.filters, [['source', 'eq', 'ahpu:subset']]);
 assert.equal(call.opts.limit, 30);
 assert.match(call.opts.logic[0][1], /^\(or\(name\.ilike\.\*쌀\*/);
 assert.deepEqual(items[0].categories, ['과자류', '영유아']);
 assert.equal(items[0].rawMaterials, undefined); // 목록에는 원재료 원문을 싣지 않는다
});

test('상세: 알레르기 표시는 검증 전 원문, ‘없음’을 무함유로 바꾸지 않고, 회수는 연결 전으로 알린다', async () => {
 const rest = fakeRest();
 const cat = createSupabaseCatalog({rest});
 assert.equal(await cat.getProduct('demo-001'), null);
 assert.equal(rest.calls.length, 0);
 const p = await cat.getProduct(UUID);
 assert.deepEqual(p.allergyLabel, {text: '알레르기 유발물질 없음', kind: '없음', verified: false});
 assert.equal(p.provenance.sourceUrl, null); // http 주소는 내보내지 않는다
 assert.equal(p.reportNumber, '0012345');
 const s = await cat.safety(p);
 assert.equal(s.status, 'not-connected');
 const bare = toApiProduct({id: UUID, name: 'x'}, new Map(), {detail: true});
 assert.deepEqual(bare.allergyLabel, {text: null, kind: null, verified: false});
});

test('읽기 클라이언트: publishable 키는 apikey 헤더로만, 논리식은 인코딩해서 보낸다', async () => {
 const seen = [];
 const rest = new SupabaseRest({url: 'https://abc.supabase.co', serviceRoleKey: PUB, fetchImpl: async (url, o) => { seen.push({url, o}); return {ok: true, status: 200, text: async () => '[]'}; }});
 await rest.select('products', {select: 'id,name', filters: [['source', 'eq', 'ahpu:subset']], logic: [['and', searchLogic('쌀')]], limit: 30});
 assert.equal(seen[0].o.headers.apikey, PUB);
 assert.equal(seen[0].o.headers.Authorization, undefined);
 const u = new URL(seen[0].url);
 assert.equal(u.searchParams.get('and'), '(or(name.ilike.*쌀*,manufacturer.ilike.*쌀*))');
 assert.equal(u.searchParams.get('source'), 'eq.ahpu:subset');
 await assert.rejects(rest.select('products', {logic: [['select', 'x']]}), /논리 조건/);
});

test('앱 서버에는 secret 키를 쓰지 않는다. 키가 없으면 가상 카탈로그, 설정이 틀리면 숨기지 않고 오류', async () => {
 assert.throws(() => createSupabaseReadFromEnv({SUPABASE_URL: 'https://a.supabase.co', SUPABASE_PUBLISHABLE_KEY: 'sb_secret_0123456789abcdefghij'}), /publishable/);
 assert.throws(() => createSupabaseReadFromEnv({SUPABASE_URL: 'https://a.supabase.co', SUPABASE_ANON_KEY: 'same-key-0123456789abcdef', SUPABASE_SERVICE_ROLE_KEY: 'same-key-0123456789abcdef'}), /publishable/);
 assert.equal(createCatalogFromEnv({}).kind, 'demo');
 assert.equal(createCatalogFromEnv({SUPABASE_URL: 'https://a.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'sb_secret_0123456789abcdefghij'}).kind, 'demo');
 assert.equal(createCatalogFromEnv({SUPABASE_URL: 'https://a.supabase.co', SUPABASE_PUBLISHABLE_KEY: PUB}).kind, 'supabase');
 const bad = createCatalogFromEnv({SUPABASE_PUBLISHABLE_KEY: PUB});
 assert.equal(bad.kind, 'misconfigured');
 await assert.rejects(bad.search({q: 'x'}));
});

test('API: 실제 카탈로그로 검색·상세·상태를 내보내고 오류 원인은 숨긴다', async () => {
 const provider = createSupabaseCatalog({rest: fakeRest()});
 const server = createApp({provider});
 await new Promise(r => server.listen(0, '127.0.0.1', r));
 const base = `http://127.0.0.1:${server.address().port}`;
 try {
  const st = await (await fetch(base + '/api/status')).json();
  assert.equal(st.provider, 'supabase');
  assert.match(st.message, /검증하지 않았고/);
  const list = await (await fetch(base + '/api/products?q=' + encodeURIComponent('쌀'))).json();
  assert.equal(list.meta.provider, 'supabase');
  assert.equal(list.items[0].id, UUID);
  const detail = await (await fetch(base + '/api/products/' + UUID)).json();
  assert.equal(detail.safety.status, 'not-connected');
  assert.equal((await fetch(base + '/api/products/demo-001')).status, 404);
  const rec = await (await fetch(base + '/api/recalls')).json();
  assert.equal(rec.coverage, 'not-connected');
 } finally { await new Promise(r => server.close(r)); }
 const failing = createApp({provider: {kind: 'supabase', search: async () => { throw new Error('permission denied sb_publishable_xx'); }}});
 await new Promise(r => failing.listen(0, '127.0.0.1', r));
 const origError = console.error; console.error = () => {};
 try {
  const r = await fetch(`http://127.0.0.1:${failing.address().port}/api/products?q=a`);
  assert.equal(r.status, 500);
  assert.doesNotMatch(await r.text(), /sb_publishable|permission/);
 } finally { console.error = origError; await new Promise(r => failing.close(r)); }
});

test('실제 제품 API는 클라이언트별 요청 수를 제한한다', async () => {
 const server = createApp({provider: createSupabaseCatalog({rest: fakeRest()}), catalogLimiter: (() => { let n = 0; return () => (++n > 2 ? {ok: false, retryAfter: 5} : {ok: true}); })()});
 await new Promise(r => server.listen(0, '127.0.0.1', r));
 const base = `http://127.0.0.1:${server.address().port}`;
 try {
  for (let i = 0; i < 2; i++) assert.equal((await fetch(base + '/api/products?q=a')).status, 200);
  const r = await fetch(base + '/api/products?q=a');
  assert.equal(r.status, 429);
  assert.equal(r.headers.get('retry-after'), '5');
 } finally { await new Promise(r => server.close(r)); }
});

const EVENT_UUID = '9a0e1c2d-3e4f-4a6b-8f0c-3a528a1e4b5e';
const EVENT = {id: EVENT_UUID, event_type: 'unspecified', name: '우리쌀 아기과자', manufacturer: '가나식품(주)', report_number: '0012345', barcode: null,
 reason: '세균수 기준 초과', grade: '2등급', product_type: '가공식품', product_code_name: '과자', expiry_text: '2027.01.01', manufactured_text: '2026.06.01',
 action: '회수', package_unit: '30g', phone: null, published_at_text: '2026-11-20 10:00:00', source_record_id: '3000000001', fetched_at: '2026-12-07T01:00:00Z'};

test('회수 연결: 적재된 회수 정보가 있으면 확정 연결은 events, 이름만 같은 후보는 candidates로 나눈다', async () => {
 const links = [
  {match_status: 'confirmed', evidence: {matched: ['report_number']}, safety_events: EVENT},
  {match_status: 'candidate', evidence: {matched: ['name', 'manufacturer']}, safety_events: {...EVENT, id: 'x', published_at_text: '2025-01-01 00:00:00'}}
 ];
 const rest = fakeRest([ROW], {events: [EVENT], links});
 const cat = createSupabaseCatalog({rest});
 const s = await cat.safety({id: UUID});
 assert.equal(s.status, 'records-found');
 assert.equal(s.events.length, 1);
 assert.equal(s.events[0].reason, '세균수 기준 초과');
 assert.deepEqual(s.events[0].matchedBy, ['report_number']);
 assert.equal(s.candidates.length, 1);
 assert.equal(s.lastSyncedAt, '2026-12-07T01:00:00Z');
 const call = rest.calls.find(c => c.table === 'product_event_links');
 assert.deepEqual(call.opts.filters, [['product_id', 'eq', UUID]]);
 const onlyCandidate = await createSupabaseCatalog({rest: fakeRest([ROW], {events: [EVENT], links: [links[1]]})}).safety({id: UUID});
 assert.equal(onlyCandidate.status, 'not-found'); // 후보만 있으면 '회수 정보 있음'으로 단정하지 않는다
});

test('회수 목록 API: 최신순 원문과 연결된 어푸 제품을 함께 내보낸다', async () => {
 const rest = fakeRest([ROW], {events: [EVENT], links: [{event_id: EVENT_UUID, match_status: 'confirmed', products: {id: UUID, name: '우리쌀 아기 과자', manufacturer: '가나식품'}}]});
 const server = createApp({provider: createSupabaseCatalog({rest})});
 await new Promise(r => server.listen(0, '127.0.0.1', r));
 const base = `http://127.0.0.1:${server.address().port}`;
 try {
  const rec = await (await fetch(base + '/api/recalls')).json();
  assert.equal(rec.coverage, 'mfds:I0490');
  assert.equal(rec.recalls.connected, true);
  assert.equal(rec.items[0].name, '우리쌀 아기과자');
  assert.deepEqual(rec.items[0].products, [{id: UUID, name: '우리쌀 아기 과자', manufacturer: '가나식품', match: 'confirmed'}]);
  const evCall = rest.calls.find(c => c.table === 'safety_events' && c.opts.limit === 50);
  assert.deepEqual(evCall.opts.filters, [['source', 'eq', 'mfds:I0490']]);
  const st = await (await fetch(base + '/api/status')).json();
  assert.match(st.message, /주기적으로/);
 } finally { await new Promise(r => server.close(r)); }
});

test('관심·최근 목록: id 여러 개를 한 번에, 형식이 틀린 id는 버리고 요청 순서대로 돌려준다', async () => {
 const UUID2 = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
 const rest = fakeRest([ROW, {...ROW, id: UUID2, name: '두 번째'}]);
 const cat = createSupabaseCatalog({rest});
 assert.deepEqual(await cat.getMany(['p01', 'x)or(1']), []);
 assert.equal(rest.calls.length, 0);
 const items = await cat.getMany([UUID2, 'p01', UUID, UUID2]);
 const call = rest.calls.find(c => c.table === 'products');
 assert.deepEqual(call.opts.filters, [['id', 'in', `(${UUID2},${UUID})`], ['source', 'eq', 'ahpu:subset']]);
 assert.deepEqual(items.map(p => p.id), [UUID2, UUID]);
 assert.equal(items[1].rawMaterials, '쌀가루, 우유'); // 브라우저에서 아이 기준 대조를 하려면 원재료 원문이 필요하다
});

test('API: /api/products?ids= 는 1~50개만 받는다', async () => {
 const server = createApp({provider: createSupabaseCatalog({rest: fakeRest()})});
 await new Promise(r => server.listen(0, '127.0.0.1', r));
 const base = `http://127.0.0.1:${server.address().port}`;
 try {
  const ok = await (await fetch(base + '/api/products?ids=' + UUID)).json();
  assert.equal(ok.items[0].id, UUID);
  assert.equal((await fetch(base + '/api/products?ids=')).status, 400);
  assert.equal((await fetch(base + '/api/products?ids=' + Array(51).fill(UUID).join(','))).status, 400);
 } finally { await new Promise(r => server.close(r)); }
});
