"use client";
// お店の画面の「インスタを探す」（museが作ったキャプション画面のインスタ探しを、お店の画面に移したもの）
// AI（Gemini＋Google検索）が候補を出す → 人がリンクを開いて確かめて「これにする」を押す
// 選んだアカウントはお店に保存され、このお店を使っている投稿のキャプションの「インスタ」欄にも自動で入る
import { useState, useTransition } from "react";
import { findInstagramForStore, setStoreInstagram, type InstagramSearchResult } from "@/app/actions/stores";

export function InstagramFinder({ storeId }: { storeId: string }) {
  const [result, setResult] = useState<InstagramSearchResult | null>(null);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [searching, startSearch] = useTransition();
  const [saving, startSave] = useTransition();

  function search() {
    setResult(null);
    setMessage("");
    setError("");
    // Server Action をボタンから呼ぶときは startTransition の中で呼ぶ
    startSearch(async () => setResult(await findInstagramForStore(storeId)));
  }

  function pick(username: string) {
    setMessage("");
    setError("");
    startSave(async () => {
      const res = await setStoreInstagram(storeId, username);
      if (res?.error) setError(res.error);
      else {
        setMessage(res?.message ?? "");
        setResult(null);
      }
    });
  }

  return (
    <div className="space-y-2">
      <button type="button" onClick={search} disabled={searching} className="btn-outline text-xs">
        {searching ? "AIがGoogle検索で探しています…（10〜30秒）" : "🔍 Geminiでインスタを探す"}
      </button>
      {result?.error && <p className="text-xs text-red-700">⚠️ {result.error}</p>}
      {error && <p className="text-xs text-red-700">⚠️ {error}</p>}
      {message && <p className="text-xs text-emerald-700">{message}</p>}

      {/* AIが見つけた候補 */}
      {result?.candidates && (
        <div className="space-y-1">
          <p className="text-xs text-amber-800">
            ⚠️ AIの検索結果なので、間違っている場合があります。リンクを開いて、お店の公式アカウントか確認してから選んでください。
          </p>
          <p className="text-xs text-stone-500">「これにする」を押すと、このお店に保存され、このお店を使っている投稿のキャプションの「インスタ」欄にも入ります。</p>
          {result.candidates.map((c) => (
            <div key={c.username} className="flex items-start gap-2 rounded-lg border border-stone-200 p-2 text-sm">
              <div className="min-w-0 flex-1">
                <a href={`https://www.instagram.com/${c.username}/`} target="_blank" rel="noopener noreferrer" className="font-medium hover:underline">
                  @{c.username} ↗
                </a>
                {result.canVerify && (
                  <span className={`ml-2 badge ${c.profile ? "bg-emerald-100 text-emerald-900" : "bg-stone-100 text-stone-600"}`}>
                    {c.profile ? "✓ 実在を確認" : "確認できず"}
                  </span>
                )}
                {c.profile?.name && <span className="block text-xs text-stone-700">{c.profile.name}</span>}
                {c.profile?.biography && <span className="block line-clamp-2 text-xs text-stone-500">{c.profile.biography}</span>}
                {c.reason && <span className="block text-xs text-stone-500">理由：{c.reason}</span>}
              </div>
              <button type="button" onClick={() => pick(c.username)} disabled={saving} className="btn-outline shrink-0 text-xs">
                これにする
              </button>
            </div>
          ))}
          {!result.canVerify && (
            <p className="text-xs text-stone-500">設定画面でInstagram連携をすると、候補のアカウントが本当にあるかも確認できます。</p>
          )}
        </div>
      )}
    </div>
  );
}
