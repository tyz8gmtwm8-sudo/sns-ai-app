"use client";
// お店を選ぶ欄（任意）。ネタの追加と「このネタで投稿を作る」で使う
// - 登録済みのお店から選ぶ
// - 「＋ 新しいお店を探す」を選ぶと、その場で店名を検索して登録できる（登録すると自動調査も始まる）
// 選んだお店のIDは、name の隠し欄（初期値 store_id）でフォームと一緒に送られる
import { useEffect, useRef, useState, useTransition } from "react";
import { createStore, searchStorePlaces } from "@/app/actions/stores";
import { NeedsReviewNote, STORE_STATUS_LABELS } from "./StoreStatusBadge";
import type { PlaceCandidate } from "@/lib/places";
import type { Store } from "@/lib/types";

export type StoreOption = Pick<Store, "id" | "name" | "status" | "confidence" | "research_error">;

const NEW = "__new__"; // 「新しいお店を探す」を選んだときの値

type Props = { stores: StoreOption[]; name?: string; defaultId?: string | null };

export function StoreSelect({ stores, name = "store_id", defaultId }: Props) {
  // その場で登録したお店も、選択肢に足す
  const [options, setOptions] = useState(stores);
  const [selectedId, setSelectedId] = useState(defaultId && stores.some((s) => s.id === defaultId) ? defaultId : "");
  const [query, setQuery] = useState("");
  const [candidates, setCandidates] = useState<PlaceCandidate[]>([]);
  const [error, setError] = useState("");
  const [searching, startSearch] = useTransition();
  const [saving, startSave] = useTransition();
  const selected = options.find((s) => s.id === selectedId);
  const finding = selectedId === NEW;

  // フォームを送ったあと入力欄が空に戻るとき（ネタの追加など）、お店の選択も「選ばない」に戻す
  const boxRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const form = boxRef.current?.closest("form");
    if (!form) return;
    const onReset = () => {
      setSelectedId("");
      setQuery("");
      setCandidates([]);
      setError("");
    };
    form.addEventListener("reset", onReset);
    return () => form.removeEventListener("reset", onReset);
  }, []);

  function search() {
    setError("");
    setCandidates([]);
    // Server Action をボタンから呼ぶときは startTransition の中で呼ぶ
    startSearch(async () => {
      const res = await searchStorePlaces(query);
      setCandidates(res.candidates ?? []);
      if (res.error) setError(res.error);
    });
  }

  function register(c: PlaceCandidate) {
    setError("");
    startSave(async () => {
      const res = await createStore(c, query);
      if (res.error || !res.storeId) {
        setError(res.error ?? "お店の登録に失敗しました");
        return;
      }
      const id = res.storeId;
      // すでに登録済みのお店なら、そのまま選ぶ。新しいお店は「調査中」で選択肢に足す
      setOptions((prev) =>
        prev.some((s) => s.id === id)
          ? prev
          : [{ id, name: c.name, status: "researching", confidence: null, research_error: null }, ...prev],
      );
      setSelectedId(id);
      setCandidates([]);
      setQuery("");
    });
  }

  return (
    <div ref={boxRef} className="space-y-2">
      {/* フォームで送るのは、実際に選んだお店のIDだけ */}
      <input type="hidden" name={name} value={finding ? "" : selectedId} />
      <label className="flex flex-wrap items-center gap-2 text-sm">
        <span className="text-stone-600">🏪 お店</span>
        <select value={selectedId} onChange={(e) => setSelectedId(e.target.value)} className="input w-auto max-w-full py-1">
          <option value="">選ばない</option>
          {options.map((s) => (
            <option key={s.id} value={s.id}>
              {s.status === "confirmed" ? s.name : `${s.name}（${STORE_STATUS_LABELS[s.status]}）`}
            </option>
          ))}
          <option value={NEW}>＋ 新しいお店を探す…</option>
        </select>
      </label>
      {!selectedId && (
        <p className="text-xs text-stone-500">お店を選ぶと、キャプションの最後にインスタ・住所・交通・営業時間が自動で入ります。</p>
      )}

      {/* ---------- その場でお店を探して登録する ---------- */}
      {finding && (
        <div className="space-y-2 rounded-lg border border-stone-200 p-3">
          <div className="flex gap-2">
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              // Enterで検索する（ネタの追加フォームが送られないようにする。日本語の変換中のEnterは除く）
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  if (query.trim()) search();
                }
              }}
              className="input py-1"
              placeholder="店名と地域名（例：カフェA 三宮）"
              aria-label="お店の検索ワード"
            />
            <button type="button" onClick={search} disabled={searching || !query.trim()} className="btn-outline shrink-0 px-3 py-1 text-sm">
              {searching ? "検索中…" : "検索"}
            </button>
          </div>
          {candidates.length > 0 && (
            <div className="space-y-1">
              <p className="text-xs text-stone-500">お店を選ぶと登録され、インスタなどの自動調査が始まります。</p>
              {candidates.map((c) => (
                <button
                  key={c.placeId}
                  type="button"
                  onClick={() => register(c)}
                  disabled={saving}
                  className="block w-full rounded-lg border border-stone-200 p-2 text-left text-sm hover:border-stone-500 disabled:opacity-50"
                >
                  <span className="font-semibold">{c.name}</span>
                  <span className="mt-0.5 block text-xs text-stone-500">{c.address}</span>
                </button>
              ))}
            </div>
          )}
          {saving && <p className="text-xs text-stone-500">登録しています…</p>}
        </div>
      )}
      {error && <p className="text-xs text-red-600">⚠️ {error}</p>}

      {/* ---------- 選んだお店の状態 ---------- */}
      {selected && selected.status !== "confirmed" && (
        <div className="rounded-lg bg-amber-50 p-2">
          {selected.status === "researching" ? (
            <p className="text-xs text-sky-900">⏳ このお店はまだ調査中です。調査が終わると、キャプションのお店情報が自動で更新されます。</p>
          ) : (
            <NeedsReviewNote store={selected} />
          )}
        </div>
      )}
    </div>
  );
}
