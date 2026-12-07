// 회수·판매중지 사건(safety_events, mfds:I0490)을 어푸 제품(products, ahpu:subset)과 연결한다.
// 원칙
//  * confirmed: 품목제조보고번호가 같고 업체 인허가번호가 충돌하지 않을 때, 또는 바코드가 같고 보고번호·인허가번호가 충돌하지 않을 때.
//  * candidate: 식별번호가 없거나 일부만 있어 확정할 수 없지만, 제품명과 업체명이 (공백·기호 무시) 같을 때.
//    candidate는 '같은 제품일 수 있음'이지 회수 대상이라는 판정이 아니다. 화면에서도 따로 표시한다.
//  * 식별번호가 충돌하면(둘 다 있는데 다름) 이름이 같아도 연결하지 않는다.
//  * 사람이 검토한 연결(reviewed_at 있음)은 건드리지 않는다. 검토 안 된 연결 중 이번 계산에 없는 것은 지운다.
import {SUBSET_SOURCE} from './product-subset.js';
import {SYNC_SOURCE} from './mfds-sync.js';

const PAGE = 1000;

/** 이름 비교용: 유니코드 정규화, 괄호 속 표기·공백·기호 제거, 소문자. */
export function normalizeName(text) {
 return String(text ?? '').normalize('NFKC')
  .replace(/\([^)]*\)|\[[^\]]*\]/gu, '')
  .replace(/[^\p{L}\p{N}]/gu, '')
  .toLocaleLowerCase('ko');
}

/** 업체명 비교용: 법인 표기((주), 주식회사, 농업회사법인 등)를 뺀다. */
export function normalizeMaker(text) {
 return normalizeName(String(text ?? '').normalize('NFKC')
  .replace(/\(주\)|㈜|\(유\)|\(합\)|주식회사|유한회사|유한책임회사|합자회사|농업회사법인|영농조합법인|어업회사법인/gu, ''));
}

const digits = v => (v == null ? '' : String(v).replace(/\D/g, ''));

/** 한 제품과 한 사건을 비교해 {status, evidence}를 돌려준다. status: confirmed | candidate | null */
export function compareProductEvent(product, event) {
 const pReport = digits(product.report_number), eReport = digits(event.report_number);
 const pLicense = digits(product.license_number), eLicense = digits(event.license_number);
 const eBarcode = digits(event.barcode);
 const pBarcodes = (product.barcodes || []).map(digits).filter(Boolean);
 const reportMatch = Boolean(pReport && eReport && pReport === eReport);
 const reportConflict = Boolean(pReport && eReport && pReport !== eReport);
 const licenseConflict = Boolean(pLicense && eLicense && pLicense !== eLicense);
 const licenseMatch = Boolean(pLicense && eLicense && pLicense === eLicense);
 const barcodeMatch = Boolean(eBarcode && eBarcode.length >= 8 && pBarcodes.includes(eBarcode));
 const nameMatch = Boolean(normalizeName(product.name) && normalizeName(product.name) === normalizeName(event.name));
 const makerMatch = Boolean(normalizeMaker(product.manufacturer) && normalizeMaker(product.manufacturer) === normalizeMaker(event.manufacturer));
 const matched = [
  reportMatch && 'report_number', licenseMatch && 'license_number', barcodeMatch && 'barcode', nameMatch && 'name', makerMatch && 'manufacturer'
 ].filter(Boolean);
 const conflicts = [reportConflict && 'report_number', licenseConflict && 'license_number'].filter(Boolean);
 if (conflicts.length) return {status: null, evidence: {matched, conflicts}};
 if (reportMatch) return {status: 'confirmed', evidence: {matched, conflicts, rule: 'report_number'}};
 if (barcodeMatch) return {status: 'confirmed', evidence: {matched, conflicts, rule: 'barcode'}};
 if (nameMatch && makerMatch) return {status: 'candidate', evidence: {matched, conflicts, rule: 'name+manufacturer'}};
 return {status: null, evidence: {matched, conflicts}};
}

/** 제품 목록과 사건 목록으로 연결 후보를 만든다. 색인을 써서 8,500 × 수천 건을 전부 비교하지 않는다. */
export function computeLinks(products, events) {
 const byReport = new Map(), byBarcode = new Map(), byName = new Map();
 const add = (map, key, p) => { if (!key) return; const list = map.get(key); if (list) list.push(p); else map.set(key, [p]); };
 for (const p of products) {
  add(byReport, digits(p.report_number), p);
  for (const b of p.barcodes || []) add(byBarcode, digits(b), p);
  add(byName, normalizeName(p.name), p);
 }
 const links = [];
 for (const e of events) {
  const pool = new Set([
   ...(byReport.get(digits(e.report_number)) || []),
   ...(byBarcode.get(digits(e.barcode)) || []),
   ...(byName.get(normalizeName(e.name)) || [])
  ]);
  for (const p of pool) {
   const {status, evidence} = compareProductEvent(p, e);
   if (status) links.push({product_id: p.id, event_id: e.id, match_status: status, evidence});
  }
 }
 return links;
}

async function selectAll(rest, table, options) {
 const out = [];
 for (let offset = 0; ; offset += PAGE) {
  const rows = await rest.select(table, {...options, order: 'id.asc', limit: PAGE, offset});
  out.push(...rows);
  if (rows.length < PAGE) return out;
 }
}

/**
 * DB에서 제품·사건을 읽어 연결을 다시 계산하고 product_event_links를 맞춘다.
 * dryRun이면 계산 결과만 돌려주고 쓰지 않는다.
 */
export async function syncRecallLinks({rest, dryRun = false, now = () => new Date().toISOString(), logger = () => {}} = {}) {
 const [products, events, existing] = await Promise.all([
  selectAll(rest, 'products', {select: 'id,name,manufacturer,report_number,license_number,barcodes', filters: [['source', 'eq', SUBSET_SOURCE]]}),
  selectAll(rest, 'safety_events', {select: 'id,name,manufacturer,report_number,license_number,barcode', filters: [['source', 'eq', SYNC_SOURCE.I0490]]}),
  selectAll(rest, 'product_event_links', {select: 'id,product_id,event_id,match_status,reviewed_at'})
 ]);
 const reviewed = new Set(existing.filter(l => l.reviewed_at).map(l => `${l.product_id}|${l.event_id}`));
 const links = computeLinks(products, events).filter(l => !reviewed.has(`${l.product_id}|${l.event_id}`));
 const keep = new Set(links.map(l => `${l.product_id}|${l.event_id}`));
 const stale = existing.filter(l => !l.reviewed_at && !keep.has(`${l.product_id}|${l.event_id}`)).map(l => l.id);
 const summary = {
  products: products.length, events: events.length,
  confirmed: links.filter(l => l.match_status === 'confirmed').length,
  candidate: links.filter(l => l.match_status === 'candidate').length,
  removed: stale.length, keptReviewed: reviewed.size, dryRun
 };
 logger(summary);
 if (dryRun) return {...summary, links};
 const at = now();
 await rest.upsert('product_event_links', links.map(l => ({...l, updated_at: at})), {onConflict: 'product_id,event_id', chunkSize: 500});
 for (let i = 0; i < stale.length; i += 100) {
  await rest.delete('product_event_links', [['id', 'in', `(${stale.slice(i, i + 100).join(',')})`], ['reviewed_at', 'is', null]]);
 }
 return summary;
}
