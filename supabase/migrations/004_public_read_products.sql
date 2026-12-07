-- 004_public_read_products.sql
-- 앱 서버(Vercel)가 읽기 전용 publishable(anon) 키로 정리된 제품만 읽을 수 있게 한다.
-- * products: source = 'ahpu:subset' 행만 SELECT 허용(쓰기·삭제는 계속 막힘)
-- * product_categories: 분류 이름표 SELECT 허용
-- * 나머지 테이블(watchlists, alert_deliveries, safety_events 등)은 그대로 막아 둔다.
-- 모두 식품안전나라 공개 자료를 정리한 값이라 공개해도 되는 범위다. secret 키는 Vercel에 넣지 않는다.
-- 003 다음에 실행한다. 다시 실행해도 오류가 나지 않는다.

grant usage on schema public to anon;
grant select on table public.products, public.product_categories to anon;

drop policy if exists products_public_read on public.products;
create policy products_public_read on public.products
  for select to anon
  using (source = 'ahpu:subset');

drop policy if exists product_categories_public_read on public.product_categories;
create policy product_categories_public_read on public.product_categories
  for select to anon
  using (true);
