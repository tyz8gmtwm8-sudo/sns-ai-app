"use server";
// 競合・参考アカウントの候補提案（アカウント方針をもとにAIが探す）
import { requireOnboardedAccount } from "@/lib/account";
import { suggestCompetitorCandidates } from "@/lib/agents/competitor-suggest";
import { getConnection } from "@/lib/instagram/sync";
import { fetchProfile, type IgProfile } from "@/lib/instagram/graph";
import { decrypt } from "@/lib/crypto";

export type CompetitorSuggestResult = {
  candidates?: {
    username: string;
    reason: string;
    // Instagram連携で確認できたときだけ入る（実在するビジネスアカウントの名前・自己紹介）
    profile: IgProfile | null;
  }[];
  // Instagram連携していて、実在確認ができる状態か
  canVerify?: boolean;
  error?: string;
};

/** Gemini（Google検索つき）で、アカウント方針に合う競合アカウントの候補を探す */
export async function suggestCompetitors(): Promise<CompetitorSuggestResult> {
  const { supabase, account } = await requireOnboardedAccount();
  try {
    const suggested = await suggestCompetitorCandidates(account);

    // 競合テーブルに登録済みのものと、自分のアカウントは候補から外す（方針とズレている場合の保険）
    const { data: registered } = await supabase.from("competitors").select("username").eq("account_id", account.id);
    const excluded = new Set(
      [account.ig_username, ...(registered ?? []).map((r) => r.username as string)].filter(Boolean).map((u) => (u as string).toLowerCase()),
    );
    const found = suggested.filter((c) => !excluded.has(c.username));
    if (!found.length) return { error: "候補が見つかりませんでした。方針の内容（地域やターゲット）を具体的にすると見つかりやすくなります" };

    // Instagram連携していれば、候補のアカウントが本当にあるかを確かめる
    const conn = await getConnection(supabase, account.id);
    const active = conn?.status === "active" ? conn : null;
    const token = active ? decrypt(active.page_token_enc) : "";
    const candidates = await Promise.all(
      found.map(async (c) => ({
        ...c,
        profile: active ? await fetchProfile(active.ig_user_id, c.username, token) : null,
      })),
    );
    return { candidates, canVerify: !!active };
  } catch (e) {
    console.error(e);
    return { error: e instanceof Error ? e.message : "競合候補の検索に失敗しました" };
  }
}
