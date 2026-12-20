// 運用サイクルの処理：編集長AIが各AIを順に呼び出し、結果をDBに保存する
// （要件定義書 7章「運用サイクル」の 1〜7 に対応）
import { after } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { runIdeaReview, runPlanFromIdea, type AnalysisContext } from "@/lib/agents/planner";
import { loadIdeasForAI } from "@/lib/ideas";
import { runWriter } from "@/lib/agents/writer";
import { pickCaptionTags, splitCaptionTags, withCaptionTags } from "@/lib/caption-tags";
import { buildStoreBlock, putStoreBlock, stripStoreInfoFromBody } from "@/lib/stores/caption";
import { runVideo } from "@/lib/agents/video";
import { runAnalyst } from "@/lib/agents/analyst";
import { chiefMakeTasks, chiefReview, chiefSummarize, type TaskKind } from "@/lib/agents/chief";
import { notify } from "@/lib/notify";
import { autoPostLabel, nextAutoPostAt } from "@/lib/schedule";
import { REPORT_KIND_LABELS } from "@/lib/constants";
import type { ImageInput } from "@/lib/gemini";
import type { Account, ChiefSummary, Materials, Plan, Store } from "@/lib/types";

type Ctx = { supabase: SupabaseClient; userId: string; account: Account };

/** 企画で選んだお店（選んでいなければ null） */
async function getStore(supabase: SupabaseClient, storeId: string | null | undefined): Promise<Store | null> {
  if (!storeId) return null;
  const { data } = await supabase.from("stores").select("*").eq("id", storeId).maybeSingle();
  return (data as Store | null) ?? null;
}

// ---------- 分析でわかったことを集める（企画づくりとネタ帳の見直しで使う） ----------
async function loadAnalysis(supabase: SupabaseClient, accountId: string): Promise<AnalysisContext> {
  const { data: reports } = await supabase
    .from("reports")
    .select("kind, analysis, summary")
    .eq("account_id", accountId)
    .order("created_at", { ascending: false })
    .limit(10);
  const competitor = reports?.find((r) => r.kind === "competitor");
  const pastImprovements = (reports ?? [])
    .filter((r) => r.kind !== "competitor")
    .slice(0, 3)
    .flatMap((r) => (r.summary as ChiefSummary | null)?.improvements ?? [])
    .join("\n");
  return { competitorSummary: competitor ? JSON.stringify(competitor.analysis) : "", pastImprovements };
}

// ---------- 1. ネタ帳のネタから企画を1件作り、そのまま素材づくりまで進める ----------
export async function createPostFromIdea(ctx: Ctx, ideaId: string, instruction?: string, storeId?: string) {
  const { supabase, userId, account } = ctx;

  // 選んだお店が、このアカウントのものかを確かめる
  if (storeId) {
    const { data: store } = await supabase.from("stores").select("id").eq("id", storeId).eq("account_id", account.id).maybeSingle();
    if (!store) throw new Error("選んだお店が見つかりませんでした");
  }

  // ネタの事実と写真・アドバイスを読み込む
  const { data: idea } = await supabase.from("ideas").select("advice").eq("id", ideaId).eq("account_id", account.id).maybeSingle();
  if (!idea) throw new Error("ネタが見つかりませんでした");
  const ideas = await loadIdeasForAI(supabase, [ideaId]);
  if (idea.advice) ideas.text += `\n（AIのアドバイス：${idea.advice}）`;

  // 企画AIで1件作る
  const draft = await runPlanFromIdea({ account, analysis: await loadAnalysis(supabase, account.id), ideas, instruction });
  const { data: plan, error } = await supabase
    .from("plans")
    .insert({
      user_id: userId,
      account_id: account.id,
      batch_id: crypto.randomUUID(),
      idea_ids: [ideaId],
      store_id: storeId ?? null,
      ...draft,
    })
    .select("id")
    .single();
  if (error || !plan) throw new Error(`企画の保存に失敗しました: ${error?.message}`);

  // そのまま採用して、キャプション・動画構成・タスクを作る
  await adoptPlan(ctx, plan.id);
  return plan.id as string;
}

