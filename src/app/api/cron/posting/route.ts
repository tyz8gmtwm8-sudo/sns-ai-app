// 自動投稿の定期実行（Vercel Cron から毎日20:00（日本時間）に呼ばれる）
// 完成報告で「20:00に自動投稿」がオンになった企画を、Instagramへ公開する
// 失敗した場合は理由を保存して通知し、翌日の20:00の実行で自動的に再試行する（最大3回まで）
import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { notify } from "@/lib/notify";
import { decrypt } from "@/lib/crypto";
import { getConnection } from "@/lib/instagram/sync";
import { publishToInstagram } from "@/lib/instagram/publish";

// 動画の処理待ちなどで時間がかかるので、最大実行時間を延ばす（秒）
export const maxDuration = 300;
// この時間を過ぎたら、残りの企画は翌日に回す（最大実行時間に余裕を持たせる）
const TIME_BUDGET_MS = 240 * 1000;
// 投稿のリトライ上限（翌日20:00の実行で再試行する）
const MAX_ATTEMPTS = 3;

export async function GET(request: Request) {
  // Vercel Cron は「Authorization: Bearer <CRON_SECRET>」を付けて呼ぶ。それ以外からの呼び出しは断る
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const started = Date.now();
  const supabase = createAdminClient();
  const nowIso = new Date().toISOString();

  // 予定時刻を過ぎた、自動投稿オンの企画（完成報告済み・リトライ上限未満）
  const { data: plans } = await supabase
    .from("plans")
    .select("*")
    .eq("auto_post", true)
    .eq("status", "reported")
    .lte("scheduled_post_at", nowIso)
    .lt("post_attempts", MAX_ATTEMPTS)
    .order("scheduled_post_at", { ascending: true });

  const results: { plan: string; status: string; detail: string }[] = [];

  for (const plan of plans ?? []) {
    if (Date.now() - started > TIME_BUDGET_MS) {
      results.push({ plan: plan.id, status: "skipped", detail: "時間切れのため翌日に実行" });
      continue;
    }
    const userId = plan.user_id as string;
    const accountId = plan.account_id as string;
    try {
      // 完成報告（最終キャプションと完成メディア）を取得
      const { data: report } = await supabase
        .from("completion_reports")
        .select("final_caption, media_paths")
        .eq("plan_id", plan.id)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      const mediaPaths = (report?.media_paths as string[] | null) ?? [];
      if (!report) throw new Error("完成報告が見つかりませんでした");
      if (!mediaPaths.length) throw new Error("投稿する動画/画像が登録されていません");

      // Instagram連携（トークン）を取得
      const conn = await getConnection(supabase, accountId);
      if (!conn || conn.status !== "active") {
        throw new Error("Instagram連携が有効ではありません。設定画面から連携し直してください");
      }
      const token = decrypt(conn.page_token_enc);

      // 公開
      const published = await publishToInstagram({
        admin: supabase,
        igUserId: conn.ig_user_id,
        token,
        caption: report.final_caption as string,
        mediaPaths,
      });

      // 投稿を保存して企画と紐付ける（手動の紐付け確定と同じ形）
      const { error: postError } = await supabase.from("posts").upsert(
        {
          user_id: userId,
          account_id: accountId,
          ig_media_id: published.igMediaId,
          media_type: plan.post_type,
          permalink: published.permalink,
          caption: report.final_caption as string,
          posted_at: published.postedAt,
          plan_id: plan.id,
          link_status: "confirmed",
        },
        { onConflict: "account_id,ig_media_id" },
      );
      if (postError) throw new Error(`投稿の保存に失敗しました: ${postError.message}`);

      await supabase.from("plans").update({ status: "posted", post_error: null }).eq("id", plan.id);
      // 残っているタスク（自動投稿のお知らせなど）を完了にする
      await supabase
        .from("tasks")
        .update({ status: "done", done_at: new Date().toISOString() })
        .eq("plan_id", plan.id)
        .eq("status", "todo");

      await supabase.from("job_runs").insert({
        user_id: userId,
        account_id: accountId,
        job: "posting",
        status: "success",
        detail: `「${plan.title}」を自動投稿しました`,
      });
      await notify(supabase, userId, accountId, {
        title: "自動投稿しました",
        body: `「${plan.title}」をInstagramに投稿しました。`,
        link: `/plans/${plan.id}/report`,
      });
      results.push({ plan: plan.id, status: "success", detail: plan.title });
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      const attempts = ((plan.post_attempts as number | null) ?? 0) + 1;
      console.error(`posting job failed for plan ${plan.id}:`, e);
      await supabase.from("plans").update({ post_attempts: attempts, post_error: message }).eq("id", plan.id);
      await supabase.from("job_runs").insert({
        user_id: userId,
        account_id: accountId,
        job: "posting",
        status: "failed",
        detail: `「${plan.title}」の自動投稿に失敗（${attempts}回目）: ${message}`,
      });
      await notify(supabase, userId, accountId, {
        title: "自動投稿に失敗しました",
        body:
          `「${plan.title}」の投稿に失敗しました。理由: ${message}` +
          (attempts < MAX_ATTEMPTS ? "（翌日20:00に自動で再試行します）" : "（自動投稿は中止しました。手動で投稿してください）"),
        link: `/plans/${plan.id}/report`,
      });
      results.push({ plan: plan.id, status: "failed", detail: message });
    }
  }

  return NextResponse.json({ ok: true, results });
}
