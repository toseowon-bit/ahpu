// 로컬에서 만든 영유아·어린이 제품 CSV(product.csv, product_category.csv)를 Supabase products로 옮긴다.
// 원본 식약처 데이터는 로컬에만 두고, 정리된 결과만 올린다.
// 같은 dedupe_key는 upsert로 갱신되어 products.id(uuid)가 유지된다(관심 제품 연결이 끊기지 않음).
// 이번 회차 CSV에 없는 이전 행은 마지막에 지운다.
import {parseCsvObjects} from './csv.js';

export const SUBSET_SOURCE = 'ahpu:subset';
export const SUBSET_DATASET_ID = 'product_subset';

export const PRODUCT_COLUMNS = [
 'dedupe_key', 'source', 'report_no', 'license_no', 'company_name', 'product_name', 'food_type',
 'permit_date', 'change_date', 'ingredients', 'basis', 'official_categories', 'keyword_categories',
 'mvp_basic', 'haccp_linked', 'haccp_match', 'haccp_report_no', 'allergy', 'allergy_kind', 'barcode',
 'barcode_valid', 'barcode_checksum', 'nutrient', 'capacity', 'image_url', 'seller'
];
export const CATEGORY_COLUMNS = ['dedupe_key', 'category_id', 'category_name', 'via'];

const DEDUPE_KEY_RE = /^[0-9a-f]{40}$/;
const ORIGINS = new Set(['C002', 'C006', 'HACCP']);

const text = value => {
 const v = String(value ?? '').trim();
 return v === '' ? null : v;
};
const flag = value => String(value ?? '').trim() === '1';

// product_category.csv → dedupe_key별 {official:[id], keyword:[id]}, 그리고 분류 이름표
export function indexCategories(rows) {
 const byKey = new Map();
 const names = new Map();
 for (const [i, row] of rows.entries()) {
  const id = Number(row.category_id);
  if (!Number.isInteger(id) || id < 1 || id > 32767) throw new Error(`product_category ${i + 2}번째 줄 category_id가 올바르지 않습니다: ${row.category_id}`);
  if (row.via !== 'official' && row.via !== 'keyword') throw new Error(`product_category ${i + 2}번째 줄 via는 official 또는 keyword여야 합니다: ${row.via}`);
  const name = String(row.category_name ?? '').trim();
  if (names.has(id) && names.get(id) !== name) throw new Error(`category_id ${id}의 이름이 일정하지 않습니다(${names.get(id)} / ${name}).`);
  names.set(id, name);
  const slot = byKey.get(row.dedupe_key) ?? {official: [], keyword: []};
  if (!slot[row.via].includes(id)) slot[row.via].push(id);
  byKey.set(row.dedupe_key, slot);
 }
 for (const slot of byKey.values()) { slot.official.sort((a, b) => a - b); slot.keyword.sort((a, b) => a - b); }
 const categories = [...names].sort((a, b) => a[0] - b[0]).map(([id, name]) => ({id, name}));
 return {byKey, categories};
}

