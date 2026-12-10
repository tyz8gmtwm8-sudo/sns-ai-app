"use client";
// お店の登録：検索ワードを入力 → 候補を選ぶ → 自動取得の結果を確認して保存
// 保存すると、最寄駅・徒歩時間を計算して保存し、続けてAIの自動調査が始まる
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { createStore, searchStorePlaces } from "@/app/actions/stores";
import { closedDaysFrom, summarizeHours } from "@/lib/stores/hours";
import type { PlaceCandidate } from "@/lib/places";

export function StoreRegister() {
  const router = useRouter();
  const [query, setQuery] = useState("");
  const [candidates, setCandidates] = useState<PlaceCandidate[]>([]);
  const [selected, setSelected] = useState<PlaceCandidate | null>(null);
  const [error, setError] = useState("");
  const [searching, startSearch] = useTransition();
  const [saving, startSave] = useTransition();

  function search() {
    setError("");
    setSelected(null);
    // Server Action をボタンから呼ぶときは startTransition の中で呼ぶ
    startSearch(async () => {
      const res = await searchStorePlaces(query);
      const list = res.candidates ?? [];
      setCandidates(list);
      if (list.length === 1) setSelected(list[0]); // 1件だけなら、選ぶ手間を省く
      if (res.error) setError(res.error);
    });
  }

  function save() {
    if (!selected) return;
    setError("");
    startSave(async () => {
      const res = await createStore(selected, query);
      if (res.error || !res.storeId) {
        setError(res.error ?? "お店の登録に失敗しました");
        return;
      }
      // 取れなかった項目があれば、詳細画面で知らせる
      const params = new URLSearchParams();
      if (res.existed) params.set("existed", "1");
      if (res.warning) params.set("warning", res.warning);
      router.push(`/stores/${res.storeId}${params.size ? `?${params}` : ""}`);
    });
  }

  return (
    <div className="space-y-4">
      <section className="card space-y-3">
        <label className="label" htmlFor="store-query">店名と地域名</label>
        <div className="flex gap-2">
          <input
            id="store-query"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            // Enterキーで検索する（日本語の変換中のEnterは除く）
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                e.preventDefault();
                search();
              }
            }}
            className="input"
            placeholder="例：カフェA 三宮"
          />
          <button type="button" onClick={search} disabled={searching || !query.trim()} className="btn shrink-0">
            {searching ? "検索中…" : "検索"}
          </button>
        </div>
        {error && <p className="text-sm text-red-600">⚠️ {error}</p>}

        {candidates.length > 1 && (
          <div className="space-y-2">
            <p className="text-xs text-stone-500">候補が{candidates.length}件見つかりました。登録するお店を選んでください。</p>
            {candidates.map((c) => (
              <button
                key={c.placeId}
                type="button"
                onClick={() => setSelected(c)}
                aria-pressed={selected?.placeId === c.placeId}
                className={`block w-full rounded-lg border p-3 text-left text-sm transition ${
                  selected?.placeId === c.placeId ? "border-stone-900 bg-stone-50" : "border-stone-200 hover:border-stone-400"
                }`}
              >
                <span className="font-semibold">{c.name}</span>
                <span className="mt-0.5 block text-xs text-stone-500">{c.address}</span>
              </button>
            ))}
          </div>
        )}
      </section>

      {selected && (
        <section className="card space-y-3">
          <h2 className="h2">Googleから自動取得した情報</h2>
          <dl className="grid grid-cols-[6rem_1fr] gap-x-3 gap-y-2 text-sm">
            <dt className="text-stone-500">店名</dt>
            <dd>{selected.name}</dd>
            <dt className="text-stone-500">住所</dt>
            <dd>{selected.address || "—"}</dd>
            <dt className="text-stone-500">営業時間</dt>
            <dd>{summarizeHours(selected.openingHours) ?? "—"}</dd>
            <dt className="text-stone-500">定休日</dt>
            <dd>{closedDaysFrom(selected.openingHours) ?? "—"}</dd>
            <dt className="text-stone-500">Webサイト</dt>
            <dd className="break-all">{selected.websiteUrl ?? "—"}</dd>
          </dl>
          <p className="text-xs text-stone-500">
            保存すると、最寄駅と徒歩時間を計算して保存し、続けてAIがお店のインスタとメニュー価格を自動で調べます。
          </p>
          <button type="button" onClick={save} disabled={saving} className="btn">
            {saving ? "保存しています…" : "保存して自動調査を始める"}
          </button>
        </section>
      )}
    </div>
  );
}
