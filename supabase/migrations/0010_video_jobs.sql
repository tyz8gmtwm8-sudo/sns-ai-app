-- =============================================================
-- 動画編集ジョブ（素材クリップ → 構成案どおりのリール動画を作る）
-- 実際の編集は Cloud Run の動画編集ワーカー（video-worker フォルダ）が行う。
-- SQL Editor に貼り付けて実行してください。
-- =============================================================

create table if not exists public.video_jobs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  account_id uuid not null references public.accounts(id) on delete cascade, -- どのアカウントの動画か
  plan_id uuid references public.plans(id) on delete set null,               -- どの企画の動画か
  status text not null default 'queued'
    check (status in ('queued','processing','done','error')),
  spec jsonb not null,            -- 構成・テロップ・店舗情報・クリップ一覧（video-worker/pipeline/spec.py 参照）
  output_path text,               -- outputs バケット内のパス
  result jsonb,                   -- 使ったクリップ・長さなど
  error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists video_jobs_plan_id_idx on public.video_jobs (plan_id);

-- 更新したら updated_at を自動で今の時刻にする
create or replace function public.touch_updated_at() returns trigger language plpgsql as $$
begin new.updated_at = now(); return new; end $$;
drop trigger if exists video_jobs_touch on public.video_jobs;
create trigger video_jobs_touch before update on public.video_jobs
  for each row execute function public.touch_updated_at();

-- 自分のジョブだけ見られる・作れる（更新はワーカー＝管理者キーだけが行う）
alter table public.video_jobs enable row level security;
drop policy if exists "own jobs select" on public.video_jobs;
create policy "own jobs select" on public.video_jobs for select using (auth.uid() = user_id);
drop policy if exists "own jobs insert" on public.video_jobs;
create policy "own jobs insert" on public.video_jobs for insert with check (
  auth.uid() = user_id
  and exists (select 1 from public.accounts a where a.id = account_id and a.user_id = auth.uid())
);

-- 進捗（処理中 → 完成）を画面にすぐ反映するため、Realtime（変更の通知）を有効にする
do $$ begin
  alter publication supabase_realtime add table public.video_jobs;
exception when duplicate_object then null;
end $$;

-- Storage バケット（どちらも非公開）
--   raw-clips: アップロードした素材（完成後にワーカーが消す）
--   outputs:   完成した動画（署名付きURLで渡す）
insert into storage.buckets (id, name, public) values ('raw-clips','raw-clips', false)
  on conflict do nothing;
insert into storage.buckets (id, name, public) values ('outputs','outputs', false)
  on conflict do nothing;

-- raw-clips/<job_id>/<ファイル名> に、そのジョブを作った本人だけアップロードできる
drop policy if exists "upload own raw clips" on storage.objects;
create policy "upload own raw clips" on storage.objects for insert to authenticated
  with check (
    bucket_id = 'raw-clips'
    and exists (select 1 from public.video_jobs j
                where j.id::text = (storage.foldername(name))[1] and j.user_id = auth.uid())
  );
-- 完成動画は署名付きURLで渡すので、outputs への直接ポリシーは不要
