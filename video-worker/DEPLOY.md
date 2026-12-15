# 動画編集ワーカーを動かすまでの手順（初めての人向け）

アプリ（Vercel）から動画を作るには、次の3つの準備が必要です。上から順に1つずつ進めてください。

1. Supabase にテーブルと保存場所を作る
2. Google Cloud（Cloud Run）にワーカーをデプロイ（公開）する
3. Vercel に、ワーカーの場所と合言葉を設定する

> 画面の名前やボタンの位置は、2026年8月31日時点のものを前提にしています。変わっている場合は、近い名前のメニューを探してください。

---

## 1. Supabase の準備

1. ブラウザで Supabase のダッシュボードを開き、このアプリのプロジェクトを選びます。
2. 左のメニューから「SQL Editor」を開きます。
3. `supabase/migrations/0010_video_jobs.sql` の中身をすべてコピーして貼り付け、「Run」を押します。
4. 「Success」と表示されれば完了です。左メニューの「Storage」に `raw-clips` と `outputs` が増えていることも確認してください。

---

## 2. Cloud Run にワーカーをデプロイする

**Cloud Run** は、Google が提供する「作ったプログラムをネット上で動かしてくれるサービス」です。
動画の編集はとても重いので、Vercel ではなくここで動かします。使った分だけ料金がかかります（無料枠もあります。最新の料金は Google Cloud の公式ページで確認してください）。

### 2-1. Google Cloud に登録する（ブラウザ）

1. https://console.cloud.google.com を開き、Google アカウントでログインします。
2. 初めての場合は、利用規約に同意し、「お支払い情報（クレジットカード）」を登録します。Cloud Run を使うには必須です。
3. 画面上部のプロジェクト選択から「新しいプロジェクト」を押し、名前（例：`sns-video-worker`）を付けて作成します。
4. 作ったプロジェクトの **プロジェクトID**（名前の下に出る英数字）をメモしておきます。

### 2-2. gcloud（Google Cloud をターミナルから操作する道具）を入れる

ターミナルで、次のコマンドを1つずつ実行します（どのフォルダで実行しても大丈夫です）。

Google 公式のインストーラーで gcloud を入れます（Apple シリコンの Mac の場合。ホームフォルダに入ります）：

```bash
cd ~ && curl -O https://dl.google.com/dl/cloudsdk/channels/rapid/downloads/google-cloud-cli-darwin-arm.tar.gz && tar -xzf google-cloud-cli-darwin-arm.tar.gz && ./google-cloud-sdk/install.sh
```

新しいターミナルを開くと `gcloud` コマンドが使えるようになります。

Google アカウントでログインします（ブラウザが開きます）：

```bash
gcloud auth login
```

使うプロジェクトを選びます（`プロジェクトID` は 2-1 でメモしたものに置き換え）：

```bash
gcloud config set project プロジェクトID
```

必要な機能（API）を有効にします：

```bash
gcloud services enable run.googleapis.com cloudbuild.googleapis.com artifactregistry.googleapis.com secretmanager.googleapis.com
```

### 2-3. 秘密の値を Secret Manager（パスワード金庫）に入れる

ワーカーとアプリが使う「合言葉」を作り、金庫に入れます。同じ値を `.env.local` の `VIDEO_WORKER_SECRET` にも書いておきます（あとで Vercel にも入れます）：

```bash
openssl rand -hex 32
```

表示された値を使って（入力待ちになったら貼り付けて Enter → Control + D）：

```bash
gcloud secrets create worker-secret --data-file=-
```

Supabase の管理者キーを金庫に入れます。`.env.local` の `SUPABASE_SECRET_KEY` と同じ値を使います。
次のコマンドを実行すると入力待ちになるので、値を貼り付けて Enter を押し、続けて Control + D を押します：

```bash
gcloud secrets create supabase-secret-key --data-file=-
```

Cloud Run がこの金庫を読めるように許可します（`プロジェクト番号` は Google Cloud のトップ画面の「プロジェクト番号」に置き換え）：

