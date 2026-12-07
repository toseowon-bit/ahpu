-- 003_service_role_grants.sql
-- 새 Supabase 프로젝트는 SQL로 만든 테이블에 API 역할 권한을 자동으로 주지 않을 수 있다.
-- 그러면 service_role 키로도 "permission denied for table ..."(42501)가 난다.
-- 서버·적재 스크립트가 쓰는 service_role에만 권한을 준다. anon/authenticated는 계속 막는다.
grant usage on schema public to service_role;
grant select, insert, update, delete on table
  public.products,
  public.safety_events,
  public.product_event_links,
  public.watchlists,
  public.alert_deliveries,
  public.ingestion_checkpoints,
  public.product_categories,
  public.dataset_meta
to service_role;
