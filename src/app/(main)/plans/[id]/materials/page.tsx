import Link from "next/link";
import { redirect } from "next/navigation";
import { requireOnboardedAccount } from "@/lib/account";
import { usesStores } from "@/lib/constants";
import { PLAN_STATUS_LABELS, POST_TYPE_LABELS } from "@/lib/constants";
import type { Bgm, Cut, Materials, Plan } from "@/lib/types";
import { MaterialSection } from "./MaterialSection";
import { Tabs } from "@/components/Tabs";
import { DeletePlanButton } from "@/components/DeletePlanButton";
import { PlanSteps } from "@/components/PlanSteps";
import { CaptionEditor } from "@/components/CaptionEditor";
import { HashtagPicker } from "@/components/HashtagPicker";
import { splitCaptionTags } from "@/lib/caption-tags";
import { PlanStorePicker } from "@/components/stores/PlanStorePicker";
import type { StoreOption } from "@/components/stores/StoreSelect";
import { VideoEditor } from "@/components/video/VideoEditor";
import { saveSheetFromStore } from "@/lib/video/spec";

// S-06 素材確認・編集
export default async function MaterialsPage({ params }: PageProps<"/plans/[id]/materials">) {
  const { id } = await params;
  const { supabase, account, userId } = await requireOnboardedAccount();
  const { data: plan } = await supabase.from("plans").select("*").eq("id", id).eq("account_id", account.id).maybeSingle();
  // 見つからない（または別のアカウントの企画）ときは企画一覧へ
  if (!plan) redirect("/plans");
  const { data } = await supabase.from("materials").select("*").eq("plan_id", id).maybeSingle();
  const m = data as Materials | null;
  const p = plan as Plan;
  // キャプションに入れられるお店（登録済みのもの）
  const { data: storeRows } = await supabase
    .from("stores")
    .select("id, name, status, confidence, research_error")
    .eq("account_id", account.id)
    .order("updated_at", { ascending: false });
  const stores = (storeRows ?? []) as StoreOption[];
  const planStore = stores.find((s) => s.id === p.store_id);

  const total = m?.hashtags ? m.hashtags.large.length + m.hashtags.medium.length + m.hashtags.small.length : 0;
  // BGMを入力しやすいように、Instagram内3件・著作権フリー2件の空行を足しておく
  const bgmRows = (source: Bgm["source"], min: number) => {
    const rows = (m?.bgm ?? []).filter((b) => b.source === source);
    while (rows.length < min) rows.push({ name: "", artist: "", source, reason: "" });
    return rows;
  };
  const cuts: Cut[] = [...(m?.reel_structure ?? []), { start: 0, end: 0, scene: "", shot: "", telop: "" }];
  const isReel = p.post_type === "reel";
  // 今キャプションの最後に入っているハッシュタグ
  const captionTags = splitCaptionTags(m?.caption ?? "").tags;

  // 動画編集（リールのときだけ）：お店の詳しい情報と、この企画で最後に作った動画
  let videoStore = null;
  let latestJob = null;
  if (isReel && m) {
    const [storeRes, jobRes] = await Promise.all([
      p.store_id
        ? supabase.from("stores").select("name, address, nearest_station, walk_minutes, opening_hours, closed_days").eq("id", p.store_id).maybeSingle()
        : Promise.resolve({ data: null }),
      supabase.from("video_jobs").select("id, status, error, updated_at").eq("plan_id", id).order("created_at", { ascending: false }).limit(1).maybeSingle(),
    ]);
    videoStore = storeRes.data;
    latestJob = jobRes.data;
  }

  return (
    <div className="space-y-6">
      <PlanSteps planId={id} status={p.status} />
      <div>
        <div className="flex items-center gap-2">
          <span className="badge">{POST_TYPE_LABELS[p.post_type]}</span>
          <span className="badge bg-amber-100 text-amber-900">{PLAN_STATUS_LABELS[p.status]}</span>
          <DeletePlanButton planId={p.id} className="ml-auto" />
          {/* 撮影・編集が終わったら、ここから完成報告へ進む */}
          {m && !["posted", "done"].includes(p.status) && (
            <Link href={`/plans/${id}/report`} className="btn px-3 py-1.5 text-xs">完成報告へ →</Link>
          )}
        </div>
        <h1 className="h1 mt-2">{p.title}</h1>
        <p className="mt-2 whitespace-pre-wrap text-sm text-stone-600">{p.concept}</p>
      </div>

      {!m ? (
        <p className="card text-sm text-stone-600">素材はまだありません。企画画面で採用すると作られます。</p>
      ) : (
        <>
          <Tabs
            tabs={[
              {
                key: "caption",
                // 選んだお店が要確認なら、タブにも印を付ける
                label: planStore?.status === "needs_review" ? "キャプション ⚠️" : "キャプション",
                content: (
                  <MaterialSection
                    planId={id}
                    target="caption"
                    title="キャプション"
                    copyText={m.caption ?? ""}
                    // お店を使うジャンルか、すでにお店を選んである企画のときだけ、お店を選ぶ欄を出す
                    note={
                      usesStores(account.genres) || p.store_id ? (
                        <PlanStorePicker key={p.store_id ?? ""} planId={id} stores={stores} currentId={p.store_id ?? null} />
                      ) : undefined
                    }
                  >
                    {/* ハッシュタグタブで選び直すとキャプションが変わるので、key で入力欄を作り直して最新にする */}
                    <CaptionEditor key={m.caption ?? ""} name="caption" defaultValue={m.caption ?? ""} />
                  </MaterialSection>
                ),
              },
              {
                key: "hashtags",
                label: `ハッシュタグ（${total}）`,
                content: (
                  // タグを選んで「編集を保存」するだけのシンプルな画面
                  <section className="card">
                    <h2 className="h2">ハッシュタグ（候補{total}個）</h2>
                    <HashtagPicker key={captionTags.join(" ")} planId={id} candidates={m.hashtags} selected={captionTags} />
                  </section>
                ),
              },
              {
                key: "structure",
                label: isReel ? "リール構成・撮影リスト" : "構成・撮影リスト",
                content: (
                  <MaterialSection
                    planId={id}
                    target="structure"
                    title={isReel ? "リール構成案" : "投稿の構成案（枚目ごと）"}
                    note={<p className="mt-1 text-xs text-stone-500">{isReel ? "開始・終了は秒数です。" : "開始・終了には何枚目かを入れます。"}一番下の空行に入力すると行を追加できます。</p>}
                  >
                    <div className="overflow-x-auto">
                      <table className="w-full min-w-[640px] text-sm">
                        <thead className="text-left text-xs text-stone-500">
                          <tr><th className="w-16">開始</th><th className="w-16">終了</th><th>場面</th><th>撮り方</th><th>テロップ</th></tr>
                        </thead>
                        <tbody>
                          {cuts.map((c, i) => (
                            <tr key={i}>
                              <td className="pr-1 py-1"><input name="cut_start" type="number" className="input" defaultValue={c.start} /></td>
                              <td className="pr-1"><input name="cut_end" type="number" className="input" defaultValue={c.end} /></td>
                              <td className="pr-1"><input name="cut_scene" className="input" defaultValue={c.scene} /></td>
                              <td className="pr-1"><input name="cut_shot" className="input" defaultValue={c.shot} /></td>
                              <td><input name="cut_telop" className="input" defaultValue={c.telop} /></td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    <div>
                      <label className="label">📷 撮るべきカットのリスト（1行に1つ）</label>
                      <textarea name="shot_list" rows={6} className="input" defaultValue={(m.shot_list ?? []).join("\n")} />
                    </div>
                  </MaterialSection>
                ),
              },
              // 動画編集タブ（リールのときだけ）
              ...(isReel
                ? [
                    {
                      key: "video",
                      label: "🎬 動画編集",
                      content: (
                        <VideoEditor
                          planId={id}
                          accountId={account.id}
                          userId={userId}
                          cuts={m.reel_structure ?? []}
                          initialSheet={saveSheetFromStore(videoStore, p.title)}
                          latestJob={latestJob && { id: latestJob.id, status: latestJob.status, error: latestJob.error, updatedAt: latestJob.updated_at }}
                          // ワーカーに Claude の鍵を入れたら、Vercel で VIDEO_AI_CLASSIFY=1 にすると「おまかせ」が選べる
                          aiClassify={process.env.VIDEO_AI_CLASSIFY === "1"}
                        />
                      ),
                    },
                  ]
                : []),
              {
                key: "telops",
                label: "テロップ",
                content: (
                  <MaterialSection planId={id} target="telops" title="テロップ文章" copyText={(m.telops ?? []).join("\n")}>
                    <textarea name="telops" rows={6} className="input" defaultValue={(m.telops ?? []).join("\n")} />
                    <p className="text-xs text-stone-500">1行に1つ。</p>
                  </MaterialSection>
                ),
              },
              {
                key: "bgm",
                label: "BGM",
                content: (
                  <MaterialSection
                    planId={id}
                    target="bgm"
                    title="BGM候補"
                    note={
                      <p className="mt-2 rounded-lg bg-amber-50 p-3 text-xs text-amber-900">
                        ⚠️ Instagram内のトレンド音源は日々変わります。使う前に、Instagramアプリの音源検索で実在するか・ビジネスアカウントで使えるかを必ず確認してください。
                      </p>
                    }
                  >
                    {([["instagram", "🎵 Instagram内音源", 3], ["free", "🆓 著作権フリー音源", 2]] as const).map(([source, label, min]) => (
                      <div key={source}>
                        <p className="label">{label}</p>
                        <div className="space-y-2">
                          {bgmRows(source, min).map((b, i) => (
                            <div key={i} className="grid gap-2 rounded-lg bg-stone-50 p-2 sm:grid-cols-[1fr_1fr_2fr]">
                              <input type="hidden" name="bgm_source" value={source} />
                              <input name="bgm_name" className="input" defaultValue={b.name} placeholder="曲名・雰囲気" />
                              <input name="bgm_artist" className="input" defaultValue={b.artist} placeholder="アーティスト・サイト" />
                              <input name="bgm_reason" className="input" defaultValue={b.reason} placeholder="選んだ理由" />
                            </div>
                          ))}
                        </div>
                      </div>
                    ))}
                  </MaterialSection>
                ),
              },
            ]}
          />
        </>
      )}
    </div>
  );
}
