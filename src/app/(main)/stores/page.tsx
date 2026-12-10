import Link from "next/link";
import { requireOnboardedAccount } from "@/lib/account";
import { Tabs } from "@/components/Tabs";
import { NeedsReviewNote, StoreStatusBadge } from "@/components/stores/StoreStatusBadge";
import type { Store } from "@/lib/types";

// お店の一覧（ステータスごとのタブ：調査中／要確認／確定）
export default async function StoresPage() {
  const { supabase, account } = await requireOnboardedAccount();
  const { data } = await supabase.from("stores").select("*").eq("account_id", account.id).order("updated_at", { ascending: false });
  const stores = (data ?? []) as Store[];

  const list = (status: Store["status"]) => {
    const items = stores.filter((s) => s.status === status);
    if (!items.length) return <p className="text-sm text-stone-500">ありません。</p>;
    return (
      <ul className="space-y-2">
        {items.map((s) => (
          <li key={s.id}>
            <Link href={`/stores/${s.id}`} className="card block space-y-1 transition hover:border-stone-400">
              <div className="flex items-center gap-2">
                <StoreStatusBadge status={s.status} />
                <span className="font-semibold">{s.name}</span>
                {s.instagram_account && <span className="text-xs text-stone-500">{s.instagram_account}</span>}
              </div>
              <p className="text-xs text-stone-500">
                {[s.nearest_station && `${s.nearest_station}${s.walk_minutes != null ? ` 徒歩${s.walk_minutes}分` : ""}`, s.address]
                  .filter(Boolean)
                  .join("　")}
              </p>
              <NeedsReviewNote store={s} />
            </Link>
          </li>
        ))}
      </ul>
    );
  };
  const count = (status: Store["status"]) => stores.filter((s) => s.status === status).length;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="h1">🏪 お店</h1>
          <p className="mt-1 text-sm text-stone-600">
            お店を登録すると、住所・最寄駅・営業時間をGoogleから取得し、インスタとメニュー価格をAIが自動で調べます。
            ネタ帳から投稿を作るときにお店を選ぶと、キャプションに自動で入ります。
          </p>
        </div>
        <Link href="/stores/new" className="btn shrink-0">＋ お店を登録</Link>
      </div>

      <Tabs
        tabs={[
          // 確認が必要なものを最初に見せる
          { key: "needs_review", label: `要確認（${count("needs_review")}）`, content: list("needs_review") },
          { key: "researching", label: `調査中（${count("researching")}）`, content: list("researching") },
          { key: "confirmed", label: `確定（${count("confirmed")}）`, content: list("confirmed") },
        ]}
      />
    </div>
  );
}
