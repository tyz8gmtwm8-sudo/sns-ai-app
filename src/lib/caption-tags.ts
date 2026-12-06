// キャプションの最後に入れるハッシュタグ（最大5つ）を扱う関数
// キャプションの「最後の段落が #タグ だけでできている」とき、その段落をハッシュタグ行とみなす
// 例： "本文…\n\n保存してね\n\n#梅田ランチ #大阪グルメ" → 本文 と ["梅田ランチ", "大阪グルメ"] に分ける
import type { Hashtags } from "@/lib/types";

/** キャプションに入れられるハッシュタグの上限 */
export const CAPTION_TAG_LIMIT = 5;

/** AIが最初に選ぶ数（大規模2・中規模2・小規模1） */
export const DEFAULT_PICK = { large: 2, medium: 2, small: 1 } as const;

/** 「#」を外して前後の空白を取る */
const clean = (t: string) => t.trim().replace(/^#+/, "");

/** キャプションを「本文」と「最後のハッシュタグ行」に分ける */
export function splitCaptionTags(caption: string): { body: string; tags: string[] } {
  const text = (caption ?? "").trimEnd();
  // 空行（改行2つ以上）で段落に分け、最後の段落を調べる
  const paragraphs = text.split(/\n\s*\n/);
  const last = paragraphs[paragraphs.length - 1] ?? "";
  const words = last.trim().split(/\s+/).filter(Boolean);
  const isTagLine = words.length > 0 && words.every((w) => /^#\S+$/.test(w));
  if (!isTagLine) return { body: text, tags: [] };
  return { body: paragraphs.slice(0, -1).join("\n\n").trimEnd(), tags: words.map(clean) };
}

/** 本文の最後にハッシュタグ行をつける（タグが0個なら本文だけ） */
export function withCaptionTags(body: string, tags: string[]): string {
  const b = body.trimEnd();
  if (!tags.length) return b;
  const line = tags.map((t) => "#" + clean(t)).join(" ");
  return b ? `${b}\n\n${line}` : line;
}

/**
 * AIが選んだタグを確かめて、大2・中2・小1にそろえる
 * - 候補にないタグは使わない（AIの書き間違い対策）
 * - 足りないときは、候補の先頭から補う
 */
export function pickCaptionTags(candidates: Hashtags, picked?: Partial<Hashtags> | null): string[] {
  const result: string[] = [];
  for (const size of ["large", "medium", "small"] as const) {
    const list = (candidates[size] ?? []).map(clean);
    const chosen = (picked?.[size] ?? []).map(clean).filter((t) => list.includes(t));
    const merged = [...new Set([...chosen, ...list])].filter((t) => !result.includes(t));
    result.push(...merged.slice(0, DEFAULT_PICK[size]));
  }
  return result;
}
