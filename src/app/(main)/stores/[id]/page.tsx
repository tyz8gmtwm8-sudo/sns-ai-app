import Link from "next/link";
import { redirect } from "next/navigation";
import { requireOnboardedAccount } from "@/lib/account";
import { confirmStore, reresearchStore, updateStore } from "@/app/actions/stores";
import { ActionForm } from "@/components/ActionForm";
import { SubmitButton } from "@/components/SubmitButton";
import { CopyButton } from "@/components/CopyButton";
import { ResearchPoller } from "@/components/stores/ResearchPoller";
import { InstagramFinder } from "@/components/stores/InstagramFinder";
import { NeedsReviewNote, StoreStatusBadge } from "@/components/stores/StoreStatusBadge";
import { buildStoreBlock } from "@/lib/stores/caption";
import { summarizeHours } from "@/lib/stores/hours";
import type { ConfidenceLevel, Store } from "@/lib/types";

// 自信度の表示
function ConfidenceBadge({ level }: { level: ConfidenceLevel | undefined }) {
  if (level === "high") return <span className="badge bg-emerald-100 text-emerald-900">自信度：高</span>;
  if (level === "low") return <span className="badge bg-amber-100 text-amber-900">⚠️ 自信度：低</span>;
  return <span className="badge bg-stone-100 text-stone-600">見つからず</span>;
}

