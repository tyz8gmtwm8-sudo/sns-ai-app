// 動画編集ジョブの窓口
//   POST /api/video-jobs/:id → 本人のジョブか確認してから、Cloud Run の動画編集ワーカーを起動する
//   GET  /api/video-jobs/:id → 状態と、完成していれば再生・ダウンロード用のURL（1時間有効）
//
// 動画の編集はとても重いので Vercel では行わず、Cloud Run のワーカー（video-worker フォルダ）に任せる。
import type { NextRequest } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";

/** ログイン中の本人のジョブだけを取り出す（RLS で他人のジョブは見えない） */
async function ownJob(id: string) {
  const supabase = await createClient();
  const { data } = await supabase.from("video_jobs").select("*").eq("id", id).maybeSingle();
  return data;
}

export async function POST(_req: NextRequest, ctx: RouteContext<"/api/video-jobs/[id]">) {
  const { id } = await ctx.params;
  if (!(await ownJob(id))) return Response.json({ error: "見つかりません" }, { status: 404 });

  const url = process.env.VIDEO_WORKER_URL;
  const secret = process.env.VIDEO_WORKER_SECRET;
  // ワーカーに届かなかったときは、ジョブを「エラー」にして画面に理由を出す（待ち続けないように）
  const fail = async (message: string) => {
    await createAdminClient().from("video_jobs").update({ status: "error", error: message }).eq("id", id);
    return Response.json({ error: message }, { status: 502 });
  };
  if (!url || !secret) return fail("動画編集ワーカーが設定されていません（VIDEO_WORKER_URL / VIDEO_WORKER_SECRET）");

  try {
    const r = await fetch(`${url.replace(/\/$/, "")}/render`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${secret}` },
      body: JSON.stringify({ job_id: id }),
    });
    if (r.status !== 202) return fail(`動画編集ワーカーの起動に失敗しました（${r.status}）`);
  } catch {
    return fail("動画編集ワーカーに接続できませんでした");
  }
  return Response.json({ ok: true }, { status: 202 });
}

export async function GET(_req: NextRequest, ctx: RouteContext<"/api/video-jobs/[id]">) {
  const { id } = await ctx.params;
  const job = await ownJob(id);
  if (!job) return Response.json({ error: "見つかりません" }, { status: 404 });

  let url: string | null = null;
  let downloadUrl: string | null = null;
  if (job.status === "done" && job.output_path) {
    // outputs バケットは非公開なので、管理者キーで期限付きのURLを作る
    const storage = createAdminClient().storage.from("outputs");
    const [play, download] = await Promise.all([
      storage.createSignedUrl(job.output_path, 3600),
      storage.createSignedUrl(job.output_path, 3600, { download: "reel.mp4" }),
    ]);
    url = play.data?.signedUrl ?? null;
    downloadUrl = download.data?.signedUrl ?? null;
  }
  return Response.json({ status: job.status, error: job.error, result: job.result, url, downloadUrl, updatedAt: job.updated_at });
}
