// 自動調査の結果（AIが返すJSON）の検証と、自信度によるステータスの判定
// zod：データが決めた形になっているかを確かめるライブラリ。形が違えばエラーにする
import { z } from "zod";
import type { StoreStatus } from "@/lib/types";

// https で、ドメイン名（example.com など）があるURLだけ
const httpsUrl = z.url({ protocol: /^https$/, hostname: z.regexes.domain, error: "source_urls は https のURLにしてください" });

const level = z.enum(["high", "low"]).nullable();

/** AIに返させるJSONの形 */
export const researchResultSchema = z.object({
  // @ から始まる英数字・ピリオド・アンダーバー（Instagramのユーザー名は30文字まで）
  instagram_account: z
    .string()
    .regex(/^@[A-Za-z0-9._]{1,30}$/, "instagram_account は @ から始まる英数字・ピリオド・アンダーバーにしてください")
    .nullable(),
  menu_prices: z
    .array(z.object({ label: z.string().trim().min(1), price: z.string().trim().min(1) }))
    .max(10, "menu_prices は最大10件です")
    .nullable(),
  source_urls: z.array(httpsUrl),
  confidence: z.object({ instagram: level, prices: level }),
});

export type ResearchResult = z.infer<typeof researchResultSchema>;

/**
 * AIの返事（文章）からJSONを取り出して検証する
 * - ```json ～ ``` で囲まれていても読めるようにする
 * - 見つからない項目は null にそろえる（推測で埋めない）
 * 形が違うときはエラーを投げる（呼び出し側で再試行する）
 */
export function parseResearchResult(text: string): ResearchResult {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("調査結果にJSONが見つかりませんでした");

  let raw: unknown;
  try {
    raw = JSON.parse(text.slice(start, end + 1));
  } catch {
    throw new Error("調査結果のJSONを読み取れませんでした");
  }

  // 出典URLは、条件に合わないもの（http:// など）だけ先に取り除く（1つのURLのせいで全体を失敗にしないため）
  if (raw && typeof raw === "object" && Array.isArray((raw as { source_urls?: unknown }).source_urls)) {
    const r = raw as { source_urls: unknown[] };
    r.source_urls = r.source_urls.filter((u) => httpsUrl.safeParse(u).success);
  }

  const parsed = researchResultSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error(`調査結果の形が正しくありません: ${parsed.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).join(" / ")}`);
  }
  return normalize(parsed.data);
}

/** 見つからなかった項目の自信度は null にする（値がないのに high になることを防ぐ） */
function normalize(r: ResearchResult): ResearchResult {
  const prices = r.menu_prices?.length ? r.menu_prices : null;
  return {
    ...r,
    menu_prices: prices,
    source_urls: [...new Set(r.source_urls)],
    confidence: {
      instagram: r.instagram_account ? r.confidence.instagram : null,
      prices: prices ? r.confidence.prices : null,
    },
  };
}

/**
 * 自信度からステータスを決める
 * - instagram も prices も high → confirmed（確定）
 * - どちらかが low か null → needs_review（要確認）
 */
export function decideStatus(confidence: ResearchResult["confidence"]): Exclude<StoreStatus, "researching"> {
  return confidence.instagram === "high" && confidence.prices === "high" ? "confirmed" : "needs_review";
}

/** 自信度が低い（または見つからなかった）項目の名前。画面の「要確認」表示に使う */
export function lowConfidenceItems(confidence: ResearchResult["confidence"] | null | undefined): string[] {
  if (!confidence) return ["インスタ", "メニュー価格"];
  const items: string[] = [];
  if (confidence.instagram !== "high") items.push("インスタ");
  if (confidence.prices !== "high") items.push("メニュー価格");
  return items;
}