// お店の詳細（調査結果の確認・修正・確定・再調査）
export default async function StorePage({ params, searchParams }: PageProps<"/stores/[id]">) {
  const { id } = await params;
  const sp = await searchParams;
  const warning = typeof sp.warning === "string" ? sp.warning : null;
  const existed = sp.existed === "1";

  const { supabase, account } = await requireOnboardedAccount();
  const { data } = await supabase.from("stores").select("*").eq("id", id).eq("account_id", account.id).maybeSingle();
  if (!data) redirect("/stores");
  const s = data as Store;
  const { count: planCount } = await supabase.from("plans").select("id", { count: "exact", head: true }).eq("store_id", id);
  const block = buildStoreBlock(s);
  const researching = s.status === "researching";

  return (
    <div className="space-y-6">
      <div>
        <Link href="/stores" className="text-sm text-stone-500 hover:text-stone-900">← お店の一覧</Link>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <StoreStatusBadge status={s.status} />
          <h1 className="h1">{s.name}</h1>
        </div>
        {s.area_query && <p className="mt-1 text-xs text-stone-500">検索ワード：{s.area_query}</p>}
      </div>

      {existed && <p className="card text-sm text-stone-600">このお店はすでに登録されていたので、登録済みのお店を開きました。</p>}
      {warning && <p className="card text-sm text-amber-800">⚠️ {warning}</p>}
      {researching && <ResearchPoller storeId={s.id} />}
      {s.research_error && (
        <p className="card text-sm text-red-700">⚠️ 自動調査ができませんでした：{s.research_error}</p>
      )}

      {/* ---------- 調査結果と自信度 ---------- */}
      {!researching && (
        <section className="card space-y-3">
          <h2 className="h2">自動調査の結果</h2>
          <NeedsReviewNote store={s} />
          <div className="space-y-3 text-sm">
            <div className="flex flex-wrap items-center gap-2">
              <span className="w-24 text-stone-500">インスタ</span>
              {s.instagram_account ? (
                <a
                  href={`https://www.instagram.com/${s.instagram_account.replace(/^@/, "")}/`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="underline"
                >
                  {s.instagram_account}
                </a>
              ) : (
                <span>—</span>
              )}
              <ConfidenceBadge level={s.confidence?.instagram} />
            </div>
            {/* インスタが分からない・自信度が低いときは、AIに候補を探してもらえる */}
            {(!s.instagram_account || s.confidence?.instagram !== "high") && <InstagramFinder storeId={s.id} />}
            <div className="flex flex-wrap items-start gap-2">
              <span className="w-24 text-stone-500">メニュー価格</span>
              <span className="flex-1">
                {s.menu_prices?.length ? s.menu_prices.map((m) => `${m.label} ${m.price}`).join("・") : "—"}
              </span>
              <ConfidenceBadge level={s.confidence?.prices} />
            </div>
            <div>
              <p className="text-stone-500">調査で参照したページ</p>
              {s.source_urls?.length ? (
                <ul className="mt-1 list-disc space-y-1 pl-5">
                  {s.source_urls.map((u) => (
                    <li key={u} className="break-all">
                      {/* 別タブで開く */}
                      <a href={u} target="_blank" rel="noopener noreferrer" className="underline">{u}</a>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="mt-1">—</p>
              )}
            </div>
            {s.researched_at && (
              <p className="text-xs text-stone-500">調査日時：{new Date(s.researched_at).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo" })}</p>
            )}
          </div>

          <div className="flex flex-wrap gap-2 border-t border-stone-100 pt-3">
            {s.status !== "confirmed" && (
              <form action={confirmStore}>
                <input type="hidden" name="store_id" value={s.id} />
                <SubmitButton className="btn">✅ 確定する</SubmitButton>
              </form>
            )}
            <form action={reresearchStore}>
              <input type="hidden" name="store_id" value={s.id} />
              <SubmitButton className="btn-outline">🔄 再調査する</SubmitButton>
            </form>
          </div>
          <p className="text-xs text-stone-500">再調査すると、今の調査結果（インスタ・価格・参照ページ・自信度）を消して、もう一度AIが調べます。</p>
        </section>
      )}

      {/* ---------- キャプションに入る形 ---------- */}
      <section className="card space-y-2">
        <div className="flex items-center justify-between gap-2">
          <h2 className="h2">キャプションに入る形</h2>
          {block && <CopyButton text={block} />}
        </div>
        <pre className="whitespace-pre-wrap rounded-lg bg-stone-50 p-3 text-sm">{block || "（まだ情報がありません）"}</pre>
        <p className="text-xs text-stone-500">
          このお店を選んだ投稿：{planCount ?? 0}件。ここで修正・確定・再調査すると、それらのキャプションも自動で書き換わります。
        </p>
      </section>

      {/* ---------- 手で修正 ---------- */}
      <section className="card">
        <h2 className="h2">手で修正する</h2>
        <ActionForm action={updateStore} className="mt-3 space-y-3">
          <input type="hidden" name="store_id" value={s.id} />
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className="label" htmlFor="name">店名</label>
              <input id="name" name="name" className="input" defaultValue={s.name} required />
            </div>
            <div>
              <label className="label" htmlFor="instagram_account">インスタ</label>
              <input id="instagram_account" name="instagram_account" className="input" defaultValue={s.instagram_account ?? ""} placeholder="@cafe_a_kobe" />
            </div>
            <div>
              <label className="label" htmlFor="nearest_station">最寄駅</label>
              <input id="nearest_station" name="nearest_station" className="input" defaultValue={s.nearest_station ?? ""} placeholder="三宮駅" />
            </div>
            <div>
              <label className="label" htmlFor="walk_minutes">徒歩（分）</label>
              <input id="walk_minutes" name="walk_minutes" type="number" min={0} className="input" defaultValue={s.walk_minutes ?? ""} />
            </div>
            <div className="sm:col-span-2">
              <label className="label" htmlFor="address">住所</label>
              <input id="address" name="address" className="input" defaultValue={s.address ?? ""} />
            </div>
            <div>
              <label className="label" htmlFor="closed_days">定休日</label>
              <input id="closed_days" name="closed_days" className="input" defaultValue={s.closed_days ?? ""} placeholder="火曜定休" />
            </div>
            <div>
              <label className="label" htmlFor="website_url">Webサイト</label>
              <input id="website_url" name="website_url" type="url" className="input" defaultValue={s.website_url ?? ""} />
            </div>
          </div>
          <div>
            <label className="label" htmlFor="menu_prices">メニュー価格（1行に1つ。「メニュー名｜価格」の形で、最大10件）</label>
            <textarea
              id="menu_prices"
              name="menu_prices"
              rows={4}
              className="input"
              defaultValue={(s.menu_prices ?? []).map((m) => `${m.label}｜${m.price}`).join("\n")}
              placeholder={"ランチ｜¥1,800〜\nパスタ｜¥1,200"}
            />
          </div>
          <p className="text-xs text-stone-500">
            営業時間（Googleから取得）：{summarizeHours(s.opening_hours) ?? "—"}
          </p>
          <SubmitButton className="btn-outline">修正を保存</SubmitButton>
        </ActionForm>
      </section>
    </div>
  );
}
