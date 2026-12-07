import test from 'node:test';
import assert from 'node:assert/strict';
import {parseCsv, parseCsvObjects} from '../src/db/csv.js';
import {buildSubset, loadSubset, PRODUCT_COLUMNS, SUBSET_SOURCE} from '../src/db/product-subset.js';

const KEY_A = 'a'.repeat(40);
const KEY_B = 'b'.repeat(40);

function productCsv(rows) {
 const head = PRODUCT_COLUMNS.join(',');
 const lines = rows.map(row => PRODUCT_COLUMNS.map(col => {
  const v = String(row[col] ?? '');
  return /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
 }).join(','));
 return '﻿' + [head, ...lines].join('\r\n') + '\r\n';
}

const BASE_A = {
 dedupe_key: KEY_A, source: 'C002', report_no: '2019053007728', license_no: '20190530077', company_name: '준아트 유한회사',
 product_name: "K-WOOK'S 어린이조미김", food_type: '가공김', permit_date: '20220329', change_date: '20260701',
 ingredients: '재래김, 옥수수기름(옥배유), 참기름', basis: '키워드', keyword_categories: '어린이용 식품(포괄)', mvp_basic: '1', haccp_linked: '0'
};
const BASE_B = {
 dedupe_key: KEY_B, source: 'HACCP', report_no: '0012345', product_name: '베지밀 "어린이" 두유', basis: '공식유형+키워드',
 mvp_basic: '0', haccp_linked: '1', haccp_match: 'HACCP 단독', allergy: '대두, 우유 함유', allergy_kind: '있음',
 barcode: '8801033801037,8801033801051', barcode_valid: '1', barcode_checksum: '1', image_url: 'http://www.haccp.or.kr/x.jpg'
};
const CATEGORY_CSV = [
 'dedupe_key,category_id,category_name,via',
 `${KEY_A},6,어린이용 식품(포괄),keyword`,
 `${KEY_B},7,어린이용 간식 및 음료,official`,
 `${KEY_B},6,어린이용 식품(포괄),keyword`,
 `${KEY_B},7,어린이용 간식 및 음료,keyword`
].join('\n');

test('CSV: 따옴표 안 쉼표·줄바꿈·"" 이스케이프와 BOM', () => {
 assert.deepEqual(parseCsv('﻿a,b\r\n"x, y","say ""hi""\nok"\n'), [['a', 'b'], ['x, y', 'say "hi"\nok']]);
 assert.throws(() => parseCsv('a\n"open'), /따옴표/);
 assert.throws(() => parseCsvObjects('a,b\n1\n'), /칸 수/);
 assert.throws(() => parseCsvObjects('a\n1\n', {required: ['b']}), /b 열이 없습니다/);
});

test('제품 CSV → products 행: 식별번호 문자열 유지, 분류 배열, 알레르기는 unknown 유지', () => {
 const {rows, categories} = buildSubset({productCsv: productCsv([BASE_A, BASE_B]), categoryCsv: CATEGORY_CSV, version: 'v1', loadedAt: '2026-12-07T00:00:00Z'});
 assert.deepEqual(categories, [{id: 6, name: '어린이용 식품(포괄)'}, {id: 7, name: '어린이용 간식 및 음료'}]);
 const [a, b] = rows;
 assert.equal(a.source, SUBSET_SOURCE);
 assert.equal(a.source_record_id, KEY_A);
 assert.equal(a.origin_source, 'C002');
 assert.equal(a.name, "K-WOOK'S 어린이조미김");
 assert.equal(a.raw_materials, '재래김, 옥수수기름(옥배유), 참기름');
 assert.deepEqual(a.keyword_category_ids, [6]);
 assert.deepEqual(a.official_category_ids, []);
 assert.equal(a.mvp_basic, true);
 assert.equal(a.allergy_kind, null);
 assert.equal(a.barcode, null);
 assert.equal(b.report_number, '0012345');
 assert.equal(b.name, '베지밀 "어린이" 두유');
 assert.deepEqual(b.official_category_ids, [7]);
 assert.deepEqual(b.keyword_category_ids, [6, 7]);
 assert.deepEqual(b.barcodes, ['8801033801037', '8801033801051']);
 assert.equal(b.barcode, '8801033801037');
 assert.equal(b.allergy_kind, '있음');
 assert.equal(b.label_text, '대두, 우유 함유');
 assert.equal(b.label_status, 'unknown');
 assert.equal(b.dataset_version, 'v1');
 // PostgREST 일괄 insert는 모든 행의 키 집합이 같아야 한다.
 assert.deepEqual(Object.keys(a), Object.keys(b));
});

test('제품 CSV 검사: 잘못된 키·중복·고아 분류는 DB에 쓰기 전에 멈춘다', () => {
 const ok = {categoryCsv: CATEGORY_CSV, version: 'v1'};
 assert.throws(() => buildSubset({...ok, productCsv: productCsv([{...BASE_A, dedupe_key: 'xyz'}, BASE_B])}), /SHA-1/);
 assert.throws(() => buildSubset({...ok, productCsv: productCsv([BASE_A, BASE_A, BASE_B])}), /중복/);
 assert.throws(() => buildSubset({...ok, productCsv: productCsv([BASE_A])}), /product.csv에 없는 dedupe_key/);
 assert.throws(() => buildSubset({...ok, productCsv: productCsv([{...BASE_A, source: 'X'}, BASE_B])}), /source/);
 assert.throws(() => buildSubset({productCsv: productCsv([BASE_A, BASE_B]), categoryCsv: CATEGORY_CSV.replace('official', 'other'), version: 'v1'}), /via/);
 assert.throws(() => buildSubset({productCsv: productCsv([BASE_A, BASE_B]), categoryCsv: CATEGORY_CSV}), /version/);
});

test('적재 순서: 분류 → 제품 upsert → 이전 회차 삭제 → 적재 기록', async () => {
 const calls = [];
 const rest = {
  upsert: async (table, rows, opts) => { calls.push(['upsert', table, rows.length, opts.onConflict]); return {rows: rows.length, chunks: 1}; },
  delete: async (table, filters) => { calls.push(['delete', table, filters]); return [{id: 'old'}]; }
 };
 const {rows, categories} = buildSubset({productCsv: productCsv([BASE_A, BASE_B]), categoryCsv: CATEGORY_CSV, version: 'v2'});
 const summary = await loadSubset({rest, rows, categories, version: 'v2'});
 assert.deepEqual(summary, {products: 2, categories: 2, removed: 1});
 assert.deepEqual(calls.map(c => c.slice(0, 2)), [['upsert', 'product_categories'], ['upsert', 'products'], ['delete', 'products'], ['upsert', 'dataset_meta']]);
 assert.equal(calls[1][3], 'source,source_record_id');
 assert.deepEqual(calls[2][2], [['source', 'eq', SUBSET_SOURCE], ['dataset_version', 'neq', 'v2']]);
});

test('적재 실패: 제품 upsert가 실패하면 이전 회차를 지우지 않는다', async () => {
 let deleted = false;
 const rest = {
  upsert: async table => { if (table === 'products') throw new Error('HTTP 500'); return {rows: 0, chunks: 0}; },
  delete: async () => { deleted = true; return []; }
 };
 const {rows, categories} = buildSubset({productCsv: productCsv([BASE_A, BASE_B]), categoryCsv: CATEGORY_CSV, version: 'v3'});
 await assert.rejects(() => loadSubset({rest, rows, categories, version: 'v3'}), /HTTP 500/);
 assert.equal(deleted, false);
});
