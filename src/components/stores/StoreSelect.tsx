"use client";
// 投稿を作るときに、お店を選ぶ欄（任意）
// 要確認のお店も選べるが、選んだときに「要確認」マークと自信度の低い項目を表示する
import { useState } from "react";
import Link from "next/link";
import { NeedsReviewNote, STORE_STATUS_LABELS } from "./StoreStatusBadge";
import type { Store } from "@/lib/types";

export type StoreOption = Pick<Store, "id" | "name" | "status" | "confidence" | "research_error">;

export function StoreSelect({ stores, name = "store_id" }: { stores: StoreOption[]; name?: string }) {
  const [selectedId, setSelectedId] = useState("");
  const selected = stores.find((s) => s.id === selectedId);

  if (!stores.length) {
    return (
      <p className="text-xs text-stone-500">
        🏪 お店を登録しておくと、住所・インスタ・価格をキャプションに自動で入れられます（<Link href="/stores/new" className="underline">お店を登録</Link>）
      </p>
    );
  }

  return (
    <div className="space-y-1">
      <label className="flex flex-wrap items-center gap-2 text-sm">
        <span className="text-stone-600">🏪 お店</span>
        <select name={name} value={selectedId} onChange={(e) => setSelectedId(e.target.value)} className="input w-auto py-1">
          <option value="">選ばない</option>
          {stores.map((s) => (
            <option key={s.id} value={s.id}>
              {s.status === "confirmed" ? s.name : `${s.name}（${STORE_STATUS_LABELS[s.status]}）`}
            </option>
          ))}
        </select>
      </label>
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
