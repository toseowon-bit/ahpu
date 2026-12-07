// Supabase에 올린 정리된 영유아·어린이 제품(source='ahpu:subset')을 읽는 제품 카탈로그.
// 읽기 전용 publishable 키로 서버에서만 호출한다(브라우저는 같은 출처 /api만 부른다).
// 원칙: 알레르기 표시는 원문만 보여 주고 검증하지 않았다고 표시한다. 정보 없음/‘없음’ 원문을 무함유로 바꾸지 않는다.
import {SUBSET_SOURCE} from '../db/product-subset.js';

export const SEARCH_LIMIT = 30;
export const RECALL_LIMIT = 50;
export const RECALL_SOURCE = 'mfds:I0490';
const EVENT_COLUMNS = 'id,event_type,name,manufacturer,report_number,barcode,reason,grade,product_type,product_code_name,expiry_text,manufactured_text,action,package_unit,phone,published_at_text,source_record_id,fetched_at';
export const IDS_LIMIT = 50; // 관심 제품·최근 확인 목록을 한 번에 불러올 때 최대 개수
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LIST_COLUMNS = 'id,name,manufacturer,food_type,capacity,report_number,origin_source,official_category_ids,keyword_category_ids,haccp_linked,allergy_kind';
const DETAIL_COLUMNS = LIST_COLUMNS + ',license_number,barcodes,raw_materials,reported_on,changed_on,label_text,nutrient,seller,dataset_version,fetched_at,source_url';

/** 검색어를 PostgREST 논리식에 안전하게 넣을 수 있는 단어로 나눈다(글자·숫자·하이픈만, 최대 5개). */
export function searchTokens(q = '') {
 return String(q).normalize('NFKC').split(/\s+/u)
  .map(t => t.replace(/[^\p{L}\p{N}-]/gu, ''))
  .filter(Boolean).slice(0, 5);
}

/** 단어마다 제품명 또는 업체명에 들어 있어야 한다. 예: '우리 쌀' → 두 단어 모두 포함. */
export function searchLogic(q, manufacturer = '') {
 const parts = searchTokens(q).map(t => `or(name.ilike.*${t}*,manufacturer.ilike.*${t}*)`);
 for (const t of searchTokens(manufacturer)) parts.push(`manufacturer.ilike.*${t}*`);
 return parts.length ? `(${parts.join(',')})` : '';
}

const https = u => typeof u === 'string' && /^https:\/\//i.test(u) ? u : null;

export function toApiProduct(row, categoryNames = new Map(), {detail = false} = {}) {
 const ids = [...new Set([...(row.official_category_ids || []), ...(row.keyword_category_ids || [])])];
 const base = {
  id: row.id,
  name: row.name,
  manufacturer: row.manufacturer ?? null,
  foodType: row.food_type ?? null,
  capacity: row.capacity ?? null,
  reportNumber: row.report_number ?? null,
  originSource: row.origin_source ?? null,
  categories: ids.map(id => categoryNames.get(id)).filter(Boolean),
  haccpLinked: row.haccp_linked === true
 };
 if (!detail) return base;
 return {
  ...base,
  licenseNumber: row.license_number ?? null,
  barcodes: Array.isArray(row.barcodes) ? row.barcodes : [],
  rawMaterials: row.raw_materials ?? null,
  reportedOn: row.reported_on ?? null,
  changedOn: row.changed_on ?? null,
  nutrient: row.nutrient ?? null,
  seller: row.seller ?? null,
  // HACCP 알레르기 표시 원문. 어푸가 파싱·검증하지 않았다(verified:false). text가 없으면 '정보 없음'이지 무함유가 아니다.
  allergyLabel: {text: row.label_text ?? null, kind: row.allergy_kind ?? null, verified: false},
  provenance: {kind: SUBSET_SOURCE, datasetVersion: row.dataset_version ?? null, fetchedAt: row.fetched_at ?? null, sourceUrl: https(row.source_url)}
 };
}

/** safety_events 행 → 앱 API 모양. 원문 표기(날짜·기한)를 해석하지 않고 그대로 넘긴다. */
export function toApiEvent(row, products = []) {
 return {
  id: row.id,
  type: row.event_type ?? 'unspecified',
  name: row.name,
  manufacturer: row.manufacturer ?? null,
  reportNumber: row.report_number ?? null,
  barcode: row.barcode ?? null,
  reason: row.reason ?? null,
  grade: row.grade ?? null,
  productType: row.product_type ?? null,
  productCodeName: row.product_code_name ?? null,
  expiry: row.expiry_text ?? null,
  manufactured: row.manufactured_text ?? null,
  action: row.action ?? null,
  packageUnit: row.package_unit ?? null,
  phone: row.phone ?? null,
  publishedAt: row.published_at_text ?? null,
  products,
  provenance: {kind: RECALL_SOURCE, sourceRecordId: row.source_record_id ?? null, fetchedAt: row.fetched_at ?? null}
 };
}