// ---------- 分析をもとにネタ帳を見直す（AIからの提案・ネタごとのアドバイス） ----------
export async function reviewIdeas(ctx: Ctx) {
  const { supabase, userId, account } = ctx;
  const { data } = await supabase
    .from("ideas")
    .select("id, title, memo, status")
    .eq("account_id", account.id)
    .order("created_at", { ascending: false });
  const all = data ?? [];
  // 新しい順に最大20件（多すぎるとAIの利用量が増えるため）
  const unused = all.filter((i) => i.status === "unused").slice(0, 20);
  const usedTitles = all.filter((i) => i.status === "used").map((i) => i.title);

  const review = await runIdeaReview({ account, analysis: await loadAnalysis(supabase, account.id), unusedIdeas: unused, usedTitles });

  // 前回の提案のうち、ネタ帳に追加されなかったものは入れ替える
  await supabase.from("ideas").delete().eq("account_id", account.id).eq("status", "suggested");
  const now = new Date().toISOString();
  if (review.suggestions.length) {
    await supabase.from("ideas").insert(
      review.suggestions.map((s) => ({
        user_id: userId,
        account_id: account.id,
        title: s.title,
        advice: s.advice,
        advice_at: now,
        status: "suggested",
      })),
    );
  }
  // 番号（ネタ1, ネタ2…）でアドバイスを各ネタに戻す
  for (const a of review.advice) {
    const target = unused[a.idea_no - 1];
    if (target) await supabase.from("ideas").update({ advice: a.advice, advice_at: now }).eq("id", target.id);
  }
}

// ---------- 2〜3. 採用 → 素材作成 → 人間へのタスク指示 ----------
const TASK_LINKS: Record<TaskKind, (planId: string) => string> = {
  shoot: (id) => `/plans/${id}/materials`,
  edit: (id) => `/plans/${id}/materials`,
  report: (id) => `/plans/${id}/report`,
  schedule: (id) => `/plans/${id}/report`,
  link: () => "/posts",
  other: () => "/dashboard",
};

export async function adoptPlan(ctx: Ctx, planId: string) {
  const { supabase, userId, account } = ctx;
  const plan = await getPlan(supabase, account.id, planId);

  // 採用した企画以外の同じ回の提案は不採用にする
  await supabase.from("plans").update({ status: "rejected" }).eq("batch_id", plan.batch_id).neq("id", planId);
  await supabase.from("plans").update({ status: "adopted", adopted_at: new Date().toISOString() }).eq("id", planId);

  // ネタ帳の事実を渡して、投稿作成AIと動画構成AIを同時に動かす（待ち時間を短くするため）
  const ideas = await loadIdeasForAI(supabase, plan.idea_ids ?? []);
  const store = await getStore(supabase, plan.store_id);
  const [written, video] = await Promise.all([runWriter({ account, plan, ideas, store }), runVideo({ account, plan, ideas })]);
  if (plan.idea_ids?.length) await supabase.from("ideas").update({ status: "used" }).in("id", plan.idea_ids);
  // AIが選んだ5つ（大2・中2・小1）を、キャプションの最後に書き込む
  // picked は保存する列がないので、ここで取り除いておく
  const { picked, ...writtenRest } = written;
  // お店を選んでいれば、AIの本文の後ろにお店ブロック（テンプレートで作る）をつなげる
  const caption = withCaptionTags(
    store ? putStoreBlock(stripStoreInfoFromBody(splitCaptionTags(written.caption).body), buildStoreBlock(store)) : splitCaptionTags(written.caption).body,
    pickCaptionTags(written.hashtags, picked),
  );
  const materials = { ...writtenRest, caption, ...video };

  const { error } = await supabase
    .from("materials")
    .upsert({ user_id: userId, plan_id: planId, ...materials, updated_at: new Date().toISOString() }, { onConflict: "plan_id" });
  if (error) throw new Error(`素材の保存に失敗しました: ${error.message}`);

  // 素材ができたことは画面がそのまま切り替わって分かるので、通知は出さない
  await supabase.from("plans").update({ status: "materials_ready" }).eq("id", planId);

  // 編集長AIが人間へのタスクを作る。
  // 待ち時間を短くするため、画面に結果を返したあとで（裏で）作る。数十秒後にダッシュボードに出る
  after(async () => {
    try {
      const { tasks } = await chiefMakeTasks(account, plan, materials);
      await supabase.from("tasks").insert(
        tasks.map((t, i) => ({
          user_id: userId,
          account_id: account.id,
          plan_id: planId,
          title: t.title,
          detail: t.detail,
          link: TASK_LINKS[t.kind]?.(planId) ?? "/dashboard",
          sort: i,
        })),
      );
    } catch (e) {
      console.error("タスク作成でエラー", e);
    }
  });
}

// ---------- 素材の一部を再生成する（F-12） ----------
export type RegenTarget = "caption" | "hashtags" | "bgm" | "telops" | "structure";
const TARGET_LABELS: Record<RegenTarget, string> = {
  caption: "キャプション",
  hashtags: "ハッシュタグ",
  bgm: "BGM候補",
  telops: "テロップ",
  structure: "リール構成案と撮影リスト",
};

