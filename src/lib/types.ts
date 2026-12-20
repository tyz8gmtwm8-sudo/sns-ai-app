// DBのテーブルに対応する型（よく使うものだけ）

export type Policy = {
  target: string; // ターゲット
  region: string; // 地域
  purpose: string; // アカウントの目的
  worldview: string; // 世界観・トーン
  followers: number | null; // 現在のフォロワー数
  post_frequency: string; // 投稿頻度
  competitors: string[]; // 競合アカウント（@なしのユーザー名）
  notes: string; // その他メモ
};

export type Account = {
  id: string;
  user_id: string; // 作った人
  team_id: string; // どのチームのアカウントか
  teams?: { name: string } | null; // チーム名（一覧を取るときに一緒に読み込む）
  name: string | null; // 切り替えメニューに表示する呼び名
  genres: string[];
  genre_other: string | null;
  policy: Policy | null;
  onboarded: boolean;
  ig_user_id: string | null;
  ig_username: string | null;
};

export type Plan = {
  id: string;
  batch_id: string;
  title: string;
  post_type: "reel" | "carousel" | "image";
  concept: string;
  reason: string | null;
  status: string;
  created_at: string;
  adopted_at: string | null;
  idea_ids?: string[]; // どのネタ帳のネタから作ったか
  store_id?: string | null; // どのお店の投稿か（お店を選んだときだけ）
  // 自動投稿（0007で追加。古いデータでは無いことがあるので任意）
  auto_post?: boolean;
  scheduled_post_at?: string | null; // 投稿予定日時
  post_attempts?: number; // 投稿を試した回数
  post_error?: string | null; // 直近の投稿失敗理由
};

export type Hashtags = { large: string[]; medium: string[]; small: string[] };
export type Bgm = { name: string; artist: string; source: "instagram" | "free"; reason: string };
export type Cut = { start: number; end: number; scene: string; shot: string; telop: string };

export type Materials = {
  id: string;
  plan_id: string;
  caption: string | null;
  hashtags: Hashtags | null;
  bgm: Bgm[] | null;
  reel_structure: Cut[] | null;
  shot_list: string[] | null;
  telops: string[] | null;
};

export type Review = { ok: boolean; summary: string; checklist: string[] };

export type Task = {
  id: string;
  plan_id: string | null;
  title: string;
  detail: string | null;
  link: string | null;
  status: "todo" | "done";
};

export type Analysis = {
  headline: string;
  good_points: string[];
  issues: string[];
  metrics_comment: string;
};

export type ChiefSummary = {
  improvements: string[];
  next_suggestions: string[];
  message: string;
};

// ---------- お店（店舗情報） ----------
/** 1日の営業時間帯（例：11:00〜15:00）。お昼と夜で分かれるお店は2つ以上になる */
export type TimeRange = { open: string; close: string };
/** 曜日ごとの営業時間（day: 0=日曜 〜 6=土曜）。ranges が空の曜日は定休日 */
export type OpeningDay = { day: number; ranges: TimeRange[] };
export type MenuPrice = { label: string; price: string };
export type ConfidenceLevel = "high" | "low" | null;
export type StoreConfidence = { instagram: ConfidenceLevel; prices: ConfidenceLevel };
export type StoreStatus = "researching" | "needs_review" | "confirmed";

export type Store = {
  id: string;
  account_id: string;
  name: string;
  area_query: string | null;
  google_place_id: string;
  address: string | null;
  lat: number | null;
  lng: number | null;
  opening_hours: OpeningDay[] | null;
  closed_days: string | null;
  website_url: string | null;
  nearest_station: string | null;
  walk_minutes: number | null;
  instagram_account: string | null;
  menu_prices: MenuPrice[] | null;
  source_urls: string[] | null;
  confidence: StoreConfidence | null;
  research_error: string | null;
  status: StoreStatus;
  researched_at: string | null;
  confirmed_at: string | null;
  created_at: string;
  updated_at: string;
};
