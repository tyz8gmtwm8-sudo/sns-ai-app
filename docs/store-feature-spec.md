# 機能追加：店舗情報の自動取得と自動調査（ステータス管理つき）

## 背景
このアプリはグルメ系Instagram運用AIです。いまはキャプションに入れる店舗情報（住所、最寄駅から徒歩何分か、営業時間、お店のインスタアカウント、メニュー価格）を手作業で調べています。これを次のように自動化したいです。
- Google APIで取れる情報は自動で取得する
- お店のインスタと価格は、Web検索ができるAIがアプリの中で自動調査する
- 調査結果はキャプションに自動で入れ、自信度が低いものだけ「要確認」マークを付ける

## 進め方（重要）
1. まず既存のコード構成（DBスキーマ、キャプション生成の処理、認証、API routeの書き方）を読んでください
2. 実装計画を箇条書きで出して、私の承認を待ってください。承認するまでコードは変更しないでください
3. 既存のキャプション生成機能は壊さないでください

## 技術
Next.js（App Router） / Supabase / Vercel。既存のコードの書き方に合わせてください。

## 1. DB：storesテーブルを新しく作る（Supabaseのマイグレーションで）
- id (uuid, pk)
- name (text) 店名
- area_query (text) 入力した検索ワード（例：「カフェA 三宮」）
- google_place_id (text, unique)
- address (text)
- lat, lng (float8)
- opening_hours (jsonb) 曜日ごとの営業時間
- closed_days (text) 例：「火曜定休」
- website_url (text)
- nearest_station (text) 例：「三宮駅」
- walk_minutes (int)
- instagram_account (text) 例：「@cafe_a_kobe」 ← 自動調査で入る
- menu_prices (jsonb) 例：[{"label":"ランチ","price":"¥1,800〜"}] ← 自動調査で入る
- source_urls (jsonb) 調査で参照したURLの配列 ← 自動調査で入る
- confidence (jsonb) 例：{"instagram":"high","prices":"low"}
- research_error (text) 調査失敗時のエラー内容
- status (text) 'researching' | 'needs_review' | 'confirmed'
- researched_at (timestamptz)
- confirmed_at (timestamptz)
- created_at, updated_at

投稿データのテーブルに store_id（外部キー、空でもよい）を追加してください。
RLSは既存のポリシーの方針に合わせてください。

## 2. Google APIから自動取得する（サーバー側だけで処理）
環境変数：GOOGLE_MAPS_API_KEY（クライアントに絶対に出さないこと）
すべてのリクエストで languageCode=ja、regionCode=JP を指定してください。

(a) 店舗を検索：Places API (New) の Text Search
  POST https://places.googleapis.com/v1/places:searchText
  X-Goog-FieldMaskで id, displayName, formattedAddress, location, regularOpeningHours, websiteUri だけを指定
  候補が複数あるときは、UIで選ばせてください

(b) 最寄駅を探す：Places API (New) の Nearby Search
  POST https://places.googleapis.com/v1/places:searchNearby
  includedTypes: ["train_station","subway_station"]、rankPreference: DISTANCE、半径1500m、最大3件

(c) 徒歩何分かを計算：Routes API
  POST https://routes.googleapis.com/directions/v2:computeRoutes
  travelMode: WALK、FieldMask: routes.duration,routes.distanceMeters
  候補の駅3件すべてで計算して、徒歩時間がいちばん短い駅を採用してください（分は切り上げ）

(d) 営業時間から定休日を作る（営業時間がない曜日を「◯曜定休」にする）

取得が終わったら status='researching' で保存し、続けて「3. 自動調査」を実行してください。
同じ google_place_id のお店がすでにあれば、新しく作らずにそのお店を使ってください。
APIエラーのときは、入力できた分だけ保存してエラーを表示してください。

## 3. インスタアカウントと価格の自動調査（外部からのAPIは作らない）
Google APIでの取得が終わったら、続けてサーバー側で自動調査を実行してください。
Vercelのタイムアウトに引っかからないよう、調査は画面の処理とは分けて、非同期で実行してください（既存の構成に合う方法を計画で提案してください）。

- Web検索ができるLLM APIを使う（Claude APIのweb searchツールなど）。どのAPIを使うかは環境変数で切り替えられるようにする（RESEARCH_PROVIDER、RESEARCH_API_KEY）
- 入力：店名、住所、website_url
- 調べる順番：
  1. website_url があれば、そのページからInstagramへのリンクとメニュー価格を探す
  2. 見つからなければWeb検索で探す（店名＋エリア＋instagram／メニュー）
- 出力はJSONに固定し、zodで検証する：
  { instagram_account, menu_prices:[{label,price}], source_urls:[...], confidence:{instagram:"high"|"low", prices:"high"|"low"} }
  - instagram_account：@ から始まる英数字・ピリオド・アンダーバー
  - menu_prices：配列で最大10件、label と price は文字列
  - source_urls：https のURL
- 自信度の基準：
  - instagram が high：公式サイトからリンクされている、またはプロフィールの住所・店名が一致する
  - prices が high：公式サイトかお店の公式SNSに載っている価格
  - それ以外は low。見つからなければ null（推測で埋めない）
- 保存のルール：
  - instagram も prices も high → status='confirmed'、confirmed_at=now() にして、キャプションに自動で反映する
  - どちらかが low か null → status='needs_review' にする。キャプションには入れるが、画面に「要確認」マークを表示する
  - どちらの場合も researched_at=now() を記録する
- 調査が失敗したら3回まで再試行し、それでもダメなら status='needs_review' にして research_error にエラー内容を保存する

## 4. 画面
(a) 店舗の登録画面：検索ワード入力 → 候補を選ぶ → 自動取得の結果を表示して保存（調査中は「調査中…」と表示）
(b) 店舗一覧：ステータスごとのタブ（調査中／要確認／確定）
(c) 要確認の詳細画面：
  - 調査で入った項目と自信度を表示し、source_urls を別タブで開けるリンクにする
  - 各項目を手で直せるようにする
  - 「確定」ボタン → status='confirmed'、confirmed_at=now()
  - 「再調査」ボタン → 調査結果を消して status='researching' にし、もう一度自動調査を実行する
(d) 投稿作成の画面でお店を選べるようにする。要確認のお店も選べるが、選んだときに「要確認」マークと、低い自信度の項目を表示する

## 5. キャプションへの反映
店舗情報のブロックは、AIに書かせずにテンプレート関数で作ってください。
AIが書くのは本文だけにして、店舗ブロックとつなげます。
テンプレート：

📍{name}（{instagram_account}）
🚃{nearest_station} 徒歩{walk_minutes}分
💰{menu_pricesを「・」でつないだもの}
⏰{営業時間の要約}／{closed_days}

空の項目はその行ごと省いてください。
ハッシュタグ機能は後で追加するので、キャプションの末尾にタグを入れられる余地を残しておいてください。

## 6. 完了の条件
- Supabaseのマイグレーションファイル
- テンプレート関数と、調査結果のJSON検証・自信度によるステータス判定のテスト
- .env.example に GOOGLE_MAPS_API_KEY、RESEARCH_PROVIDER、RESEARCH_API_KEY を追加
- 実際の店名1件で、登録 → 自動取得 → 自動調査 → キャプション生成、が通ることを確認し、結果（保存された店舗データと生成されたキャプション）を見せてください