```bash
gcloud secrets add-iam-policy-binding supabase-secret-key --member=serviceAccount:プロジェクト番号-compute@developer.gserviceaccount.com --role=roles/secretmanager.secretAccessor
gcloud secrets add-iam-policy-binding worker-secret --member=serviceAccount:プロジェクト番号-compute@developer.gserviceaccount.com --role=roles/secretmanager.secretAccessor
```

### 2-4. デプロイする

このリポジトリの `video-worker` フォルダに移動します：

```bash
cd ~/sns運用AI/video-worker
```

デプロイします。`https://xxxx.supabase.co` は `.env.local` の `NEXT_PUBLIC_SUPABASE_URL` の値に置き換えてください。
初回は 5〜10分ほどかかります。途中で「リポジトリを作りますか？」などと聞かれたら `Y` を入力します。

```bash
gcloud run deploy video-worker --source . --region asia-northeast1 --memory 4Gi --cpu 4 --timeout 900 --concurrency 1 --min-instances 0 --max-instances 2 --no-cpu-throttling --allow-unauthenticated --set-env-vars SUPABASE_URL=https://xxxx.supabase.co --set-secrets SUPABASE_SERVICE_ROLE_KEY=supabase-secret-key:latest,WORKER_SECRET=worker-secret:latest
```

- `--no-cpu-throttling` は必須です（「受け付けました」と返事をした後も、裏で編集を続けるため）。
- `--allow-unauthenticated` でURLは誰でも開けますが、合言葉（WORKER_SECRET）が無いと編集は始められません。

最後に `Service URL: https://video-worker-xxxxx.a.run.app` のように表示されます。この URL をメモします。

動いているか確認します（`{"ok":true}` と出れば成功）：

```bash
curl https://video-worker-xxxxx.a.run.app/health
```

---

## 3. Vercel の設定

1. Vercel のダッシュボードでこのアプリのプロジェクトを開き、「Settings」→「Environment Variables」を開きます。
2. 次の2つを追加します。
   - `VIDEO_WORKER_URL`：2-4 でメモした Service URL
   - `VIDEO_WORKER_SECRET`：2-3 で作った合言葉（ワーカーの WORKER_SECRET と同じ値）
3. 追加したら、もう一度デプロイ（Redeploy）します。

手元（`npm run dev`）で試す場合は、`.env.local` にも同じ2行を書き足します。

---

## 4. 動作確認

1. アプリでリールの企画を開き、「🎬 動画編集」タブを開きます。
2. 素材の動画を選び、それぞれ「どの場面か」を選んで「🎬 動画を作る」を押します。
3. 1〜3分ほど待つと動画が表示されます。次の3点を目で確認してください。
   - テロップの位置と改行
   - 顔モザイクの漏れ（顔検出は実際の人物の素材でまだ試されていません。見逃しが多ければ、Cloud Run の環境変数 `FACE_SCORE`（標準 0.75）を下げます）
   - 最後の店舗情報カードの文字のはみ出し

うまくいかないときは、Google Cloud の「Cloud Run」→「video-worker」→「ログ」でエラー内容を確認できます。

---

## あとで：AI による素材の自動分類を使う

今は素材ごとに「どの場面か」を手で選びます。Claude の API キーを用意すると「おまかせ（AIが分類）」を出せます。

1. Anthropic のキーを金庫に入れる（2-3 と同じ要領）：`gcloud secrets create anthropic-api-key --data-file=-`
2. 再デプロイ時に `--set-secrets` に `,ANTHROPIC_API_KEY=anthropic-api-key:latest` を足し、`--set-env-vars` に `,CLAUDE_MODEL=claude-sonnet-5-5` を足す
3. Vercel の環境変数に `VIDEO_AI_CLASSIFY=1` を追加する

⚠️ 注意：今の AI 分類は「外観 / 店内 / 料理」に分ける作りですが、アプリ側は「構成案の何行目か（cut1, cut2 …）」で素材を割り当てています。
AI 分類を使う前に、`pipeline/analyze.py` の分類を「構成案の場面の説明から選ぶ」形に直す作業が必要です。
