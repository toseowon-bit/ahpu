// 식품안전나라 회수·판매중지(I0490)를 Supabase에 받아 오고, 어푸 제품과 연결까지 한 번에 하는 CLI.
// 사용: npm run sync:recalls            (받기 + 연결)
//       npm run sync:recalls -- --dry-run  (식품안전나라만 읽고 DB에는 쓰지 않음)
//       npm run sync:recalls -- --link-only (이미 받은 회수 정보로 제품 연결만 다시 계산)
// 인증키·secret 키는 출력하지 않는다. GitHub Actions(.github/workflows/sync-recalls.yml)도 이 스크립트를 쓴다.
import {MfdsClient} from '../src/providers/mfds-client.js';
import {createSupabaseFromEnv} from '../src/db/supabase.js';
import {runSync} from '../src/db/mfds-sync.js';
import {syncRecallLinks} from '../src/db/recall-links.js';

const HELP = `식품안전나라 회수·판매중지 → Supabase (+ 제품 연결)

옵션
  --dry-run     식품안전나라 응답만 확인(처음 2페이지). DB에는 쓰지 않음
  --link-only   식품안전나라를 부르지 않고 DB의 회수 정보로 제품 연결만 다시 계산
  --delay-ms=N  페이지 사이 대기(기본 300)
  --help

환경 변수
  MFDS_API_KEY               식품안전나라 인증키(--link-only가 아니면 필수)
  SUPABASE_URL               --dry-run이 아니면 필수
  SUPABASE_SERVICE_ROLE_KEY  --dry-run이 아니면 필수(sb_secret_..., 내 컴퓨터 .env 또는 GitHub Secrets에만)
`;

function parseArgs(argv) {
 const out = {dryRun: false, linkOnly: false, delayMs: 300, help: false};
 for (const arg of argv) {
  if (arg === '--help' || arg === '-h') out.help = true;
  else if (arg === '--dry-run') out.dryRun = true;
  else if (arg === '--link-only') out.linkOnly = true;
  else if (arg.startsWith('--delay-ms=')) {
   out.delayMs = Number(arg.slice(11));
   if (!Number.isSafeInteger(out.delayMs) || out.delayMs < 0) throw new Error('--delay-ms 값은 0 이상의 정수여야 합니다.');
  } else throw new Error(`알 수 없는 옵션입니다: ${arg}`);
 }
 if (out.dryRun && out.linkOnly) throw new Error('--dry-run과 --link-only는 함께 쓸 수 없습니다.');
 return out;
}

const log = obj => console.log(JSON.stringify(obj));

async function main() {
 let args;
 try {
  args = parseArgs(process.argv.slice(2));
 } catch (error) {
  console.error(error.message);
  process.exitCode = 2;
  return;
 }
 if (args.help) return console.log(HELP);

 const apiKey = String(process.env.MFDS_API_KEY || '').trim();
 if (!args.linkOnly) {
  if (!apiKey) {
   console.error('MFDS_API_KEY가 없습니다. 식품안전나라 인증키를 .env(또는 GitHub Secrets)에 넣어 주세요. docs/RECALLS.md 참고.');
   process.exitCode = 2;
   return;
  }
  if (apiKey === 'sample') console.error('경고: sample 키는 매번 같은 견본 5행만 돌려줍니다. 실제 회수 목록이 아닙니다.');
 }
 let rest = null;
 if (!args.dryRun) {
  try {
   rest = createSupabaseFromEnv(process.env);
  } catch (error) {
   console.error(error.message);
   process.exitCode = 2;
   return;
  }
 }
 try {
  if (!args.linkOnly) {
   const client = new MfdsClient({apiKey, baseUrl: process.env.MFDS_BASE_URL, timeoutMs: 20000});
   const summary = await runSync({
    service: 'I0490', client, rest, dryRun: args.dryRun, delayMs: args.delayMs,
    maxPages: args.dryRun ? 2 : Infinity,
    logger: line => log({progress: line})
   });
   log({recalls: summary});
  }
  if (!args.dryRun) {
   const links = await syncRecallLinks({rest, logger: s => log({linking: s})});
   log({links});
  }
  log({done: true});
 } catch (error) {
  console.error(`실패: ${error.message}`);
  console.error('다시 실행하면 저장하지 못한 페이지부터 이어서 받습니다.');
  process.exitCode = 1;
 }
}

await main();
