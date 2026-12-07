// RFC 4180 CSV 파서. 외부 패키지 없이 따옴표 안의 쉼표·줄바꿈·"" 이스케이프를 처리한다.
// 파이썬 csv.DictWriter가 만든 파일(UTF-8, BOM 있거나 없음)을 읽는 용도다.
export function parseCsv(text) {
 const src = String(text).replace(/^﻿/, '');
 const rows = [];
 let row = [];
 let field = '';
 let quoted = false;
 for (let i = 0; i < src.length; i += 1) {
  const ch = src[i];
  if (quoted) {
   if (ch === '"') {
    if (src[i + 1] === '"') { field += '"'; i += 1; } else quoted = false;
   } else field += ch;
   continue;
  }
  if (ch === '"') quoted = true;
  else if (ch === ',') { row.push(field); field = ''; }
  else if (ch === '\n' || ch === '\r') {
   if (ch === '\r' && src[i + 1] === '\n') i += 1;
   row.push(field); field = '';
   rows.push(row); row = [];
  } else field += ch;
 }
 if (quoted) throw new Error('CSV가 닫히지 않은 따옴표로 끝납니다.');
 if (field !== '' || row.length) { row.push(field); rows.push(row); }
 return rows.filter(r => !(r.length === 1 && r[0] === ''));
}

// 첫 줄을 머리글로 보고 객체 배열을 만든다. 칸 수가 다른 줄은 줄 번호와 함께 오류를 낸다.
export function parseCsvObjects(text, {required = []} = {}) {
 const [header, ...body] = parseCsv(text);
 if (!header) throw new Error('CSV가 비어 있습니다.');
 const missing = required.filter(name => !header.includes(name));
 if (missing.length) throw new Error(`CSV 머리글에 ${missing.join(', ')} 열이 없습니다.`);
 return body.map((cells, index) => {
  if (cells.length !== header.length) throw new Error(`CSV ${index + 2}번째 줄의 칸 수(${cells.length})가 머리글(${header.length})과 다릅니다.`);
  return Object.fromEntries(header.map((name, i) => [name, cells[i]]));
 });
}
