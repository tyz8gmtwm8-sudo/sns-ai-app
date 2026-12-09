"use client";
// キャプションタブで、登録済みのお店を選んでキャプションに入れる部品
// 選ぶと企画とお店が結びつき、お店の調査・修正・確定のたびにキャプションのお店情報も自動で更新される
import { useState, useTransition } from "react";
import Link from "next/link";
import { setPlanStore } from "@/app/actions/plans";
import { NeedsReviewNote } from "./StoreStatusBadge";
import { STORE_STATUS_LABELS } from "./StoreStatusBadge";
import type { StoreOption } from "./StoreSelect";

type Props = { planId: string; stores: StoreOption[]; currentId: string | null };

export function PlanStorePicker({ planId, stores, currentId }: Props) {
  const [selectedId, setSelectedId] = useState(currentId ?? "");
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [pending, startTransition] = useTransition();
  const current = stores.find((s) => s.id === currentId);
  const changed = selectedId !== (currentId ?? "");

  function apply() {
    setError("");
    setMessage("");
    startTransition(async () => {
      const res = await setPlanStore(planId, selectedId);
      if (res?.error) setError(res.error);
      else setMessage(res?.message ?? "");
    });
  }

  return (
    <div className="mt-3 space-y-2 rounded-lg bg-stone-50 p-3">
      <p className="label">🏪 お店の情報をキャプションに入れる</p>
      {stores.length ? (
        <div className="flex flex-wrap items-center gap-2">
          <select value={selectedId} onChange={(e) => setSelectedId(e.target.value)} className="input w-auto" disabled={pending}>
            <option value="">選ばない</option>
            {stores.map((s) => (
              <option key={s.id} value={s.id}>
                {s.status === "confirmed" ? s.name : `${s.name}（${STORE_STATUS_LABELS[s.status]}）`}
              </option>
            ))}
          </select>
          <button type="button" onClick={apply} disabled={pending || !changed} className="btn-outline shrink-0">
            {pending ? "反映しています…" : "キャプションに反映"}
          </button>
          {current && (
            <Link href={`/stores/${current.id}`} className="text-xs text-stone-500 underline">お店の情報を確認・修正</Link>
          )}
        </div>
      ) : (
        <p className="text-xs text-stone-500">
          まだお店が登録されていません。<Link href="/stores/new" className="underline">お店を登録</Link>すると、ここで選べます。
        </p>
      )}

      {/* 選んでいるお店が要確認・調査中なら、その印を出す */}
      {current?.status === "needs_review" && <NeedsReviewNote store={current} />}
      {current?.status === "researching" && (
        <p className="text-xs text-sky-900">⏳ このお店はまだ調査中です。調査が終わると、キャプションのお店情報が自動で更新されます。</p>
      )}
      <p className="text-xs text-stone-500">お店の情報は、本文の最後（ハッシュタグの手前）に入ります。</p>
      {error && <p className="text-xs text-red-700">⚠️ {error}</p>}
      {message && !pending && <p className="text-xs text-emerald-700">{message}</p>}
    </div>
  );
}
