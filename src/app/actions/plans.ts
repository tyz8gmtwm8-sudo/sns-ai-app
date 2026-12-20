"use server";
// 企画・素材・完成報告・タスクに関するServer Action
import { redirect } from "next/navigation";
import { refresh, revalidatePath } from "next/cache";
import { requireOnboardedAccount, requireUser } from "@/lib/account";
import { toErrorState, type ActionState } from "@/lib/action-state";
import { adoptPlan, regenerateMaterial, submitCompletion, type RegenTarget } from "@/lib/workflows";
import type { Bgm, Cut } from "@/lib/types";
import { CAPTION_TAG_LIMIT, splitCaptionTags, withCaptionTags } from "@/lib/caption-tags";
import { buildStoreBlock, putStoreBlock, stripStoreInfoFromBody } from "@/lib/stores/caption";
import type { Store } from "@/lib/types";

// ---------- S-05 企画 ----------
// 以前に提案された企画（まだ採用していないもの）を採用する
export async function adopt(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const planId = String(formData.get("plan_id"));
  try {
    const ctx = await requireOnboardedAccount();
    await adoptPlan(ctx, planId);
  } catch (e) {
    return toErrorState(e);
  }
  revalidatePath("/", "layout");
  redirect(`/plans/${planId}/materials`);
}

/**
 * 企画を削除する
 * 素材・完成報告・タスクはデータベースの設定で一緒に消える。投稿は残り、企画とのつながりだけ外れる
 */
export async function deletePlan(formData: FormData) {
  const planId = String(formData.get("plan_id"));
  const { supabase, account } = await requireOnboardedAccount();

  // 完成報告で保存したサムネ画像・完成メディアは自動では消えないので、先に消しておく
  const { data: reports } = await supabase.from("completion_reports").select("thumbnail_path, media_paths").eq("plan_id", planId);
  const paths = [
    ...((reports ?? []).map((r) => r.thumbnail_path).filter(Boolean) as string[]),
    ...((reports ?? []).flatMap((r) => (r.media_paths as string[] | null) ?? [])),
  ];
  if (paths.length) await supabase.storage.from("thumbnails").remove(paths);

  // 別のアカウントの企画は消せないように、アカウントIDも条件に入れる
  await supabase.from("plans").delete().eq("id", planId).eq("account_id", account.id);
  revalidatePath("/", "layout");
  redirect("/plans");
}

