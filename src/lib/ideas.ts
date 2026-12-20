// ネタ帳：AIに渡すために、ネタの文章を読み込む
import type { SupabaseClient } from "@supabase/supabase-js";
import type { ImageInput } from "@/lib/gemini";

export type Idea = {
  id: string;
  title: string;
  memo: string;
  photo_paths: string[];
  store_id: string | null; // ネタを追加したときに選んだお店（任意）
  status: "unused" | "used" | "suggested"; // suggested = AIからの提案（まだネタ帳に追加していない）
  advice: string | null; // 分析をもとにしたAIのアドバイス
  advice_at: string | null;
  created_at: string;
};

/**
 * 選ばれたネタを「AIに渡す文章」にまとめる。
 * 写真の欄は廃止した（AIに写真を送ると時間がかかるため）。以前の写真もAIには渡さない。
 * images は、AIの各処理と形を合わせるために空のまま返す。
 */
export async function loadIdeasForAI(supabase: SupabaseClient, ideaIds: string[]) {
  if (!ideaIds.length) return { text: "", images: [] as ImageInput[] };

  const { data } = await supabase.from("ideas").select("title, memo").in("id", ideaIds);
  const ideas = (data ?? []) as Pick<Idea, "title" | "memo">[];

  const text = ideas.map((idea, i) => `## ネタ${i + 1}：${idea.title}\n${idea.memo || "（メモなし）"}`).join("\n\n");
  return { text, images: [] as ImageInput[] };
}
