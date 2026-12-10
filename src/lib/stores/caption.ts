// キャプションに入れる「お店ブロック」を作るテンプレート関数
// お店の情報はAIに書かせず、ここで決まった形に組み立てる（グルメの「キャプションの型」の区切り線の囲みと同じ形）
//
// ──────────────────
// インスタ　{インスタ}
// 住所　{住所（〒と郵便番号は省く）}
// 交通　{最寄駅}から徒歩{分}分
// 営業時間　{営業時間の要約} ※{定休日}
// ──────────────────
//
// 分からない項目は【要確認】と書く（型と同じ）。メニュー価格はここには載せない
import type { Store } from "@/lib/types";
import { summarizeHours } from "./hours";
import { splitCaptionTags, withCaptionTags } from "@/lib/caption-tags";

type StoreForCaption = Pick<
  Store,
  "name" | "instagram_account" | "address" | "nearest_station" | "walk_minutes" | "opening_hours" | "closed_days"
>;

const LINE = "──────────────────";
const UNKNOWN = "【要確認】";

/** 「〒650-0004 兵庫県…」→「兵庫県…」（先頭の郵便番号を取る） */
export function shortAddress(address: string | null | undefined) {
  return (address ?? "").replace(/^\s*〒?\s*[0-9０-９]{3}[-－ー‐][0-9０-９]{4}\s*/, "").trim();
}

/** お店ブロック（区切り線で囲んだ複数行の文字列）を作る */
export function buildStoreBlock(store: StoreForCaption): string {
  const ig = store.instagram_account?.trim() || `@${UNKNOWN}`;
  const address = shortAddress(store.address) || UNKNOWN;

  const station = store.nearest_station?.trim();
  const access = station ? (store.walk_minutes != null ? `${station}から徒歩${store.walk_minutes}分` : station) : UNKNOWN;

  const hours = summarizeHours(store.opening_hours);
  const closed = store.closed_days?.trim();
  const time = hours && closed ? `${hours} ※${closed}` : hours || (closed ? `${UNKNOWN} ※${closed}` : UNKNOWN);

  return [LINE, `インスタ　${ig}`, `住所　${address}`, `交通　${access}`, `営業時間　${time}`, LINE].join("\n");
}

// 空行（改行2つ以上）で段落に分ける
const paragraphs = (text: string) => (text.trim() ? text.trim().split(/\n\s*\n/) : []);
// 区切り線（──）で始まる段落を、お店ブロックとみなす
const isStoreBlock = (p: string) => p.trimStart().startsWith("──");

/**
 * キャプションのお店ブロックを入れ替える（なければ追加する）
 * 並びは「本文 → お店ブロック → ハッシュタグ行」。ハッシュタグ行はそのまま残す。
 * - 本文の最後の「区切り線（──）で始まる段落」をお店ブロックとみなして入れ替える
 * - block が空なら、お店ブロックを取り除く
 */
export function putStoreBlock(caption: string, block: string): string {
  const { body, tags } = splitCaptionTags(caption ?? "");
  const parts = paragraphs(body);
  const last = parts.findLastIndex(isStoreBlock);
  if (last >= 0) parts.splice(last, 1);
  if (block.trim()) parts.push(block.trim());
  return withCaptionTags(parts.join("\n\n"), tags);
}

/**
 * AIが書いた本文から、お店の情報の囲み（区切り線──の段落）を取り除く
 * 先頭の「📍 店名｜エリア」の行と menu は、AIが型どおりに書くので残す
 */
export function stripStoreInfoFromBody(body: string): string {
  return paragraphs(body).filter((p) => !isStoreBlock(p)).join("\n\n");
}
