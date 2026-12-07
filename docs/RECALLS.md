# 회수·판매중지(식품안전나라 I0490) 연결

어푸의 회수 화면과 제품 상세의 ‘회수·판매중지’ 칸은 식품안전나라 **회수·판매중지 정보(I0490)** 를 Supabase에 받아 둔 뒤 보여 줍니다.

```
식품안전나라 I0490 ──(scripts/sync-recalls.js, secret 키)──▶ Supabase safety_events
                                                          └▶ product_event_links (어푸 제품과 연결)
앱 서버(Vercel, publishable 키) ──읽기만──▶ /api/recalls, /api/products/<id>
```

## 제품 연결 규칙 (`src/db/recall-links.js`)

| 결과 | 조건 | 화면 |
| --- | --- | --- |
| 확정(confirmed) | 품목제조보고번호가 같고 업체 인허가번호가 다르지 않음, 또는 바코드(8자리 이상)가 같고 번호 충돌 없음 | 제품 상세 상단 경고 + ‘공고 있음’ |
| 후보(candidate) | 식별번호로 확인되지 않지만 제품명·업체명이 같음(공백·기호·(주) 등 무시) | ‘같은 제품인지 확인 필요’로 따로 표시. 경고는 띄우지 않음 |
| 연결 안 함 | 보고번호 또는 인허가번호가 둘 다 있는데 다름 | — |

- I0490에는 LOT 정보가 없습니다. 확정이어도 **제조일자·소비기한이 같은지는 포장지로 확인**하라고 안내합니다.
- 사람이 검토한 연결(`reviewed_at`이 있는 행)은 다시 계산하지 않습니다. 검토 안 된 연결 중 새 계산에 없는 것은 지웁니다.
- 목록에 없다고 안전하다는 뜻이 아니라고 모든 화면에 적습니다.

## 처음 한 번 설정

1. **식품안전나라 인증키 발급**: https://www.foodsafetykorea.go.kr/api/main.do 에서 로그인(회원가입) → ‘인증키 신청’ → 활용 목적 입력. 발급된 키는 마이페이지/인증키 확인 화면에서 봅니다. 키는 채팅·GitHub 코드에 붙여 넣지 마세요.
2. **내 컴퓨터 `.env`** 의 `MFDS_API_KEY=` 뒤에 키를 붙여 넣습니다(`SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`는 이미 있음).
3. **Supabase SQL Editor** 에서 `supabase/migrations/005_public_read_recalls.sql` 내용을 붙여 넣고 Run. (앱이 회수 정보를 읽을 수 있게 하는 권한. 쓰기는 계속 막힘)
4. 응답 확인(DB에 쓰지 않음): `npm run sync:recalls -- --dry-run`
5. 적재 + 제품 연결: `npm run sync:recalls`
   - 마지막 줄 `{"links":{... "confirmed":N, "candidate":M ...}}` 이 연결된 개수입니다.
6. ahpu.kr의 회수 탭과 제품 상세에서 확인합니다. Vercel 환경 변수는 바꿀 필요가 없습니다(인증키·secret 키를 Vercel에 넣지 않음).

## 매일 자동 갱신 (선택)

`.github/workflows/sync-recalls.yml`이 매일 06:00(한국 시간)에 `scripts/sync-recalls.js`를 실행합니다. GitHub 저장소 → Settings → Secrets and variables → Actions → New repository secret 에서 아래 세 개를 넣으면 켜집니다. 없으면 아무것도 하지 않고 넘어갑니다.

- `MFDS_API_KEY`
- `SUPABASE_URL`
- `SUPABASE_SERVICE_ROLE_KEY` (sb_secret_…)

Actions 탭 → ‘Sync MFDS recalls’ → Run workflow 로 바로 한 번 돌려 볼 수 있습니다. 식품안전나라가 해외(GitHub 서버) 접속을 막으면 이 작업이 실패합니다. 그때는 내 컴퓨터에서 `npm run sync:recalls`를 주기적으로 실행하세요.

## 다시 계산만 하고 싶을 때

제품 목록을 다시 올린 뒤(`npm run load:subset`) 연결만 새로 계산:

```sh
npm run sync:recalls -- --link-only
```
