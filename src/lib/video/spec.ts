// 動画編集ワーカー（video-worker）に渡す「編集の指示（spec）」を組み立てる関数
// 形は video-worker/pipeline/spec.py と同じ。
//
// 考え方：企画の「リール構成案」の1行（1カット）＝ 動画の1区切り（セクション）
//   - 各セクションのテロップは、構成案のテロップを上から順番に使う
//   - 素材の動画は、画面で「どの行の場面か」を選んでもらう
//   - 最後に、お店の情報をまとめた「保存シート」を付ける
import type { Cut, Store } from "@/lib/types";
import { shortAddress } from "@/lib/stores/caption";
import { summarizeHours } from "@/lib/stores/hours";

/** 動画の1区切り。key は素材とひも付けるための名前（cut1, cut2, …） */
export type VideoSection = {
  key: string;
  label?: string;
  telop?: { sub?: string; main: string }; // main は \n で改行
  style?: "title" | "normal"; // title = 最初の大きいタイトル
};

export type SaveSheet = {
  telop?: string;
  title: string;
  subtitle?: string;
  rows: [string, string][]; // [ラベル, 値]
  note?: string;
  duration?: number;
};

export type VideoClip = { path: string; section?: string; duration?: number; mosaic?: boolean }; // mosaic: false でこの素材だけ顔モザイクなし

export type VideoSpec = {
  sections: VideoSection[];
  save_sheet?: SaveSheet;
  clips: VideoClip[];
  options?: { clip_seconds?: number; max_clips_per_section?: number; stabilize?: boolean; mosaic_faces?: boolean };
};

/** 保存シートの背景に使う素材を選ぶときの区分（ワーカーは "other" を背景候補にする） */
export const BACKGROUND_SECTION = "other";

/** 1区切りに入れられる素材の数（ワーカーの max_clips_per_section と同じ） */
export const MAX_CLIPS_PER_SECTION = 3;

/** Supabase 無料プランで1ファイルにアップロードできる上限（50MB） */
export const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;

/** 構成案から、動画の区切り（セクション）を作る。場面もテロップも空の行は使わない */
export function sectionsFromCuts(cuts: Cut[]): VideoSection[] {
  return cuts
    .filter((c) => c.scene.trim() || c.telop.trim())
    .map((c, i) => ({
      key: `cut${i + 1}`,
      label: c.scene.trim(),
      telop: c.telop.trim() ? { main: c.telop.trim() } : undefined,
      style: i === 0 ? "title" : "normal", // 最初の区切りは大きいタイトル
    }));
}

/**
 * 素材1本あたりの長さ（秒）。構成案の「開始〜終了」の秒数を、その区切りの素材の数で分ける。
 * 秒数が入っていなければ undefined（ワーカーの標準 1.7秒になる）。
 */
export function clipSeconds(cut: Cut | undefined, clipCount: number): number | undefined {
  if (!cut || clipCount <= 0) return undefined;
  const length = cut.end - cut.start;
  if (!(length > 0)) return undefined;
  // 短すぎ・長すぎると見づらいので 0.8〜4秒に収める
  return Math.round(Math.min(4, Math.max(0.8, length / clipCount)) * 10) / 10;
}

/** お店の情報から、保存シート（動画の最後に出す店舗情報カード）の初期値を作る */
export function saveSheetFromStore(
  store: Pick<Store, "name" | "address" | "nearest_station" | "walk_minutes" | "opening_hours" | "closed_days"> | null,
  fallbackTitle: string,
): SaveSheet {
  const rows: [string, string][] = [];
  if (store) {
    const address = shortAddress(store.address);
    if (address) rows.push(["住所", address]);
    const station = store.nearest_station?.trim();
    if (station) rows.push(["アクセス", store.walk_minutes != null ? `${station}から徒歩${store.walk_minutes}分` : station]);
    const hours = summarizeHours(store.opening_hours);
    if (hours) rows.push(["営業時間", hours]);
    if (store.closed_days?.trim()) rows.push(["定休日", store.closed_days.trim()]);
  }
  return {
    telop: "保存して行ってみてね！",
    title: store?.name ?? fallbackTitle,
    rows,
    note: "※ 最新情報はお店のSNS・公式情報をご確認ください",
    duration: 3.6,
  };
}

/** 保存シートの行を、画面で編集しやすい「ラベル：値」の1行ずつの文字列にする */
export function rowsToText(rows: [string, string][]): string {
  return rows.map(([k, v]) => `${k}：${v}`).join("\n");
}

/** 「ラベル：値」の行を配列に戻す（「：」が無い行と空行は無視。最大6行＝カードに入る数） */
export function textToRows(text: string): [string, string][] {
  return text
    .split("\n")
    .map((line) => line.match(/^\s*(.+?)\s*[：:]\s*(.+?)\s*$/))
    .filter((m): m is RegExpMatchArray => !!m)
    .map((m) => [m[1], m[2]] as [string, string])
    .slice(0, 6);
}

/** アップロード用のファイル名（日本語名対策で「00.mov」のような連番にする） */
export function safeClipName(fileName: string, index: number): string {
  const ext = (fileName.includes(".") ? fileName.split(".").pop()! : "mov").toLowerCase();
  return `${String(index).padStart(2, "0")}.${ext}`;
}
