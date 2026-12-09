// キャプションに入れる「お店ブロック」を作るテンプレート関数
// お店の情報はAIに書かせず、ここで決まった形に組み立てる（AIが書くのは本文だけ）
//
// 📍{店名}（{インスタ}）
// 🚃{最寄駅} 徒歩{分}分
// 💰{メニュー価格を「・」でつないだもの}
// ⏰{営業時間の要約}／{定休日}
//
// 空の項目は、その行ごと省く
import type { Store } from "@/lib/types";
import { summarizeHours } from "./hours";
import { splitCaptionTags, withCaptionTags } from "@/lib/caption-tags";

type StoreForCaption = Pick<
  Store,
  "name" | "instagram_account" | "nearest_station" | "walk_minutes" | "menu_prices" | "opening_hours" | "closed_days"
>;

/** お店ブロック（複数行の文字列）を作る。店名もなければ空文字 */
export function buildStoreBlock(store: StoreForCaption): string {
  const lines: string[] = [];

  const name = store.name?.trim();
  const ig = store.instagram_account?.trim();
  if (name) lines.push(ig ? `📍${name}（${ig}）` : `📍${name}`);
  else if (ig) lines.push(`📍${ig}`);

  const station = store.nearest_station?.trim();
  const walk = store.walk_minutes;
  if (station && walk != null) lines.push(`🚃${station} 徒歩${walk}分`);
  else if (station) lines.push(`🚃${station}`);

  const prices = (store.menu_prices ?? [])
    .map((m) => [m.label?.trim(), m.price?.trim()].filter(Boolean).join(" "))
    .filter(Boolean);
  if (prices.length) lines.push(`💰${prices.join("・")}`);

  const hours = [summarizeHours(store.opening_hours), store.closed_days?.trim()].filter(Boolean);
  if (hours.length) lines.push(`⏰${hours.join("／")}`);

  return lines.join("\n");
}

// 空行（改行2つ以上）で段落に分ける
const paragraphs = (text: string) => (text.trim() ? text.trim().split(/\n\s*\n/) : []);
const isStoreBlock = (p: string) => p.trimStart().startsWith("📍");

/**
 * キャプションのお店ブロックを入れ替える（なければ追加する）
 * 並びは「本文 → お店ブロック → ハッシュタグ行」。ハッシュタグ行はそのまま残す。
 * - 本文の最後の「📍で始まる段落」をお店ブロックとみなして入れ替える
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
 * AIが書いた本文から、お店の情報の部分（📍の行・区切り線の囲み）を取り除く
 * （お店を選んだときは「書かない」と指示しているが、念のため）
 */
export function stripStoreInfoFromBody(body: string): string {
  const parts = paragraphs(body).filter((p) => !isStoreBlock(p) && !p.trimStart().startsWith("──"));
  return parts.join("\n\n");
}