export async function regenerateMaterial(ctx: Ctx, planId: string, target: RegenTarget, instruction: string) {
  const { supabase, account } = ctx;
  const plan = await getPlan(supabase, account.id, planId);
  const { data: current } = await supabase.from("materials").select("*").eq("plan_id", planId).single();
  // 写真は採用時に読んでいるので、再生成では文章だけ渡す（速くするため）
  const ideas = await loadIdeasForAI(supabase, plan.idea_ids ?? []);
  const focus = `${instruction}\n（今回作り直すのは「${TARGET_LABELS[target]}」だけです。今の内容をもとに、指示に沿って変えてください）`;

  let update: Partial<Materials>;
  if (target === "structure") {
    const v = await runVideo({ account, plan, current: current as Materials, ideas, instruction: focus });
    update = { reel_structure: v.reel_structure, shot_list: v.shot_list };
  } else {
    const w = await runWriter({
      account,
      plan,
      current: current as Materials,
      ideas,
      instruction: focus,
      store: await getStore(supabase, plan.store_id),
    });
    update = { [target]: w[target] };
    // キャプションを作り直しても、最後のハッシュタグ（選んだ5つ）はそのまま残す
    if (target === "caption") {
      const { tags } = splitCaptionTags((current as Materials | null)?.caption ?? "");
      // お店を選んでいれば、お店ブロックもテンプレートで付け直す
      const store = await getStore(supabase, plan.store_id);
      const body = splitCaptionTags(w.caption).body;
      update = {
        caption: withCaptionTags(store ? putStoreBlock(stripStoreInfoFromBody(body), buildStoreBlock(store)) : body, tags),
      };
    }
  }
  await supabase.from("materials").update({ ...update, updated_at: new Date().toISOString() }).eq("plan_id", planId);
}

// ---------- 4. 完成報告のチェック ----------
export async function submitCompletion(
  ctx: Ctx,
  planId: string,
  finalCaption: string,
  thumbnail?: { path: string; image: ImageInput },
  opts?: { autoPost?: boolean; mediaPaths?: string[] },
) {
  const { supabase, userId, account } = ctx;
  const plan = await getPlan(supabase, account.id, planId);
  const { data: materials } = await supabase.from("materials").select("*").eq("plan_id", planId).maybeSingle();

  const review = await chiefReview({
    account,
    plan,
    materials: materials as Materials | null,
    finalCaption,
    thumbnail: thumbnail?.image,
  });

  // 自動投稿：オンでも、完成メディアが無ければ予約しない（手動投稿の流れのままにする）
  const mediaPaths = opts?.mediaPaths ?? [];
  const wantsAutoPost = opts?.autoPost ?? false;
  const autoPost = wantsAutoPost && mediaPaths.length > 0;
  const scheduledPostAt = autoPost ? nextAutoPostAt(new Date()) : null;

  await supabase.from("completion_reports").insert({
    user_id: userId,
    plan_id: planId,
    final_caption: finalCaption,
    thumbnail_path: thumbnail?.path ?? null,
    media_paths: mediaPaths,
    review,
  });

  // 撮影・編集・完成報告タスクを完了にし、次のタスクを追加
  // 自動投稿のときは「予約投稿」「紐付け」は自動で行われるので、予約を知らせるタスクだけにする
  if (plan.status !== "reported" && plan.status !== "posted" && plan.status !== "done") {
    await supabase
      .from("tasks")
      .update({ status: "done", done_at: new Date().toISOString() })
      .eq("plan_id", planId)
      .eq("status", "todo");
    if (autoPost && scheduledPostAt) {
      await supabase.from("tasks").insert([
        {
          user_id: userId,
          account_id: account.id,
          plan_id: planId,
          title: `${autoPostLabel(scheduledPostAt)}に自動投稿されます`,
          detail: "完成メディアと最終キャプションで、Instagramへ自動投稿します。公開後は自動で企画と紐付けます。",
          link: `/plans/${planId}/report`,
          sort: 0,
        },
      ]);
    } else {
      await supabase.from("tasks").insert([
        {
          user_id: userId,
          account_id: account.id,
          plan_id: planId,
          title: "Instagramで予約投稿する",
          detail: "確認事項をチェックしてから、InstagramまたはMeta Business Suiteで予約投稿してください。",
          link: `/plans/${planId}/report`,
          sort: 0,
        },
        {
          user_id: userId,
          account_id: account.id,
          plan_id: planId,
          title: "公開された投稿を企画と紐付ける",
          detail: "投稿が公開されたら、投稿の紐付け画面で企画と結びつけてください。",
          link: "/posts",
          sort: 1,
        },
      ]);
    }
    await supabase
      .from("plans")
      .update({
        status: "reported",
        auto_post: autoPost,
        scheduled_post_at: scheduledPostAt?.toISOString() ?? null,
        post_attempts: 0,
        post_error: null,
      })
      .eq("id", planId);
    if (autoPost && scheduledPostAt) {
      await notify(supabase, userId, account.id, {
        title: "自動投稿を予約しました",
        body: `「${plan.title}」を${autoPostLabel(scheduledPostAt)}に自動投稿します。`,
        link: `/plans/${planId}/report`,
      });
    } else if (wantsAutoPost) {
      // 自動投稿がオンなのにメディアが無いときは、そのことを知らせる
      await notify(supabase, userId, account.id, {
        title: "自動投稿には動画・画像が必要です",
        body: `「${plan.title}」は、投稿する動画/画像がなかったため自動投稿を予約できませんでした。完成報告でメディアを追加するか、手動で予約投稿してください。`,
        link: `/plans/${planId}/report`,
      });
    } else {
      await notify(supabase, userId, account.id, {
        title: "予約投稿のタスクを追加しました",
        body: `「${plan.title}」の完成報告を確認しました。確認事項をチェックして予約投稿してください。`,
        link: `/plans/${planId}/report`,
      });
    }
  }
  return review;
}

