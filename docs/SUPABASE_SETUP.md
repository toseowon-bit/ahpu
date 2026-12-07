# Supabase 저장소 설정과 식품안전나라 적재

> **2026-12-07 방향 정리.** 어푸 서비스 DB는 Supabase 하나로 갑니다(무료 500MB). 식약처 원본(C002/C006 약 168만 행, HACCP)은 로컬에 두고 로컬 스크립트로 정리한 **영유아·어린이 제품 약 8,500개만** `products`에 올립니다([§4-1](#4-1-정리된-제품-올리기-권장)). C002 전체 적재는 용량 때문에 막아 두었고 `--max-pages`로 일부만 시험할 수 있습니다. 회수·판매중지(I0490)는 수백 행 규모라 그대로 적재합니다.

작성: 2026-11-20. 이 문서는 **설계와 절차**입니다. 마이그레이션 SQL은 PostgreSQL(PGlite 18)에서 직접 실행해 검증했고, 실제 Supabase 프로젝트에 적용하거나 실제 인증키로 전체 적재를 돌려 보지는 않았습니다(아래 [아직 검증하지 않은 것](#아직-검증하지-않은-것)).

## 무엇을 만드나

| 파일 | 내용 |
| --- | --- |
| `supabase/migrations/001_initial_schema.sql` | `products`, `safety_events`, `product_event_links`, `watchlists`, `alert_deliveries`, `ingestion_checkpoints` 6개 테이블, 유일 제약, 검색 인덱스, RLS 전면 차단 |
| `src/db/supabase.js` | PostgREST REST 클라이언트(Node 내장 `fetch`, 외부 패키지 0개). upsert·select·update, 1,000행 단위 분할 전송, 429/5xx 재시도 |
| `src/db/mfds-sync.js` | 페이지 수집·매핑·체크포인트 저장 엔진(네트워크 없이 테스트 가능) |
| `scripts/sync-mfds.js` | 위 엔진을 실행하는 CLI |
| `src/providers/mfds-client.js` | I0490 실제 필드명 매핑(`PRDTNM`, `BSSHNM`, `RCRET_DTM` 계열) |
| `src/providers/mfds-materials.js` | C002 페이지 읽기(`readPage`) 추가, 필드 확인 근거 갱신 |

적재 흐름: 식품안전나라 OpenAPI → (원문 행) → 매핑 → Supabase REST upsert → 체크포인트 갱신.

## 1. 프로젝트와 키

1. https://supabase.com 에서 프로젝트를 만듭니다. 리전은 사용자와 가까운 곳(예: `ap-northeast-2`)을 고릅니다.
2. **Project Settings → API** 에서 두 키를 확인합니다.
   - `anon` `public` 키: 브라우저에 넣어도 되는 키. 이 스키마에서는 정책이 없어 아무 테이블도 읽지 못합니다.
   - `service_role` 키: **RLS를 우회합니다.** 서버·적재 스크립트에서만 쓰고, 브라우저·앱 번들·공개 저장소에 넣지 않습니다.
3. `Project Settings → Database` 의 연결 문자열은 이 적재 경로에서 쓰지 않습니다(REST만 사용).

## 2. 스키마 적용

**SQL Editor**에 `supabase/migrations/001_initial_schema.sql`, 이어서 `002_product_subset.sql`, `003_service_role_grants.sql`, `004_public_read_products.sql`, `005_public_read_recalls.sql` 내용을 차례로 붙여넣고 실행합니다. 또는 Supabase CLI를 쓴다면 저장소 루트에서:

```sh
supabase link --project-ref <project-ref>
supabase db push
```

스키마의 핵심:

- 식별번호(`report_number`, `license_number`, `food_qr`, `barcode`)는 모두 `text`입니다. 앞자리 0과 하이픈을 보존합니다.
- `(source, source_record_id)` 유일 제약으로 같은 원문을 다시 적재해도 행이 늘지 않습니다. I0490은 `RTRVLDSUSE_SEQ`, C002는 `PRDLST_REPORT_NO`가 `source_record_id`입니다.
- `products.label_status` 기본값은 `unknown`입니다. C002에는 포장지 알레르기 표시가 없으므로 "표시 없음"이 아니라 "확인하지 못함"입니다.
- 이름·업체명은 `pg_trgm` GIN 인덱스로 부분 일치 검색을 합니다.
- `ingestion_checkpoints.next_start`는 **아직 저장하지 못한 첫 행**입니다.

마이그레이션에서 확인한 것(2026-11-20, PostgreSQL 18 호환 PGlite에서 실행): 6개 테이블·31개 인덱스 생성, 같은 SQL 재실행 시 오류 없음, `on conflict (source, source_record_id)` upsert로 2회 적재해도 1행, `report_number`가 `text`로 보존(`00123`), `updated_at` 트리거 동작, `anon` 역할에서 `permission denied`.

## 3. 환경 변수

`.env.example`을 `.env`로 복사한 뒤 채웁니다.

```sh
MFDS_API_KEY=발급받은_인증키
SUPABASE_URL=https://<project-ref>.supabase.co
SUPABASE_SERVICE_ROLE_KEY=secret_키(sb_secret_...) 또는 예전 service_role_키
SUPABASE_PUBLISHABLE_KEY=sb_publishable_...  # 앱 서버가 제품을 읽을 때만. 적재에는 쓰지 않음
```

`SUPABASE_URL`은 `https://`만 허용합니다(스크립트가 거부). 자녀 정보는 여전히 브라우저에만 둡니다.

### 앱에서 실제 제품 읽기 (Vercel)

앱 서버(`/api/products`, `/api/products/<id>`)는 **읽기 전용 publishable 키**로 정리된 제품만 읽습니다. 브라우저는 Supabase를 직접 부르지 않고 같은 주소의 `/api`만 부릅니다.

1. SQL Editor에서 `004_public_read_products.sql`을 실행합니다. `anon` 역할에 `products`(`source='ahpu:subset'` 행만)와 `product_categories`의 SELECT만 허용합니다. 쓰기·삭제와 다른 테이블은 계속 막힙니다.
2. Vercel 프로젝트 → Settings → Environment Variables에 `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`(Supabase → Project Settings → API Keys의 Publishable key)를 넣고 다시 배포합니다.
3. **secret(service_role) 키는 Vercel에 넣지 않습니다.** 서버가 `sb_secret_` 키를 받으면 실행을 거부합니다.
4. 키가 없으면 앱은 가상 카탈로그로 동작합니다. 키가 있는데 설정이 틀리면 가상 데이터로 숨기지 않고 오류를 냅니다.

확인: `https://<배포 주소>/api/status`의 `provider`가 `supabase`이고, `/api/products?q=쌀`에 실제 제품이 나오면 됩니다.

화면에서 달라지는 것: 제품 검색과 제품 상세(`#/item/<id>`)가 실제 제품을 씁니다. 원재료명을 자녀 알레르기 항목과 단어 대조하고, HACCP 알레르기 표시는 **검증 전 원문**으로만 보여 줍니다(‘없음’ 원문도 안전하다는 뜻이 아니라고 표시). 회수·판매중지는 [RECALLS.md](RECALLS.md) 절차(005 마이그레이션 + `npm run sync:recalls`)를 마치면 회수 화면과 제품 상세에 실제 공고로 나옵니다. 그 전에는 ‘아직 연결 전’으로 알립니다.

## 4-1. 정리된 제품 올리기 (권장)

로컬 폴더(예: `AHPU_CURSOR/gabia/`)에서 `build_service_subset.py`를 `--load` 없이 실행하면 `product.csv`, `product_category.csv`가 만들어집니다. 그 두 파일을 Supabase에 올립니다.

```sh
# 1) 검사만(DB에 쓰지 않음)
npm run load:subset -- --dir=/Users/<나>/Desktop/AHPU/AHPU_CURSOR/gabia --dry-run
# 2) 실제 적재(.env에 SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY 필요)
npm run load:subset -- --dir=/Users/<나>/Desktop/AHPU/AHPU_CURSOR/gabia
```

| CSV 열 | `products` 열 |
| --- | --- |
| `dedupe_key` | `source_record_id` (`source`는 `ahpu:subset`) |
| `source` (C002/C006/HACCP) | `origin_source` |
| `product_name`, `company_name`, `ingredients` | `name`, `manufacturer`, `raw_materials` |
| `report_no`, `license_no`, `permit_date`, `change_date` | `report_number`, `license_number`, `reported_on`, `changed_on` |
| `barcode` (쉼표 구분) | `barcodes` 배열, 첫 값은 `barcode` |
| `allergy`, `allergy_kind` | `label_text`(원문), `allergy_kind` (`label_status`는 `unknown` 유지) |
| `product_category.csv` | `official_category_ids`, `keyword_category_ids` 배열 + `product_categories` 이름표 |
| 나머지(`basis`, `mvp_basic`, `haccp_*`, `nutrient`, `capacity`, `image_url`, `seller`) | 같은 이름 |

가비아용 스크립트와 다른 점:

- **지우고 다시 넣지 않습니다.** 같은 `dedupe_key`는 upsert로 고쳐 쓰므로 `products.id`가 그대로 유지되고, 관심 제품(`watchlists`) 연결이 끊기지 않습니다. 이번 CSV에 없는 이전 행만 마지막에 지웁니다(`dataset_version`으로 구분). 지워진 제품을 가리키던 관심 제품도 함께 지워집니다.
- 제품 적재가 중간에 실패하면 이전 행은 지우지 않습니다. 같은 명령을 다시 실행하면 됩니다.
- 분류는 별도 행(16,701행) 대신 제품 행의 배열 두 개로 담습니다. `where 7 = any(official_category_ids)` 처럼 조회하고 GIN 인덱스를 탑니다.
- CSV 형식이 이상하면(키 중복, 40자 아닌 키, 제품에 없는 분류 행 등) DB에 쓰기 전에 멈춥니다.

크기: 2026-12-05 CSV(8,508개)로 로컬 PostgreSQL 16에서 재 보니 `products` 테이블+인덱스가 약 10MB였습니다. 무료 500MB에 여유가 큽니다.

## 4. 식품안전나라 API 직접 적재

먼저 외부 API만 확인합니다(DB 쓰기·체크포인트 갱신 없음).

```sh
node --env-file-if-exists=.env scripts/sync-mfds.js --service=I0490 --dry-run
```

회수·판매중지(I0490, 387행 규모) 전체:

```sh
node --env-file-if-exists=.env scripts/sync-mfds.js --service=I0490
```

품목제조보고(C002)는 약 **109만 행**이라 전체 적재는 막혀 있습니다(`--max-pages` 없이 실행하면 거부). 서비스 제품은 §4-1로 넣고, C002는 매핑 확인용으로만 일부 넣습니다.

```sh
node --env-file-if-exists=.env scripts/sync-mfds.js --service=C002 --max-pages=10 --delay-ms=200
```

| 옵션 | 설명 |
| --- | --- |
| `--service=I0490\|C002` | 필수. I0490→`safety_events`, C002→`products` |
| `--page-size=1000` | 1~1,000행. API 한도가 1,000행이라 기본값을 그대로 쓰는 것이 안전합니다 |
| `--max-pages=N` | 이번 실행에서 처리할 페이지 수(기본: 끝까지) |
| `--start=N` | 시작 행 번호(1부터). 체크포인트보다 우선 |
| `--reset` | 체크포인트를 무시하고 1행부터 새 주기 시작 |
| `--dry-run` | 외부 API만 읽고 DB에는 쓰지 않음 |
| `--delay-ms=N` | 페이지 사이 대기. 호출 한도 보호용 |

진행 상황은 JSON 한 줄씩 출력하고, 끝나면 `{"done":true,...}` 요약을 출력합니다. 인증키와 서비스 롤 키는 출력하지 않습니다.

### 체크포인트와 재개

- 성공한 페이지마다 `ingestion_checkpoints`를 갱신합니다. 그래서 중간에 끊기면 다음 실행이 `next_start`부터 이어서 처리합니다.
- 실패하면 `status='failed'`, `last_error`(300자)를 남기고 `next_start`는 실패한 페이지 앞에 그대로 둡니다. 같은 페이지를 다시 읽으므로 빠진 행이 생기지 않습니다.
- `status='completed'`인 상태에서 다시 실행하면 `cycle`을 1 올리고 1행부터 새 주기를 시작합니다(변경·추가 반영용). 처음부터 다시 하려면 `--reset`.
- 식품안전나라 응답은 `INFO-200`(데이터 없음)이면 빈 페이지로 보고 그 주기를 완료 처리합니다. 인증 오류(`INFO-100`)와 스키마 변경은 실패로 기록합니다.
- 한 페이지에 형식이 다른 행이 하나라도 있으면 그 페이지는 저장하지 않고 실패로 남깁니다(회수 기록을 조용히 버리지 않기 위해서). 매핑을 고친 뒤 다시 실행하거나, 원인을 적어 두고 `--start=`로 해당 페이지를 건너뜁니다.

## 5. 확인 쿼리

SQL Editor에서:

```sql
select source, count(*) from public.safety_events group by source;
select source, count(*) from public.products group by source;
select service, next_start, total_count, rows_synced, cycle, status, updated_at
  from public.ingestion_checkpoints order by service;
-- 같은 원문이 두 번 들어가지 않았는지
select source_record_id, count(*) from public.safety_events group by 1 having count(*) > 1;
-- 식별번호가 문자열로 보존되었는지(앞자리 0 확인)
select report_number, license_number from public.products where report_number like '0%' limit 5;
```

`total_count`와 실제 감싼 행 수가 맞지 않으면 [DATA_VALIDATION.md](DATA_VALIDATION.md)의 전체 수집 검증 항목을 먼저 확인합니다.

## 6. 비용과 한도

- Supabase 무료 티어 데이터베이스는 500MB입니다. C002 전체(약 109만 행)는 들어가지 않으므로 정리된 제품(약 10MB)만 넣습니다.
- 무료 프로젝트는 일정 기간 활동이 없으면 일시 중지될 수 있습니다. 공개 서비스로 쓰기 전에 현재 정책을 Supabase 요금 페이지에서 확인하세요.
- 식품안전나라 OpenAPI 호출 한도는 계정 조건에 따라 다릅니다. 공지와 신청 계정의 조건을 확인하고, `--delay-ms`로 페이지 간격을 둡니다.
- 적재는 Supabase REST 요청 1회당 최대 1,000행이라 C002 전체는 약 1,100회의 upsert 요청이 됩니다.

## 7. 보안

- 모든 테이블(002의 `product_categories`, `dataset_meta` 포함) RLS를 켰습니다. 004 이후 `anon`(publishable 키)은 `products`의 정리된 행과 `product_categories`만 읽을 수 있고, 나머지는 `service_role`만 접근합니다. 읽히는 값은 모두 식품안전나라 공개 자료를 정리한 것입니다.
- `watchlists`·`alert_deliveries`의 `user_id`는 인증 도입 전까지 외부 식별자를 문자열로 받습니다. 공개 전에는 Supabase Auth 연동과 사용자별 정책이 필요합니다.
- `service_role` 키가 브라우저 번들·공개 저장소·로그에 들어가지 않게 합니다. 앱 서버는 publishable 키만 쓰고, 브라우저(`/`, `/demo`)는 Supabase를 직접 호출하지 않습니다.

## 아직 검증하지 않은 것

- 이 마이그레이션을 **실제 Supabase 프로젝트**에 적용해 보지는 않았습니다. Supabase에서만 있는 역할(`anon`, `authenticated`)과 확장 설치 상태를 확인하려면 적용 후 위 확인 쿼리를 먼저 돌립니다.
- 실제 발급 인증키로 적재를 돌려 본 적이 없습니다. 필드명은 공개 `sample` 키 응답(2026-11-20)으로 확인했고, `sample` 키는 매번 같은 5행만 돌려주므로 대량 적재 검증에는 쓸 수 없습니다.
- `sample` 키는 `start`/`end`를 바꿔도 같은 5행을 돌려주어 **페이지네이션 자체는 실측하지 못했습니다.** 실제 키로 `--dry-run --max-pages=2`를 돌려 두 번째 페이지가 다른 행인지 먼저 확인합니다.
- Supabase REST(PostgREST) upsert 동작은 모의 `fetch` 테스트로만 확인했습니다. 실제 프로젝트에서는 `--max-pages=1`로 한 페이지를 넣고 위 확인 쿼리로 중복 여부를 봅니다.
- I0490 응답에는 회수/판매중지를 나누는 필드가 없어 `event_type`을 `unspecified`로 둡니다. 회수 방법(`RTRVLPLANDOC_RTRVLMTHD`)은 자주 비어 있습니다.
- `CRET_DTM`의 시간대는 문서로 확인하지 않았습니다. `published_at_text`에 원문을 그대로 둡니다.
- 식약처 회수 이미지 주소는 `http://`라서 저장하지 않습니다(https만 남김). 정리된 제품의 HACCP 이미지(`image_url`, 현재 256개 모두 `http://`)는 원문 그대로 두었고, 앱 CSP가 https만 허용하므로 화면에 쓰려면 별도 판단이 필요합니다.
- `load:subset`의 실제 Supabase 적재는 아직 돌려 보지 않았습니다. 실제 CSV 8,508행으로 `--dry-run` 검사, 001·002 마이그레이션 적용·재실행, 같은 행을 SQL로 두 번 넣고 이전 회차 삭제까지는 로컬 PostgreSQL 16에서 확인했습니다.
- HACCP 알레르기 표시(`label_text`, 147개 제품)는 원문입니다. 앱에서 알레르기 판정에 쓰려면 파싱·검증을 먼저 해야 합니다.
