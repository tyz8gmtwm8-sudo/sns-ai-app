-- =============================================================
-- 完成報告時の「20:00 自動投稿」（予約投稿）
-- 0001〜0006 を実行済みの状態で、SQL Editorに貼り付けて実行してください。
-- =============================================================

-- 企画に、自動投稿の予約状態を持たせる
alter table public.plans add column if not exists auto_post boolean not null default false;          -- 自動投稿が有効か
alter table public.plans add column if not exists scheduled_post_at timestamptz;                      -- 投稿予定日時（日本時間の20:00）
alter table public.plans add column if not exists post_attempts int not null default 0;               -- 投稿を試した回数（3回まで自動リトライ）
alter table public.plans add column if not exists post_error text;                                    -- 直近の投稿失敗理由

-- 完成報告に、投稿する完成メディア（動画・画像）の保存先パスを持たせる
-- ファイル本体はサムネと同じ Storage バケット（thumbnails）に保存し、ここにはパスだけを入れる
alter table public.completion_reports add column if not exists media_paths text[] not null default '{}';
