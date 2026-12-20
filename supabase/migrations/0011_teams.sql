-- =============================================================
-- チーム機能
-- 「本人のデータだけ見られる」から「同じチームのメンバーなら一緒に見られる」に変えます。
--
-- しくみ
--   - teams         : チーム（例：メイン、チーム2）
--   - team_members  : チームに入っている人（Googleのメールアドレスで登録）
--   - accounts.team_id : アカウント（グルメ用・旅行用など）がどのチームのものか
--   企画・投稿などのデータは、すべて「どのアカウントのものか」を持っているので、
--   アカウントのチームのメンバーなら読み書きできる、というルール（RLS）にします。
--
-- 0010_video_jobs.sql を実行済みの状態で、SQL Editorに貼り付けて実行してください。
-- 今あるデータは消えません（今のユーザーごとに1つずつチームを作って入れます）。
-- =============================================================

-- ---------- 1. テーブル ----------
create table if not exists public.teams (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  created_at timestamptz not null default now()
);

create table if not exists public.team_members (
  team_id uuid not null references public.teams(id) on delete cascade,
  email text not null check (email = lower(email)),  -- 小文字で保存する
  created_at timestamptz not null default now(),
  primary key (team_id, email)
);
create index if not exists team_members_email_idx on public.team_members (email);

alter table public.accounts add column if not exists team_id uuid references public.teams(id) on delete restrict;
create index if not exists accounts_team_id_idx on public.accounts (team_id);

-- ---------- 2. 判定用の関数 ----------
-- ログイン中の人が入っているチームのID一覧
-- volatile：アカウント作成と同時に新しいチームに入ったとき、その場で反映されるようにする
create or replace function public.my_team_ids()
returns setof uuid
language sql volatile security definer set search_path = ''
as $$
  select m.team_id from public.team_members m
  where m.email = lower(coalesce(auth.jwt() ->> 'email', ''))
$$;

-- ログイン中の人が、そのアカウントのデータを見てよいか
create or replace function public.can_access_account(aid uuid)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.accounts a
    where a.id = aid and a.team_id in (select public.my_team_ids())
  )
$$;

-- Storage用：フォルダ名（文字列）がアカウントIDで、そのアカウントを見てよいか
create or replace function public.can_access_account_folder(folder text)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select case
    when folder ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      then public.can_access_account(folder::uuid)
    else false
  end
$$;

-- ---------- 3. アカウントを作るとき、自動でチームに入れる ----------
-- 入っているチームがあれば、いちばん古いチームに入れる。
-- どのチームにも入っていなければ、その人だけのチームを新しく作る。
create or replace function public.assign_account_team()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  me text := lower(coalesce(auth.jwt() ->> 'email', ''));
begin
  if new.team_id is null then
    select m.team_id into new.team_id
    from public.team_members m join public.teams t on t.id = m.team_id
    where m.email = me
    order by t.created_at
    limit 1;
  end if;
  if new.team_id is null then
    insert into public.teams (name) values (coalesce(nullif(me, ''), '新しい') || ' のチーム')
      returning id into new.team_id;
    if me <> '' then
      insert into public.team_members (team_id, email) values (new.team_id, me);
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists accounts_assign_team on public.accounts;
create trigger accounts_assign_team
  before insert on public.accounts
  for each row execute function public.assign_account_team();

-- ---------- 4. 今あるアカウントを、持ち主ごとのチームに入れる ----------
do $$
declare
  r record;
  new_team uuid;
begin
  for r in
    select distinct a.user_id, lower(p.email) as email
    from public.accounts a join public.profiles p on p.id = a.user_id
    where a.team_id is null
  loop
    insert into public.teams (name) values ('メイン') returning id into new_team;
    insert into public.team_members (team_id, email) values (new_team, r.email)
      on conflict do nothing;
    update public.accounts set team_id = new_team
      where user_id = r.user_id and team_id is null;
  end loop;
end $$;

alter table public.accounts alter column team_id set not null;

-- ---------- 5. 読み書きのルール（RLS）を付け替える ----------
alter table public.teams enable row level security;
alter table public.team_members enable row level security;

