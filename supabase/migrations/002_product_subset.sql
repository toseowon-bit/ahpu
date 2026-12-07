-- 002_product_subset.sql
-- 정리된 영유아·어린이 제품(약 8,500개)을 products에 담기 위한 확장.
-- 원본(식약처 C002/C006 약 168만 행, HACCP)은 로컬에 두고, 로컬에서 만든
-- product.csv / product_category.csv만 scripts/load-product-subset.js로 넣는다.
-- 구분: source = 'ahpu:subset', source_record_id = dedupe_key(SHA-1 40자).
-- 001 다음에 실행한다. 다시 실행해도 오류가 나지 않는다.

alter table public.products
  add column if not exists origin_source text,                         -- 원 출처: C002 | C006 | HACCP
  add column if not exists basis text,                                 -- 공식유형 | 키워드 | 공식유형+키워드
  add column if not exists official_category_ids smallint[] not null default '{}',
  add column if not exists keyword_category_ids smallint[] not null default '{}',
  add column if not exists mvp_basic boolean not null default false,   -- 원재료·보고번호·제품명·업체명 모두 있음
  add column if not exists haccp_linked boolean not null default false,
  add column if not exists haccp_match text,                           -- HACCP 연결 근거
  add column if not exists haccp_report_no text,
  add column if not exists allergy_kind text,                          -- 있음 | 없음 | null(정보 없음)
  add column if not exists barcodes text[] not null default '{}',      -- 쉼표로 나뉜 원문을 배열로
  add column if not exists barcode_checksum boolean not null default false,
  add column if not exists nutrient text,
  add column if not exists capacity text,
  add column if not exists image_url text,
  add column if not exists seller text,
  add column if not exists dataset_version text;                       -- 적재 회차. 이전 회차 행 정리에 쓴다

comment on column public.products.allergy_kind is 'HACCP 표시 원문 기준. label_text에 원문이 있다. 앱에서 쓰기 전 파싱·검증이 필요하며 null은 무함유가 아니다.';
comment on column public.products.dataset_version is 'ahpu:subset 행의 적재 회차. 최신 회차에 없는 행은 적재 스크립트가 지운다.';

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'products_allergy_kind_check') then
    alter table public.products add constraint products_allergy_kind_check
      check (allergy_kind is null or allergy_kind in ('있음', '없음'));
  end if;
end $$;

create index if not exists products_official_category_idx on public.products using gin (official_category_ids);
create index if not exists products_keyword_category_idx on public.products using gin (keyword_category_ids);
create index if not exists products_barcodes_idx on public.products using gin (barcodes);
create index if not exists products_dataset_version_idx on public.products (source, dataset_version);

-- 분류 이름표(1~10). product_category.csv에서 채운다.
create table if not exists public.product_categories (
  id smallint primary key,
  name text not null
);

-- 데이터셋 적재 기록. 한 데이터셋당 한 줄.
create table if not exists public.dataset_meta (
  id text primary key,                     -- 예: product_subset
  version text not null,
  built_at timestamptz not null default now(),
  product_count integer not null,
  note text not null default ''
);

alter table public.product_categories enable row level security;
alter table public.dataset_meta enable row level security;
revoke all on table public.product_categories from anon, authenticated;
revoke all on table public.dataset_meta from anon, authenticated;
