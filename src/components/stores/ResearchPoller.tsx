"use client";
// 自動調査が終わるのを待つ部品
// 「調査中」のあいだ数秒ごとに状態を確かめ、変わったら画面を最新にする
import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { getStoreStatus } from "@/app/actions/stores";

const INTERVAL_MS = 4000;
// 待つのは最大10分まで（止まったお店は、毎日の定期実行で拾い直す）
const MAX_WAIT_MS = 10 * 60 * 1000;

export function ResearchPoller({ storeId }: { storeId: string }) {
  const router = useRouter();

  useEffect(() => {
    const started = Date.now();
    let stopped = false;
    const timer = setInterval(async () => {
      if (stopped) return;
      if (Date.now() - started > MAX_WAIT_MS) {
        clearInterval(timer);
        return;
      }
      const status = await getStoreStatus(storeId).catch(() => null);
      if (status && status !== "researching") {
        stopped = true;
        clearInterval(timer);
        router.refresh(); // 調査結果を表示する
      }
    }, INTERVAL_MS);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [storeId, router]);

  return (
    <p className="flex items-center gap-2 rounded-lg bg-sky-50 p-3 text-sm text-sky-900">
      <span className="inline-block h-3 w-3 animate-spin rounded-full border-2 border-sky-700 border-t-transparent" />
      調査中…（AIがお店のインスタとメニュー価格を調べています。1〜3分ほどかかります。この画面を閉じても調査は続きます）
    </p>
  );
}
