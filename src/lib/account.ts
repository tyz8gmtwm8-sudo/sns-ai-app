// ログイン中のユーザーと、「今選んでいるアカウント」を取得する共通関数
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import type { Account } from "@/lib/types";

// 今選んでいるアカウントのIDを覚えておくcookieの名前
export const CURRENT_ACCOUNT_COOKIE = "current_account_id";

export async function requireUser() {
  const supabase = await createClient();
  const { data } = await supabase.auth.getClaims();
  const userId = data?.claims?.sub;
  if (!userId) redirect("/login");
  return { supabase, userId };
}

/** 自分が見られるアカウント一覧（作った順）。チームのメンバーのアカウントも含む（RLSが絞り込む） */
export async function listAccounts() {
  const { supabase } = await requireUser();
  const { data } = await supabase.from("accounts").select("*, teams(name)").order("created_at");
  return (data ?? []) as Account[];
}

/**
 * 今選んでいるアカウントを取得する（1つも無ければ作成する）。
 * cookieに保存したIDのアカウントが見つからなければ、最初に作ったアカウントを使う。
 */
export async function getOrCreateAccount() {
  const { supabase, userId } = await requireUser();
  const currentId = (await cookies()).get(CURRENT_ACCOUNT_COOKIE)?.value;

  // チームで見られるアカウントすべて（RLSが「自分のチームの分」だけに絞り込む）
  const { data, error: listError } = await supabase.from("accounts").select("*, teams(name)").order("created_at");
  // 読み込みに失敗したときは「0件」と勘違いして新しいアカウントを作らないよう、ここで止める
  if (listError) throw new Error(`アカウントの読み込みに失敗しました: ${listError.message}`);
  const accounts = (data ?? []) as Account[];
  const account = accounts.find((a) => a.id === currentId) ?? accounts[0];
  if (account) return { supabase, userId, account, accounts };

  const { data: created, error } = await supabase
    .from("accounts")
    .insert({ user_id: userId }) // チーム（team_id）はデータベースが自動で決める
    .select("*")
    .single();
  if (error) throw new Error(`アカウント作成に失敗しました: ${error.message}`);
  return { supabase, userId, account: created as Account, accounts: [created as Account] };
}

/** 初回設定が終わっていなければ設定画面へ移動させる */
export async function requireOnboardedAccount() {
  const ctx = await getOrCreateAccount();
  if (!ctx.account.onboarded) {
    redirect(ctx.account.genres.length ? "/onboarding/hearing" : "/onboarding/genres");
  }
  return ctx;
}

/** 切り替えメニューなどに表示する、アカウントの呼び名 */
export function accountLabel(account: Account) {
  if (account.name) return account.name;
  if (account.ig_username) return `@${account.ig_username}`;
  const genres = account.genres.map((g) => (g === "その他" && account.genre_other ? account.genre_other : g));
  return genres.join("・") || "新しいアカウント";
}
