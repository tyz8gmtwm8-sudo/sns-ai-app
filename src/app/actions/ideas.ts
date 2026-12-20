"use server";
// ネタ帳に関するServer Action
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { requireOnboardedAccount } from "@/lib/account";
import { toErrorState, type ActionState } from "@/lib/action-state";
import { createPostFromIdea, reviewIdeas } from "@/lib/workflows";

/** ネタを追加する（タイトルとメモだけ。写真の欄は廃止した） */
export async function addIdea(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const title = String(formData.get("title") ?? "").trim();
  const memo = String(formData.get("memo") ?? "").trim();
  const storeId = String(formData.get("store_id") ?? "").trim() || null; // 選んだお店（任意）

  if (!title) return { error: "タイトル（お店の名前やテーマ）を入力してください" };

  try {
    const { supabase, userId, account } = await requireOnboardedAccount();
    // 選んだお店が、このアカウントのものかを確かめる
    if (storeId) {
      const { data: store } = await supabase.from("stores").select("id").eq("id", storeId).eq("account_id", account.id).maybeSingle();
      if (!store) return { error: "選んだお店が見つかりませんでした" };
    }
    const { error } = await supabase
      .from("ideas")
      .insert({ user_id: userId, account_id: account.id, title, memo, store_id: storeId });
    if (error) throw new Error(error.message);
  } catch (e) {
    return toErrorState(e);
  }
  revalidatePath("/ideas");
  revalidatePath("/plans");
  return { message: "ネタ帳に追加しました" };
}

/** ネタを削除する（以前に保存した写真があれば一緒に消す） */
export async function deleteIdea(formData: FormData) {
  const id = String(formData.get("idea_id"));
  const { supabase, account } = await requireOnboardedAccount();
  const { data } = await supabase.from("ideas").select("photo_paths").eq("id", id).eq("account_id", account.id).maybeSingle();
  if (!data) return;
  if (data.photo_paths?.length) await supabase.storage.from("thumbnails").remove(data.photo_paths);
  await supabase.from("ideas").delete().eq("id", id);
  revalidatePath("/ideas");
  revalidatePath("/plans");
}

/** 使用済みのネタを、もう一度使えるように戻す */
export async function reuseIdea(formData: FormData) {
  const id = String(formData.get("idea_id"));
  const { supabase, account } = await requireOnboardedAccount();
  await supabase.from("ideas").update({ status: "unused" }).eq("id", id).eq("account_id", account.id);
  revalidatePath("/ideas");
  revalidatePath("/plans");
}

/** このネタで投稿を作る（企画1件と、キャプション・動画構成などの素材をまとめて作る） */
export async function createFromIdea(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const ideaId = String(formData.get("idea_id"));
  const instruction = String(formData.get("instruction") ?? "").trim() || undefined;
  const storeId = String(formData.get("store_id") ?? "").trim() || undefined; // 選んだお店（任意）
  let planId: string;
  try {
    const ctx = await requireOnboardedAccount();
    planId = await createPostFromIdea(ctx, ideaId, instruction, storeId);
  } catch (e) {
    return toErrorState(e);
  }
  revalidatePath("/", "layout");
  redirect(`/plans/${planId}/materials`);
}

/** 分析をもとに、AIにネタ帳を見直してもらう（次に撮るネタの提案・ネタごとのアドバイス） */
export async function review(): Promise<ActionState> {
  try {
    const ctx = await requireOnboardedAccount();
    await reviewIdeas(ctx);
  } catch (e) {
    return toErrorState(e);
  }
  revalidatePath("/ideas");
  return { message: "AIの提案とアドバイスを更新しました" };
}

/** AIからの提案を、ネタ帳に追加する（実際に行ったら、メモと写真を足してもらう） */
export async function acceptSuggestion(formData: FormData) {
  const id = String(formData.get("idea_id"));
  const { supabase, account } = await requireOnboardedAccount();
  await supabase.from("ideas").update({ status: "unused" }).eq("id", id).eq("account_id", account.id).eq("status", "suggested");
  revalidatePath("/ideas");
}

/** 登録したネタのメモを書き足す（AIの提案から追加したネタに、行ったあとの事実を足すため） */
export async function updateIdeaMemo(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const id = String(formData.get("idea_id"));
  const memo = String(formData.get("memo") ?? "").trim();
  try {
    const { supabase, account } = await requireOnboardedAccount();
    const { error } = await supabase.from("ideas").update({ memo }).eq("id", id).eq("account_id", account.id);
    if (error) throw new Error(error.message);
  } catch (e) {
    return toErrorState(e);
  }
  revalidatePath("/ideas");
  return { message: "メモを保存しました" };
}