// ---------- S-06 素材の編集・再生成 ----------
export async function saveMaterial(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const planId = String(formData.get("plan_id"));
  const target = String(formData.get("target")) as RegenTarget;
  const lines = (k: string) =>
    String(formData.get(k) ?? "")
      .split("\n")
      .map((s) => s.trim())
      .filter(Boolean);
  const tags = (k: string) =>
    String(formData.get(k) ?? "")
      .split(/[\s,、]+/)
      .map((s) => s.replace(/^#/, ""))
      .filter(Boolean);

  let update: Record<string, unknown>;
  switch (target) {
    case "caption":
      update = { caption: String(formData.get("caption") ?? "") };
      break;
    case "hashtags":
      update = { hashtags: { large: tags("large"), medium: tags("medium"), small: tags("small") } };
      break;
    case "telops":
      update = { telops: lines("telops") };
      break;
    case "bgm": {
      const names = formData.getAll("bgm_name").map(String);
      const bgm: Bgm[] = names
        .map((name, i) => ({
          name: name.trim(),
          artist: String(formData.getAll("bgm_artist")[i] ?? ""),
          source: String(formData.getAll("bgm_source")[i]) === "free" ? ("free" as const) : ("instagram" as const),
          reason: String(formData.getAll("bgm_reason")[i] ?? ""),
        }))
        .filter((b) => b.name);
      update = { bgm };
      break;
    }
    case "structure": {
      const starts = formData.getAll("cut_start").map(Number);
      const cuts: Cut[] = starts.map((start, i) => ({
        start,
        end: Number(formData.getAll("cut_end")[i]),
        scene: String(formData.getAll("cut_scene")[i] ?? ""),
        shot: String(formData.getAll("cut_shot")[i] ?? ""),
        telop: String(formData.getAll("cut_telop")[i] ?? ""),
      })).filter((c) => c.scene || c.shot);
      update = { reel_structure: cuts, shot_list: lines("shot_list") };
      break;
    }
    default:
      return { error: "不明な項目です" };
  }

  try {
    const { supabase } = await requireUser();
    const { error } = await supabase
      .from("materials")
      .update({ ...update, updated_at: new Date().toISOString() })
      .eq("plan_id", planId);
    if (error) throw new Error(error.message);
  } catch (e) {
    return toErrorState(e);
  }
  revalidatePath(`/plans/${planId}/materials`);
  return { message: "保存しました" };
}

/**
 * ハッシュタグ候補の画面でタップして選んだタグを、キャプションの最後に反映して保存する
 * （本文はそのまま、最後のハッシュタグ行だけを入れ替える）
 */
export async function setCaptionTags(planId: string, tags: string[]): Promise<ActionState> {
  if (tags.length > CAPTION_TAG_LIMIT) return { error: `キャプションに入れられるのは${CAPTION_TAG_LIMIT}個までです` };
  try {
    const { supabase } = await requireUser();
    // 画面の古い内容で上書きしないよう、保存されている最新のキャプションを読んでから入れ替える
    const { data, error: readError } = await supabase.from("materials").select("caption").eq("plan_id", planId).single();
    if (readError) throw new Error(readError.message);
    const { body } = splitCaptionTags(data.caption ?? "");
    const { error } = await supabase
      .from("materials")
      .update({ caption: withCaptionTags(body, tags), updated_at: new Date().toISOString() })
      .eq("plan_id", planId);
    if (error) throw new Error(error.message);
  } catch (e) {
    return toErrorState(e);
  }
  revalidatePath(`/plans/${planId}/materials`);
  refresh(); // ボタンから呼んだときも、画面（キャプションタブ）を確実に最新の内容にする
  return { message: "キャプションに反映しました" };
}

/**
 * 企画にお店を結びつけて、キャプションのお店ブロックを入れ替える（storeId が空なら外す）
 * 結びつけておくと、あとでお店の調査・修正・確定をしたときにキャプションも自動で更新される
 */
export async function setPlanStore(planId: string, storeId: string): Promise<ActionState> {
  try {
    const { supabase, account } = await requireOnboardedAccount();
    const { data: plan } = await supabase.from("plans").select("id, store_id").eq("id", planId).eq("account_id", account.id).maybeSingle();
    if (!plan) return { error: "企画が見つかりませんでした" };

    let store: Store | null = null;
    if (storeId) {
      const { data } = await supabase.from("stores").select("*").eq("id", storeId).eq("account_id", account.id).maybeSingle();
      if (!data) return { error: "お店が見つかりませんでした" };
      store = data as Store;
    }

    const { error: planError } = await supabase.from("plans").update({ store_id: store?.id ?? null }).eq("id", planId);
    if (planError) throw new Error(planError.message);

    const { data: m } = await supabase.from("materials").select("caption").eq("plan_id", planId).maybeSingle();
    if (m) {
      const { body, tags } = splitCaptionTags(m.caption ?? "");
      // 初めてお店を選ぶときは、AIが書いたお店の情報（📍の行・区切り線の囲み）を取り除いてから付ける
      const base = plan.store_id ? body : stripStoreInfoFromBody(body);
      const caption =
        store || plan.store_id ? putStoreBlock(withCaptionTags(base, tags), store ? buildStoreBlock(store) : "") : m.caption;
      if (caption !== m.caption) {
        const { error } = await supabase
          .from("materials")
          .update({ caption, updated_at: new Date().toISOString() })
          .eq("plan_id", planId);
        if (error) throw new Error(error.message);
      }
    }
  } catch (e) {
    return toErrorState(e);
  }
  revalidatePath(`/plans/${planId}/materials`);
  refresh(); // キャプションタブの入力欄も最新にする
  return { message: storeId ? "お店の情報をキャプションに入れました" : "お店の情報をキャプションから外しました" };
}

export async function regenerate(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const planId = String(formData.get("plan_id"));
  const target = String(formData.get("target")) as RegenTarget;
  const instruction = String(formData.get("instruction") ?? "").trim() || "もっと良くしてください";
  try {
    const ctx = await requireOnboardedAccount();
    await regenerateMaterial(ctx, planId, target, instruction);
  } catch (e) {
    return toErrorState(e);
  }
  revalidatePath(`/plans/${planId}/materials`);
  return { message: "作り直しました" };
}

// ---------- S-07 完成報告 ----------
const MAX_IMAGE_BYTES = 3.5 * 1024 * 1024;

export async function reportCompletion(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const planId = String(formData.get("plan_id"));
  const finalCaption = String(formData.get("final_caption") ?? "").trim();
  const file = formData.get("thumbnail");
  if (!finalCaption) return { error: "最終キャプションを入力してください" };
  // 自動投稿（20:00）のオン/オフと、完成メディアの保存先パス（画面側でStorageに保存済み）
  const autoPost = formData.get("auto_post") != null;

  try {
    const ctx = await requireOnboardedAccount();
    let thumbnail: Parameters<typeof submitCompletion>[3];

    if (file instanceof File && file.size > 0) {
      if (!file.type.startsWith("image/")) return { error: "サムネは画像ファイルを選んでください" };
      if (file.size > MAX_IMAGE_BYTES) return { error: "画像は3.5MB以下にしてください" };

      // Storageに保存（パスの先頭をアカウントIDにすると、チームのメンバーだけがアクセスできる）
      const ext = file.name.split(".").pop() || "jpg";
      const path = `${ctx.account.id}/${planId}-${Date.now()}.${ext}`;
      const bytes = Buffer.from(await file.arrayBuffer());
      const { error } = await ctx.supabase.storage.from("thumbnails").upload(path, bytes, { contentType: file.type });
      if (error) throw new Error(`サムネの保存に失敗しました: ${error.message}`);
      thumbnail = { path, image: { mimeType: file.type, base64: bytes.toString("base64") } };
    }

    // メディアのパスは、本人のフォルダ（ユーザーIDから始まるもの）だけを受け付ける
    const mediaPaths = formData
      .getAll("media_paths")
      .map(String)
      // アカウントのフォルダ（新しい形）か、本人のフォルダ（古い形）のものだけ受け付ける
      .filter((p) => p.startsWith(`${ctx.account.id}/`) || p.startsWith(`${ctx.userId}/`));
    await submitCompletion(ctx, planId, finalCaption, thumbnail, { autoPost, mediaPaths });
  } catch (e) {
    return toErrorState(e);
  }
  revalidatePath("/", "layout");
  return { message: "編集長AIのチェックが完了しました" };
}

// ---------- タスク ----------
export async function toggleTask(formData: FormData) {
  const id = String(formData.get("task_id"));
  const done = formData.get("done") === "true";
  const { supabase } = await requireUser();
  await supabase
    .from("tasks")
    .update({ status: done ? "done" : "todo", done_at: done ? new Date().toISOString() : null })
    .eq("id", id);
  revalidatePath("/", "layout");
}
