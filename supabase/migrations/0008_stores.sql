-- =============================================================
-- お店（店舗情報）の自動取得と自動調査
-- 0001〜0007 を実行済みの状態で、SQL Editorに貼り付けて実行してください。
-- 今あるデータはそのまま残ります。
-- =============================================================

-- ---------- お店 ----------
-- Google APIで取れる情報（住所・営業時間・最寄駅など）と、
-- AIの自動調査で入る情報（インスタ・メニュー価格）をまとめて持つ
create table public.stores (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  account_id uuid not null references public.accounts(id) on delete cascade,
  name text not null,                          -- 店名
  area_query text,                             -- 入力した検索ワード（例：カフェA 三宮）
  google_place_id text not null,               -- Googleがお店ごとに付けている番号
  address text,
  lat float8,
  lng float8,
  opening_hours jsonb,                         -- 曜日ごとの営業時間 [{ "day": 0〜6（0=日曜）, "ranges": [{ "open": "11:00", "close": "15:00" }, …] }]
  closed_days text,                            -- 例：火曜定休
  website_url text,
  nearest_station text,                        -- 例：三宮駅
  walk_minutes int,
  instagram_account text,                      -- 例：@cafe_a_kobe（自動調査で入る）
  menu_prices jsonb,                           -- 例：[{ "label": "ランチ", "price": "¥1,800〜" }]（自動調査で入る）
  source_urls jsonb,                           -- 調査で参照したURLの配列（自動調査で入る）
  confidence jsonb,                            -- 例：{ "instagram": "high", "prices": "low" }
  research_error text,                         -- 調査に失敗したときのエラー内容
  status text not null default 'researching'
    check (status in ('researching', 'needs_review', 'confirmed')),
  researched_at timestamptz,
  confirmed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 同じアカウントで同じお店を二重に登録しない
-- （アプリ全体で1件にすると、他のユーザーや自分の別アカウントが同じお店を登録できなくなるため、アカウントごとにする）
create unique index stores_account_place_key on public.stores (account_id, google_place_id);
create index stores_account_status_idx on public.stores (account_id, status);

-- 更新したときに updated_at を自動で今の時刻にする
create or replace function public.set_updated_at() returns trigger
language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end $$;

create trigger stores_set_updated_at
  before update on public.stores
  for each row execute function public.set_updated_at();

-- ---------- RLS（本人のデータのみ。ほかのテーブルと同じ決まり） ----------
alter table public.stores enable row level security;
create policy "own rows" on public.stores
  for all using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create index on public.stores (user_id);

-- ---------- 企画にお店を結びつける ----------
-- キャプションは企画ごとに作るので、企画（plans）にお店のIDを持たせる。
-- お店を削除したら、企画からは外れるだけ（企画は消えない）
alter table public.plans
  add column if not exists store_id uuid references public.stores(id) on delete set null;
create index if not exists plans_store_id_idx on public.plans (store_id);
