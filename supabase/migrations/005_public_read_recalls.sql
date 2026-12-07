-- 005_public_read_recalls.sql
-- 앱 서버(Vercel)가 읽기 전용 publishable(anon) 키로 회수·판매중지 정보를 읽을 수 있게 한다.
-- * safety_events: 식품안전나라 I0490 원문(source = 'mfds:I0490')만 SELECT 허용
-- * product_event_links: 확정(confirmed)·후보(candidate) 연결만 SELECT 허용(rejected는 숨김)
-- * 쓰기·삭제는 계속 막힌다. 적재는 scripts/sync-recalls.js가 secret 키로 한다.
-- 모두 식품안전나라가 공개한 회수 공고라 공개해도 되는 범위다.
-- 004 다음에 실행한다. 다시 실행해도 오류가 나지 않는다.

grant usage on schema public to anon;
grant select on table public.safety_events, public.product_event_links to anon;

drop policy if exists safety_events_public_read on public.safety_events;
create policy safety_events_public_read on public.safety_events
  for select to anon
  using (source = 'mfds:I0490');

drop policy if exists product_event_links_public_read on public.product_event_links;
create policy product_event_links_public_read on public.product_event_links
  for select to anon
  using (match_status in ('confirmed', 'candidate'));

-- 제품 상세에서 "이 제품의 회수 정보"를 찾을 때 쓴다(unique (product_id, event_id)가 있지만 명시해 둔다).
create index if not exists product_event_links_product_idx on public.product_event_links (product_id);
-- 회수 목록 최신순 정렬(CRET_DTM 원문은 'YYYY-MM-DD HH:MM:SS' 형식이라 문자열 정렬이 곧 시간순).
create index if not exists safety_events_published_idx on public.safety_events (source, published_at_text desc);