drop policy if exists "my teams" on public.teams;
create policy "my teams" on public.teams
  for select using (id in (select public.my_team_ids()));

drop policy if exists "my team members" on public.team_members;
create policy "my team members" on public.team_members
  for select using (team_id in (select public.my_team_ids()));

-- アカウント：チームのメンバーなら読み書きできる
drop policy if exists "own rows" on public.accounts;
drop policy if exists "team rows" on public.accounts;
create policy "team rows" on public.accounts
  for all using (team_id in (select public.my_team_ids()))
  with check (team_id in (select public.my_team_ids()));

-- account_id を持つテーブル：そのアカウントを見てよい人なら読み書きできる
do $$
declare t text;
begin
  foreach t in array array[
    'hearing_messages', 'competitors', 'research_memos', 'plans', 'posts',
    'reports', 'tasks', 'notifications', 'ig_connections',
    'competitor_snapshots', 'job_runs', 'ideas', 'stores'
  ] loop
    execute format('drop policy if exists "own rows" on public.%I', t);
    execute format('drop policy if exists "team rows" on public.%I', t);
    execute format(
      'create policy "team rows" on public.%I for all
         using (public.can_access_account(account_id))
         with check (public.can_access_account(account_id))', t);
  end loop;
end $$;

-- 企画（plans）にひもづくテーブル
do $$
declare t text;
begin
  foreach t in array array['materials', 'completion_reports'] loop
    execute format('drop policy if exists "own rows" on public.%I', t);
    execute format('drop policy if exists "team rows" on public.%I', t);
    execute format(
      'create policy "team rows" on public.%I for all
         using (exists (select 1 from public.plans p
                        where p.id = plan_id and public.can_access_account(p.account_id)))
         with check (exists (select 1 from public.plans p
                        where p.id = plan_id and public.can_access_account(p.account_id)))', t);
  end loop;
end $$;

-- 投稿（posts）にひもづくテーブル
drop policy if exists "own rows" on public.insights;
drop policy if exists "team rows" on public.insights;
create policy "team rows" on public.insights for all
  using (exists (select 1 from public.posts p
                 where p.id = post_id and public.can_access_account(p.account_id)))
  with check (exists (select 1 from public.posts p
                 where p.id = post_id and public.can_access_account(p.account_id)));

-- 動画編集ジョブ
drop policy if exists "own jobs select" on public.video_jobs;
drop policy if exists "own jobs insert" on public.video_jobs;
drop policy if exists "team jobs select" on public.video_jobs;
drop policy if exists "team jobs insert" on public.video_jobs;
create policy "team jobs select" on public.video_jobs
  for select using (public.can_access_account(account_id));
create policy "team jobs insert" on public.video_jobs
  for insert with check (auth.uid() = user_id and public.can_access_account(account_id));

-- ---------- 6. 画像・動画の保存場所（Storage） ----------
-- thumbnails：これまでは「ユーザーID/…」、これからは「アカウントID/…」に保存する。
-- 古いファイル（ユーザーIDのフォルダ）は、これまでどおり本人が使える。
drop policy if exists "own thumbnails" on storage.objects;
drop policy if exists "team thumbnails" on storage.objects;
create policy "team thumbnails" on storage.objects
  for all to authenticated
  using (
    bucket_id = 'thumbnails'
    and ((storage.foldername(name))[1] = (select auth.uid())::text
         or public.can_access_account_folder((storage.foldername(name))[1]))
  )
  with check (
    bucket_id = 'thumbnails'
    and ((storage.foldername(name))[1] = (select auth.uid())::text
         or public.can_access_account_folder((storage.foldername(name))[1]))
  );

-- raw-clips：ジョブのアカウントを見てよい人がアップロードできる
drop policy if exists "upload own raw clips" on storage.objects;
drop policy if exists "upload team raw clips" on storage.objects;
create policy "upload team raw clips" on storage.objects for insert to authenticated
  with check (
    bucket_id = 'raw-clips'
    and exists (select 1 from public.video_jobs j
                where j.id::text = (storage.foldername(name))[1]
                  and public.can_access_account(j.account_id))
  );
