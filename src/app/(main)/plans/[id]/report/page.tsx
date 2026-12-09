import Link from "next/link";
import { redirect } from "next/navigation";
import { requireOnboardedAccount } from "@/lib/account";
import { reportCompletion } from "@/app/actions/plans";
import { ActionForm } from "@/components/ActionForm";
import { PlanSteps } from "@/components/PlanSteps";
import type { Hashtags, Plan, Review } from "@/lib/types";
import { SubmitButton } from "@/components/SubmitButton";
import { FileDrop } from "@/components/FileDrop";
import { MediaUpload } from "@/components/MediaUpload";
import { autoPostLabel, formatAutoPostAt, nextAutoPostAt } from "@/lib/schedule";
import { pickCaptionTags, splitCaptionTags, withCaptionTags } from "@/lib/caption-tags";

/**
 * 最終キャプションの初期値
 * キャプションの最後にハッシュタグが入っていればそのまま使う。
 * 入っていない（この機能より前に作った素材など）ときは、候補の先頭から大2・中2・小1をつける
 */
function defaultFinalCaption(caption: string, h: Hashtags | null) {
  if (splitCaptionTags(caption).tags.length || !h) return caption;
  return withCaptionTags(caption, pickCaptionTags(h));
}

// S-07 完成報告
export default async function ReportPage({ params }: PageProps<"/plans/[id]/report">) {
  const { id } = await params;
  const { supabase, userId, account } = await requireOnboardedAccount();
  const { data: plan } = await supabase.from("plans").select("*").eq("id", id).eq("account_id", account.id).maybeSingle();
  // 見つからない（または別のアカウントの企画）ときは企画一覧へ
  if (!plan) redirect("/plans");
  const p = plan as Plan;

  const [{ data: materials }, { data: reports }] = await Promise.all([
    supabase.from("materials").select("caption, hashtags").eq("plan_id", id).maybeSingle(),
    supabase.from("completion_reports").select("*").eq("plan_id", id).order("created_at", { ascending: false }),
  ]);

  // 前回の報告があればその内容、無ければAIの素材を初期値にする
  const h = materials?.hashtags as Hashtags | null;
  const defaultCaption = reports?.[0]?.final_caption ?? defaultFinalCaption(materials?.caption ?? "", h);

  // 今このタイミングで報告した場合の、自動投稿の予定（本日20:00、過ぎていれば明日20:00）
  const scheduledPreview = nextAutoPostAt(new Date());

  // サムネは非公開保存なので、一時的に見られるURL（1時間有効）を作る
  const latest = reports?.[0];
  const review = latest?.review as Review | undefined;
  let thumbUrl: string | null = null;
  if (latest?.thumbnail_path) {
    const { data } = await supabase.storage.from("thumbnails").createSignedUrl(latest.thumbnail_path, 3600);
    thumbUrl = data?.signedUrl ?? null;
  }

  return (
    <div className="space-y-6">
      <PlanSteps planId={id} status={p.status} />
      <div>
        <Link href={`/plans/${id}/materials`} className="text-xs text-stone-500 underline">← 素材に戻る</Link>
        <h1 className="h1 mt-1">完成報告</h1>
        <p className="mt-1 text-sm text-stone-600">{p.title}</p>
      </div>

      <section className="card">
        <ActionForm
          action={reportCompletion}
          className="space-y-4"
          progressSteps={["サムネを保存しています…", "編集長AIがキャプションとサムネをチェックしています…", "確認事項をまとめています…"]}
        >
          <input type="hidden" name="plan_id" value={id} />
          <div>
            <label className="label" htmlFor="final_caption">最終キャプション（ハッシュタグ込み）</label>
            <textarea id="final_caption" name="final_caption" rows={12} className="input" defaultValue={defaultCaption} />
          </div>
          <div>
            <label className="label" htmlFor="thumbnail">サムネ画像（任意・3.5MBまで）</label>
            <FileDrop id="thumbnail" name="thumbnail" what="サムネ画像" hint="3.5MBまで" />
          </div>
          <div>
            <label className="label" htmlFor="media">完成した動画・画像（自動投稿する場合は必須）</label>
            <MediaUpload userId={userId} planId={id} multiple={p.post_type === "carousel"} />
          </div>
          <div className="rounded-lg bg-stone-50 p-3">
            <label className="flex items-start gap-2 text-sm">
              <input type="checkbox" name="auto_post" defaultChecked className="mt-0.5" />
              <span>
                完成したら20:00に自動投稿する
                <span className="block text-xs text-stone-500">
                  このまま報告すると、{autoPostLabel(scheduledPreview)}（{formatAutoPostAt(scheduledPreview)}）に自動投稿されます。
                  完成した動画・画像を選んでいない場合は、自動投稿できません。
                </span>
              </span>
            </label>
          </div>
          <SubmitButton className="btn">編集長AIに完成報告する</SubmitButton>
        </ActionForm>
      </section>

      {review && (
        <section className={`card ${review.ok ? "border-emerald-300" : "border-amber-300"}`}>
          <h2 className="h2">{review.ok ? "✅ 予約投稿してOKです" : "📝 予約前に確認してください"}</h2>
          <div className="mt-3 flex flex-col gap-4 sm:flex-row">
            {thumbUrl && (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={thumbUrl} alt="サムネ" className="h-48 w-36 shrink-0 rounded-lg object-cover" />
            )}
            <div className="text-sm">
              <p>{review.summary}</p>
              <ul className="mt-3 space-y-1">
                {review.checklist.map((c, i) => (
                  <li key={i} className="flex gap-2"><span>☐</span><span>{c}</span></li>
                ))}
              </ul>
            </div>
          </div>
          <div className="mt-4 rounded-lg bg-stone-50 p-3 text-sm text-stone-700">
            {p.auto_post ? (
              <>自動投稿が予約されています。公開後は自動で企画と結びつきます。</>
            ) : (
              <>
                次は、InstagramアプリまたはMeta Business Suiteで予約投稿してください。公開されたら
                <Link href="/posts" className="mx-1 underline">投稿の紐付け</Link>
                で企画と結びつけます。
              </>
            )}
          </div>
        </section>
      )}

      {(p.auto_post || p.post_error) && (
        <section className="card">
          <h2 className="h2">🕗 自動投稿の状態</h2>
          <div className="mt-3 space-y-2 text-sm">
            {p.scheduled_post_at && (
              <p>
                投稿予定：{formatAutoPostAt(new Date(p.scheduled_post_at))}
                {p.status === "posted" ? "（投稿済み）" : p.status === "reported" ? "（予約中）" : ""}
              </p>
            )}
            {p.status === "posted" && <p>✅ 自動投稿が完了しました。投稿は自動で企画と結びついています。</p>}
            {p.post_error && (
              <div className="rounded-lg bg-red-50 p-3 text-red-800">
                <p>⚠️ 自動投稿に失敗しました（{p.post_attempts ?? 0}回目）</p>
                <p className="mt-1 text-xs">{p.post_error}</p>
                <p className="mt-1 text-xs">
                  {(p.post_attempts ?? 0) < 3
                    ? "翌日の20:00に、自動でもう一度投稿を試します。"
                    : "自動投稿は中止しました。Instagramアプリから手動で投稿してください。"}
                </p>
              </div>
            )}
          </div>
        </section>
      )}
    </div>
  );
}
