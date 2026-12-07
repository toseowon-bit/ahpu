// Supabase에 올린 정리된 영유아·어린이 제품(source='ahpu:subset')을 읽는 제품 카탈로그.
// 읽기 전용 publishable 키로 서버에서만 호출한다(브라우저는 같은 출처 /api만 부른다).
// 원칙: 알레르기 표시는 원문만 보여 주고 검증하지 않았다고 표시한다. 정보 없음/‘없음’ 원문을 무함유로 바꾸지 않는다.
import {SUBSET_SOURCE} from '../db/product-subset.js';

export const SEARCH_LIMIT = 30;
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

export function createSupabaseCatalog({rest, now = () => Date.now()}) {
 let categoryCache = null;
 async function categoryNames() {
  if (categoryCache && now() - categoryCache.at < 60 * 60 * 1000) return categoryCache.map;
  const rows = await rest.select('product_categories', {select: 'id,name', order: 'id.asc', limit: 100});
  categoryCache = {at: now(), map: new Map(rows.map(r => [r.id, r.name]))};
  return categoryCache.map;
 }
 const sourceFilter = ['source', 'eq', SUBSET_SOURCE];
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
  // 회수·판매중지(I0490)는 아직 실제 데이터와 연결하지 않았다. 빈 목록을 '회수 없음'으로 보이지 않게 상태를 따로 알린다.
  async listEvents() { return []; },
  async safety() {
   return {status: 'not-connected', events: [], candidates: [],
    coverage: '회수·판매중지 정보는 아직 실제 데이터와 연결하지 않았어요. 식품안전나라에서 직접 확인해 주세요.'};
  }
 };
}
