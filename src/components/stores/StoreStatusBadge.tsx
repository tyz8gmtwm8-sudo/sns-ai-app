// お店のステータスの印（調査中／要確認／確定）と、自信度の低い項目の表示
import { lowConfidenceItems } from "@/lib/stores/research-result";
import type { Store } from "@/lib/types";

export const STORE_STATUS_LABELS: Record<Store["status"], string> = {
  researching: "調査中",
  needs_review: "要確認",
  confirmed: "確定",
};

const STYLES: Record<Store["status"], string> = {
  researching: "bg-sky-100 text-sky-900",
  needs_review: "bg-amber-100 text-amber-900",
  confirmed: "bg-emerald-100 text-emerald-900",
};

export function StoreStatusBadge({ status }: { status: Store["status"] }) {
  return (
    <span className={`badge ${STYLES[status]}`}>
      {status === "needs_review" && "⚠️ "}
      {status === "researching" ? "調査中…" : STORE_STATUS_LABELS[status]}
    </span>
  );
}

/** 要確認のお店で、確認が必要な項目（自信度が低い・見つからなかった・調査エラー）を一行で表示する */
export function NeedsReviewNote({ store }: { store: Pick<Store, "status" | "confidence" | "research_error"> }) {
  if (store.status !== "needs_review") return null;
  const items = lowConfidenceItems(store.confidence);
  return (
    <p className="text-xs text-amber-800">
      ⚠️ 要確認：
      {store.research_error ? "自動調査ができませんでした。手で入力してください" : `${items.join("・")}の自信度が低いか、見つかりませんでした`}
    </p>
  );
}
