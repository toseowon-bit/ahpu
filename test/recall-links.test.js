import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {compareProductEvent, computeLinks, normalizeMaker, normalizeName, syncRecallLinks} from '../src/db/recall-links.js';
import {mapPageRows} from '../src/db/mfds-sync.js';

const P = (o = {}) => ({id: 'p1', name: '남도메주', manufacturer: '농업회사법인 남도(주)', report_number: '2012052004612', license_number: '20120520046', barcodes: [], ...o});
const E = (o = {}) => ({id: 'e1', name: '남도 메주', manufacturer: '남도 주식회사', report_number: '2012052004612', license_number: '20120520046', barcode: null, ...o});

test('이름·업체명 정규화: 공백·기호·법인 표기를 무시한다', () => {
 assert.equal(normalizeName(' 우리쌀 (유기농) 아기-과자 '), '우리쌀아기과자');
 assert.equal(normalizeMaker('농업회사법인 남도(주)'), normalizeMaker('남도 주식회사'));
 assert.equal(normalizeMaker(''), '');
});

test('보고번호가 같고 인허가번호가 충돌하지 않으면 확정, 충돌하면 이름이 같아도 연결하지 않는다', () => {
 assert.equal(compareProductEvent(P(), E()).status, 'confirmed');
 assert.equal(compareProductEvent(P(), E({license_number: null})).status, 'confirmed');
 assert.equal(compareProductEvent(P(), E({license_number: '99999999999'})).status, null);
 assert.equal(compareProductEvent(P(), E({report_number: '2012052004699'})).status, null);
 assert.deepEqual(compareProductEvent(P(), E()).evidence.matched, ['report_number', 'license_number', 'name', 'manufacturer']);
});

test('바코드가 같으면 확정, 식별번호 없이 이름·업체명만 같으면 후보, 이름만 같으면 연결 없음', () => {
 assert.equal(compareProductEvent(P({report_number: null, barcodes: ['8801234567890']}), E({report_number: null, barcode: '8801234567890'})).status, 'confirmed');
 assert.equal(compareProductEvent(P({report_number: null}), E({report_number: null})).status, 'candidate');
 assert.equal(compareProductEvent(P({report_number: null}), E({report_number: null, manufacturer: '다른식품'})).status, null);
 assert.equal(compareProductEvent(P({report_number: null, barcodes: ['123']}), E({report_number: null, barcode: '123', manufacturer: 'x'})).status, null); // 너무 짧은 바코드는 무시
});

test('computeLinks: 색인으로 후보만 비교하고, 견본 회수 원문과도 맞물린다', async () => {
 const sample = JSON.parse(await readFile(new URL('./fixtures/mfds-i0490-sample.json', import.meta.url), 'utf8'));
 const events = mapPageRows('I0490', sample.I0490.row, {fetchedAt: '2026-12-07T00:00:00Z'}).map((e, i) => ({...e, id: `e${i}`}));
 const products = [P(), P({id: 'p2', name: '전혀 다른 제품', report_number: '1999000000001', license_number: null})];
 const links = computeLinks(products, events);
 assert.equal(links.length, 1);
 assert.equal(links[0].product_id, 'p1');
 assert.equal(links[0].match_status, 'confirmed');
});

test('syncRecallLinks: 새 연결은 upsert, 검토 안 된 낡은 연결은 지우고, 사람이 검토한 연결은 건드리지 않는다', async () => {
 const calls = [];
 const data = {
  products: [P(), P({id: 'p2', name: '다른것', report_number: '1', license_number: null})],
  safety_events: [E(), E({id: 'e2', name: '다른것', report_number: '1', license_number: null})],
  product_event_links: [
   {id: 'l-old', product_id: 'p9', event_id: 'e1', match_status: 'candidate', reviewed_at: null},
   {id: 'l-rev', product_id: 'p2', event_id: 'e2', match_status: 'rejected', reviewed_at: '2026-12-01T00:00:00Z'}
  ]
 };
 const rest = {
  select: async (table, opts) => { calls.push(['select', table, opts]); return opts.offset ? [] : data[table]; },
  upsert: async (table, rows, opts) => { calls.push(['upsert', table, rows, opts]); },
  delete: async (table, filters) => { calls.push(['delete', table, filters]); }
 };
 const summary = await syncRecallLinks({rest, now: () => 'T'});
 assert.equal(summary.confirmed, 1);
 assert.equal(summary.removed, 1);
 const up = calls.find(c => c[0] === 'upsert');
 assert.deepEqual(up[2].map(r => [r.product_id, r.event_id, r.match_status]), [['p1', 'e1', 'confirmed']]); // p2-e2는 검토됨(rejected)이라 덮어쓰지 않음
 assert.equal(up[3].onConflict, 'product_id,event_id');
 const del = calls.find(c => c[0] === 'delete');
 assert.deepEqual(del[2], [['id', 'in', '(l-old)'], ['reviewed_at', 'is', null]]);
 const prodSelect = calls.find(c => c[0] === 'select' && c[1] === 'products');
 assert.deepEqual(prodSelect[2].filters, [['source', 'eq', 'ahpu:subset']]);
 const dry = await syncRecallLinks({rest: {...rest, upsert: async () => assert.fail('dry-run은 쓰지 않는다'), delete: async () => assert.fail()}, dryRun: true});
 assert.equal(dry.links.length, 1);
});