export function createSupabaseCatalog({rest, now = () => Date.now()}) {
 let categoryCache = null;
 let recallCache = null;
 // 회수 정보가 적재되었는지(가장 최근 수집 시각). 10분 동안 재사용한다.
 async function recallStatus() {
  if (recallCache && now() - recallCache.at < 10 * 60 * 1000) return recallCache.value;
  const row = await rest.selectOne('safety_events', {select: 'fetched_at', filters: [eventFilter], order: 'fetched_at.desc.nullslast'});
  const value = {connected: Boolean(row), lastSyncedAt: row?.fetched_at ?? null};
  recallCache = {at: now(), value};
  return value;
 }
 async function categoryNames() {
  if (categoryCache && now() - categoryCache.at < 60 * 60 * 1000) return categoryCache.map;
  const rows = await rest.select('product_categories', {select: 'id,name', order: 'id.asc', limit: 100});
  categoryCache = {at: now(), map: new Map(rows.map(r => [r.id, r.name]))};
  return categoryCache.map;
 }
 const sourceFilter = ['source', 'eq', SUBSET_SOURCE];
 const eventFilter = ['source', 'eq', RECALL_SOURCE];
 return {
  kind: 'supabase',
  async search({q = '', manufacturer = ''} = {}) {
   const logic = searchLogic(q, manufacturer);
   if (!logic) return []; // 8,500개 전체 목록은 보내지 않는다. 검색어가 있어야 한다.
   const [rows, names] = await Promise.all([
    rest.select('products', {select: LIST_COLUMNS, filters: [sourceFilter], logic: [['and', logic]], order: 'name.asc', limit: SEARCH_LIMIT}),
    categoryNames()
   ]);
   return rows.map(r => toApiProduct(r, names));
  },
  async getProduct(id) {
   if (!UUID_RE.test(String(id))) return null;
   const [row, names] = await Promise.all([
    rest.selectOne('products', {select: DETAIL_COLUMNS, filters: [['id', 'eq', id], sourceFilter]}),
    categoryNames()
   ]);
   return row ? toApiProduct(row, names, {detail: true}) : null;
  },
  // 관심 제품·최근 확인 화면용: 브라우저에 저장된 제품 id 목록을 한 번에 불러온다. 원재료 원문까지 실어 아이 기준 대조를 브라우저에서 한다.
  // 형식이 맞지 않는 id는 버리고, 요청한 순서를 지킨다. DB에서 지워진 제품은 결과에서 빠진다.
  async getMany(ids = []) {
   const valid = [...new Set(ids.map(String).filter(id => UUID_RE.test(id)))].slice(0, IDS_LIMIT);
   if (!valid.length) return [];
   const [rows, names] = await Promise.all([
    rest.select('products', {select: DETAIL_COLUMNS, filters: [['id', 'in', `(${valid.join(',')})`], sourceFilter], limit: IDS_LIMIT}),
    categoryNames()
   ]);
   const byId = new Map(rows.map(r => [String(r.id).toLowerCase(), r]));
   return valid.map(id => byId.get(id.toLowerCase())).filter(Boolean).map(r => toApiProduct(r, names, {detail: true}));
  },
  async listEvents({limit = RECALL_LIMIT} = {}) {
   const events = await rest.select('safety_events', {select: EVENT_COLUMNS, filters: [eventFilter], order: 'published_at_text.desc.nullslast', limit});
   if (!events.length) return [];
   const links = await rest.select('product_event_links', {
    select: 'event_id,match_status,products(id,name,manufacturer)',
    filters: [['event_id', 'in', `(${events.map(e => e.id).join(',')})`]],
    limit: 500
   });
   const byEvent = new Map();
   for (const l of links) {
    if (!l.products) continue;
    const list = byEvent.get(l.event_id) || [];
    list.push({id: l.products.id, name: l.products.name, manufacturer: l.products.manufacturer ?? null, match: l.match_status});
    byEvent.set(l.event_id, list);
   }
   return events.map(e => toApiEvent(e, byEvent.get(e.id) || []));
  },
  recallStatus,
  async safety(product) {
   const status = await recallStatus();
   if (!status.connected) {
    return {status: 'not-connected', events: [], candidates: [], lastSyncedAt: null,
     coverage: '회수·판매중지 정보는 아직 실제 데이터와 연결하지 않았어요. 식품안전나라에서 직접 확인해 주세요.'};
   }
   const links = await rest.select('product_event_links', {
    select: `match_status,evidence,safety_events(${EVENT_COLUMNS})`,
    filters: [['product_id', 'eq', product.id]],
    limit: 50
   });
   const events = [], candidates = [];
   for (const l of links) {
    if (!l.safety_events) continue;
    const ev = {...toApiEvent(l.safety_events), match: l.match_status, matchedBy: Array.isArray(l.evidence?.matched) ? l.evidence.matched : []};
    (l.match_status === 'confirmed' ? events : candidates).push(ev);
   }
   const byDate = (a, b) => String(b.publishedAt || '').localeCompare(String(a.publishedAt || ''));
   events.sort(byDate);
   candidates.sort(byDate);
   return {status: events.length ? 'records-found' : 'not-found', events, candidates, lastSyncedAt: status.lastSyncedAt,
    coverage: '식품안전나라 회수·판매중지 공개 자료와 품목제조보고번호·바코드로 대조했어요. 제조일자·소비기한이 같은지는 포장지로 확인해야 하고, 목록에 없다고 안전하다는 뜻은 아니에요.'};
  }
 };
}