export function toSubsetProductRow(row, {categories, version, loadedAt}) {
 const barcodes = String(row.barcode ?? '').split(',').map(s => s.trim()).filter(Boolean);
 const allergyKind = text(row.allergy_kind);
 return {
  source: SUBSET_SOURCE,
  source_record_id: row.dedupe_key,
  origin_source: row.source,
  name: String(row.product_name ?? '').trim(),
  manufacturer: text(row.company_name),
  category: null,
  food_type: text(row.food_type),
  report_number: text(row.report_no),
  license_number: text(row.license_no),
  food_qr: null,
  barcode: barcodes[0] ?? null,
  barcodes,
  barcode_checksum: flag(row.barcode_checksum),
  raw_materials: text(row.ingredients),
  raw_material_order: null,
  reported_on: text(row.permit_date),
  changed_on: text(row.change_date),
  export_product: null,
  // HACCP 알레르기 표시는 원문만 보관한다. 파싱·검증 전까지 'unknown'을 유지해 무함유로 오해하지 않게 한다.
  label_status: 'unknown',
  label_text: text(row.allergy),
  allergy_kind: allergyKind === '있음' || allergyKind === '없음' ? allergyKind : null,
  basis: text(row.basis),
  official_category_ids: categories?.official ?? [],
  keyword_category_ids: categories?.keyword ?? [],
  mvp_basic: flag(row.mvp_basic),
  haccp_linked: flag(row.haccp_linked),
  haccp_match: text(row.haccp_match),
  haccp_report_no: text(row.haccp_report_no),
  nutrient: text(row.nutrient),
  capacity: text(row.capacity),
  // HACCP 이미지 주소는 현재 모두 http://다. 원문 그대로 두고, 화면에 쓸지는 앱에서 정한다(CSP는 https만 허용).
  image_url: text(row.image_url),
  seller: text(row.seller),
  dataset_version: version,
  source_url: null,
  fetched_at: loadedAt,
  updated_at: loadedAt
 };
}

// 두 CSV 본문을 읽어 적재할 행을 만든다. 하나라도 이상하면 DB에 쓰기 전에 멈춘다.
export function buildSubset({productCsv, categoryCsv, version, loadedAt = new Date().toISOString()}) {
 if (!version) throw new Error('적재 회차(version)가 필요합니다.');
 const products = parseCsvObjects(productCsv, {required: PRODUCT_COLUMNS});
 const categoryRows = parseCsvObjects(categoryCsv, {required: CATEGORY_COLUMNS});
 const {byKey, categories} = indexCategories(categoryRows);
 const seen = new Set();
 const rows = products.map((row, i) => {
  const line = i + 2;
  if (!DEDUPE_KEY_RE.test(row.dedupe_key)) throw new Error(`product ${line}번째 줄 dedupe_key가 40자 SHA-1이 아닙니다.`);
  if (seen.has(row.dedupe_key)) throw new Error(`product ${line}번째 줄 dedupe_key가 중복됩니다: ${row.dedupe_key}`);
  seen.add(row.dedupe_key);
  if (!ORIGINS.has(row.source)) throw new Error(`product ${line}번째 줄 source가 C002/C006/HACCP가 아닙니다: ${row.source}`);
  if (!String(row.product_name ?? '').trim()) throw new Error(`product ${line}번째 줄 제품명이 비어 있습니다.`);
  return toSubsetProductRow(row, {categories: byKey.get(row.dedupe_key), version, loadedAt});
 });
 const orphan = [...byKey.keys()].filter(key => !seen.has(key));
 if (orphan.length) throw new Error(`product_category에 product.csv에 없는 dedupe_key가 ${orphan.length}개 있습니다(예: ${orphan[0]}).`);
 return {rows, categories};
}

// 분류 → 제품 upsert → 이전 회차 정리 → 적재 기록 순서. 제품 upsert가 실패하면 이전 행은 지우지 않는다.
export async function loadSubset({rest, rows, categories, version, chunkSize = 500, logger = () => {}}) {
 await rest.upsert('product_categories', categories, {onConflict: 'id'});
 logger({step: 'categories', count: categories.length});
 const result = await rest.upsert('products', rows, {onConflict: 'source,source_record_id', chunkSize});
 logger({step: 'products', count: result.rows, chunks: result.chunks});
 const removed = await rest.delete('products', [['source', 'eq', SUBSET_SOURCE], ['dataset_version', 'neq', version]], {returning: true});
 logger({step: 'cleanup', removed: removed.length});
 await rest.upsert('dataset_meta', [{
  id: SUBSET_DATASET_ID,
  version,
  built_at: new Date().toISOString(),
  product_count: rows.length,
  note: '영유아·어린이 제품 + 연결 HACCP. 공공데이터 전체 미러 아님.'
 }], {onConflict: 'id'});
 return {products: result.rows, categories: categories.length, removed: removed.length};
}
