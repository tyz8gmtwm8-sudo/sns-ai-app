# 動画編集機能 実装指示書（Claude Code 向け）

SNS運用アプリ（Next.js + Supabase + Vercel）に「素材クリップをアップすると、構成案どおりのリール動画が完成する」機能を追加する。
動画処理は重いので Vercel では行わず、このフォルダの **動画編集ワーカー（Python / ffmpeg）を Cloud Run に置いて** 呼び出す。

## 全体の流れ

```
[Next.js 画面] 素材を選ぶ・セクション（外観/店内/料理）を付ける・テロップ確認
   │ 1. video_jobs に行を作成（spec = 構成・テロップ・店舗情報・クリップ一覧）
   │ 2. Storage raw-clips/<job_id>/ に素材をアップロード
   │ 3. POST /api/video-jobs/<job_id>
   ▼
[Vercel API Route] 本人のジョブか確認 → Cloud Run /render を呼ぶ（202ですぐ返る）
   ▼
[Cloud Run ワーカー] 解析 → カット → 手ブレ補正 → 顔モザイク → 結合 → テロップ・保存シート合成
   │ outputs/<job_id>.mp4 にアップロード、video_jobs.status = done
   ▼
[Next.js 画面] Realtime で done を受け取り、署名付きURLでプレビュー・ダウンロード
```

## フォルダ構成

| パス | 内容 |
|---|---|
| `main.py` | Cloud Run の入口（FastAPI）。`POST /render`、`GET /health` |
| `pipeline/spec.py` | 編集指示（spec）の形式。**まずここを読む** |
| `pipeline/analyze.py` | 長さ・手ブレ量の計測、ブレの少ない区間選び、Claude による自動シーン分類 |
| `pipeline/faces.py` | 顔検出（OpenCV YuNet）＋追跡モザイク |
| `pipeline/overlays.py` | テロップ・保存シートの画像生成（明朝体・白文字・ぼかし影） |
| `pipeline/render.py` | 構成決定〜書き出しの本体 |
| `pipeline/cli.py` | ローカル実行用 |
| `examples/hatena_spec.json` | HATENA リールの指示（動作確認済みの例） |
| `supabase/migration.sql` | テーブル・バケット・RLS |
| `nextjs-example/` | アプリ側に組み込むコード例（API Route とクライアント関数） |

## 実装タスク（この順で進める）

### 1. Supabase
- `supabase/migration.sql` を SQL Editor で実行する。
- 既存アプリの認証（auth.users）をそのまま使う。

### 2. ワーカーを Cloud Run にデプロイ
```bash
gcloud run deploy video-worker --source . --region asia-northeast1 \
  --memory 2Gi --cpu 2 --timeout 900 --concurrency 1 \
  --min-instances 0 --max-instances 2 --no-cpu-throttling \
  --allow-unauthenticated \
  --set-env-vars SUPABASE_URL=...,WORKER_SECRET=...,CLAUDE_MODEL=claude-sonnet-5-5 \
  --set-secrets SUPABASE_SERVICE_ROLE_KEY=...,ANTHROPIC_API_KEY=...
```
- `--no-cpu-throttling` が必須（202を返した後もバックグラウンドで処理を続けるため）。
- 認証は `WORKER_SECRET` の Bearer トークンで行う（URL を知られても叩けない）。
- `ANTHROPIC_API_KEY` を入れない場合、AI自動分類は動かない。その場合は画面でクリップごとにセクションを選んでもらう。

### 3. Next.js（Vercel）
- `nextjs-example/app/api/video-jobs/[id]/route.ts` と `nextjs-example/lib/videoJob.ts` をアプリに取り込む。
- Vercel の環境変数を追加：`VIDEO_WORKER_URL`（Cloud Run の URL）、`VIDEO_WORKER_SECRET`、`SUPABASE_SERVICE_ROLE_KEY`。
- 既存の Supabase クライアント作成方法（@supabase/ssr 等）に合わせて書き換えてよい。

### 4. 画面（既存の「構成案・テロップ案」機能とつなぐ）
- 既存の構成案生成の出力を `VideoSpec.sections`（key / telop / style）に変換する。最初のセクションは `style: "title"`（小さい一言＋大きいタイトル）。
- 店舗情報の自動取得機能の結果を `save_sheet.rows`（[ラベル, 値] の配列。住所・アクセス・営業時間・定休日・予算）に入れる。
- 素材選択UI：複数動画を選択 → サムネイル一覧 → 各クリップにセクション（外観/店内/料理/おまかせ）を付けられる。「おまかせ」は section を空にして送る（AI が分類）。
- 送信後は `watchVideoJob` で進捗表示（queued → processing → done / error）。done で `GET /api/video-jobs/<id>` の `url` を video タグで再生、ダウンロードボタンを出す。
- 投稿は人間が行う方針なので、アプリからの自動投稿は作らない。

### 5. 確認
- ローカル：`pip install -r requirements.txt` → `python -m pipeline.cli examples/hatena_spec.json <素材フォルダ> out.mp4`
  （顔モデルとフォントは Dockerfile と同じものを置くか、`docker build` してコンテナ内で実行）
- 本番：アプリから実素材で1本作り、①テロップの位置と改行 ②顔モザイクの漏れ ③保存シートの文字はみ出し を目で確認する。

## 編集ルール（今回のHATENAリールで決めたもの）
- 縦 1080×1920 / 30fps、1カット約1.7秒、1セクション最大3カット、合計15〜20秒。
- 各クリップは「手ブレが最も少ない区間」を自動で選ぶ。ブレが基準値（`SHAKE_STABILIZE`）を超える区間には手ブレ補正（vidstab）をかける。
- 顔モザイクは全カットで自動検出。検出が一瞬途切れても10フレームはモザイクを残す。
- 外観セクションでは乾杯シーンを最後に置く。
- 最後は保存シート：残った素材（外観/店内）を暗くぼかした背景に、店舗情報カード＋「保存して行ってみてね！」。
- BGMは入れない（無音トラック付き）。Instagram アプリで音源を付ける。

## 注意・未確認事項
- 顔検出（YuNet モデル）は開発環境でモデルを取得できず、**実モデルでの検出は未テスト**。追跡・モザイク処理は動作確認済み。デプロイ後に人が映る素材で必ず確認する。2026-12 に誤判定（料理・ボトル・貼り紙）が多かったため、信頼度 0.75・目鼻口の形の確認・2回以上の検出に変更。見逃しが多ければ環境変数 `FACE_SCORE`（標準0.75）を下げる。比較は `scripts/face_test.py`。
- 4コア・メモリ4GBで、9クリップ・顔モザイクありで約70秒（ダミー素材で計測）。カットは `RENDER_WORKERS` 本ずつ並行して作る。同時に受け付けるジョブは1本ずつ（`MAX_PARALLEL`）。
- 2GBではメモリ不足で落ちた（Cloud Run は作業ファイルもメモリを使う）。動作確認は `scripts/smoke_test.py` をイメージ内で実行する。
- iPhone の HEVC(.mov) はそのまま読める。ファイル名は `videoJob.ts` で連番に置き換えている（日本語名対策）。