// ---------- 7. 分析レポート作成 ----------
// 48時間後レポート（post_48h）はやめた。過去に作ったものは、レポートの画面でそのまま見られる
export type ReportKind = "post_7d" | "weekly";
export const REPORT_KINDS: ReportKind[] = ["post_7d", "weekly"];

export async function createReport(ctx: Ctx, kind: ReportKind, postId?: string) {
  const { supabase, userId, account } = ctx;
  const kindLabel = REPORT_KIND_LABELS[kind];

  // 分析に使うデータを集める
  const { data: posts } = await supabase
    .from("posts")
    .select("id, media_type, caption, posted_at, permalink, plan:plans(title, post_type, concept), insights(likes, comments, reach, saves, shares, plays, captured_at, source)")
    .eq("account_id", account.id)
    .order("posted_at", { ascending: false })
    .limit(20);

  let data: unknown;
  if (kind === "weekly") {
    // 投稿から7日以上たって、数字がそろった投稿で比べる
    // （7日たっていない投稿は、まだ伸びている途中なので入れない）
    const DAY = 24 * 60 * 60 * 1000;
    const ageOf = (p: { posted_at: string | null }) => (p.posted_at ? Date.now() - new Date(p.posted_at).getTime() : 0);
    data = {
      target_posts_7_to_14_days_old: (posts ?? []).filter((p) => ageOf(p) >= 7 * DAY && ageOf(p) < 14 * DAY),
      earlier_posts_for_comparison: (posts ?? []).filter((p) => ageOf(p) >= 14 * DAY),
    };
  } else {
    if (!postId) throw new Error("投稿を選んでください");
    data = {
      target_post: posts?.find((p) => p.id === postId),
      other_recent_posts: posts?.filter((p) => p.id !== postId),
    };
  }

  const analysis = await runAnalyst({ account, kindLabel, data });
  const summary = await chiefSummarize(account, kindLabel, analysis);

  const { data: report, error } = await supabase
    .from("reports")
    .insert({ user_id: userId, account_id: account.id, kind, post_id: postId ?? null, analysis, summary })
    .select("id")
    .single();
  if (error) throw new Error(`レポートの保存に失敗しました: ${error.message}`);

  // 7日後レポートで、その投稿の企画は「分析完了」
  if (kind === "post_7d" && postId) {
    const { data: post } = await supabase.from("posts").select("plan_id").eq("id", postId).single();
    if (post?.plan_id) await supabase.from("plans").update({ status: "done" }).eq("id", post.plan_id);
  }

  await notify(supabase, userId, account.id, {
    title: `${kindLabel}ができました`,
    body: analysis.headline,
    link: `/reports?id=${report.id}`,
  });
  return report.id as string;
}

// ---------- 共通 ----------
// 今選んでいるアカウントの企画だけを取得する
// （別のタブでアカウントを切り替えた後に、違うアカウントの方針で処理しないため）
async function getPlan(supabase: SupabaseClient, accountId: string, planId: string) {
  const { data, error } = await supabase.from("plans").select("*").eq("id", planId).eq("account_id", accountId).maybeSingle();
  if (error || !data) throw new Error("この企画は、今選んでいるアカウントのものではありません。画面上部でアカウントを確認してください。");
  return data as Plan;
}
