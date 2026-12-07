// 로컬에서 만든 product.csv / product_category.csv를 Supabase에 올리는 CLI.
// 사용: node --env-file-if-exists=.env scripts/load-product-subset.js --dir=/경로/gabia [--dry-run]
// 서비스 롤 키는 출력하지 않는다.
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {createSupabaseFromEnv} from '../src/db/supabase.js';
import {buildSubset, loadSubset} from '../src/db/product-subset.js';

const HELP = `영유아·어린이 제품 CSV → Supabase products

옵션
  --dir=경로        product.csv, product_category.csv가 있는 폴더(필수)
  --version=문자열  적재 회차 이름. 기본: 지금 시각(UTC, 예 20261207T013400Z)
  --dry-run         CSV만 검사하고 DB에는 쓰지 않음
  --help

환경 변수(dry-run이 아니면 필수)
  SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY
`;

function parseArgs(argv) {
 const out = {dir: null, version: null, dryRun: false, help: false};
 for (const arg of argv) {
  if (arg === '--help' || arg === '-h') out.help = true;
  else if (arg === '--dry-run') out.dryRun = true;
  else if (arg.startsWith('--dir=')) out.dir = arg.slice(6);
  else if (arg.startsWith('--version=')) out.version = arg.slice(10);
  else throw new Error(`알 수 없는 옵션입니다: ${arg}`);
 }
 if (!out.help && !out.dir) throw new Error('--dir=CSV 폴더 를 지정하세요.');
 if (out.version != null && !/^[0-9A-Za-z._:-]{1,64}$/.test(out.version)) throw new Error('--version은 영문·숫자·._:- 만 쓸 수 있습니다(64자 이하).');
 return out;
}

async function main() {
 let args;
 try {
  args = parseArgs(process.argv.slice(2));
 } catch (error) {
  console.error(error.message);
  process.exitCode = 2;
  return;
 }
 if (args.help) { console.log(HELP); return; }
 const version = args.version ?? new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
 let subset;
 try {
  const [productCsv, categoryCsv] = await Promise.all([
   readFile(path.join(args.dir, 'product.csv'), 'utf8'),
   readFile(path.join(args.dir, 'product_category.csv'), 'utf8')
  ]);
  subset = buildSubset({productCsv, categoryCsv, version});
 } catch (error) {
  console.error(`CSV 검사 실패: ${error.message}`);
  process.exitCode = 1;
  return;
 }
 const sizeMb = Buffer.byteLength(JSON.stringify(subset.rows)) / 1024 / 1024;
 console.log(JSON.stringify({checked: true, version, products: subset.rows.length, categories: subset.categories.length, approxPayloadMb: Number(sizeMb.toFixed(1))}));
 if (args.dryRun) return;
 let rest;
 try {
  rest = createSupabaseFromEnv(process.env);
 } catch (error) {
  console.error(error.message);
  process.exitCode = 2;
  return;
 }
 try {
  const summary = await loadSubset({rest, ...subset, version, logger: line => console.log(JSON.stringify({progress: line}))});
  console.log(JSON.stringify({done: true, version, ...summary}));
 } catch (error) {
  console.error(`적재 실패: ${error.message}`);
  console.error('같은 명령을 다시 실행하면 됩니다. 이전 회차 행은 제품 적재가 끝난 뒤에만 지웁니다.');
  process.exitCode = 1;
 }
}

await main();
