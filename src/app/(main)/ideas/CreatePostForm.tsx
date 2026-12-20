// 「このネタで投稿を作る」のフォーム（要望の入力つき）
import { createFromIdea } from "@/app/actions/ideas";
import { ActionForm } from "@/components/ActionForm";
import { InstructionInput } from "@/components/InstructionInput";
import { SubmitButton } from "@/components/SubmitButton";
import { StoreSelect, type StoreOption } from "@/components/stores/StoreSelect";

const CREATE_STEPS = [
  "企画AIがネタと分析の結果を読んでいます…",
  "企画AIが企画をまとめています…",
  "投稿作成AIがキャプション・ハッシュタグを作っています…",
  "動画構成AIがカット割りを作っています…",
  "もう少しで完成です…",
];
const CHIPS = ["リールで", "カルーセルで", "1枚投稿で", "料理のアップ中心", "季節感を出して"];

type Props = { ideaId: string; stores: StoreOption[]; storeId: string | null; showStores: boolean };

export function CreatePostForm({ ideaId, stores, storeId, showStores }: Props) {
  return (
    <ActionForm action={createFromIdea} className="space-y-2" progressSteps={CREATE_STEPS}>
      <input type="hidden" name="idea_id" value={ideaId} />
      {/* お店を選ぶと、キャプションの最後にお店の情報（インスタ・住所・交通・営業時間）が自動で入る */}
      {/* ネタを追加したときに選んだお店を、最初から選んでおく */}
      {showStores && <StoreSelect stores={stores} defaultId={storeId} />}
      {/* 要望の入力欄は、開いたときだけ表示する（閉じていても、入力した要望は一緒に送られる） */}
      <details className="text-sm">
        <summary className="cursor-pointer text-stone-600 hover:text-stone-900">✏️ 要望を伝える（任意）</summary>
        <div className="mt-2">
          <InstructionInput placeholder="例：リールで、断面を最初に見せたい" chips={CHIPS} />
        </div>
      </details>
      <div className="flex flex-wrap items-center gap-2">
        <SubmitButton className="btn">このネタで投稿を作る</SubmitButton>
        <span className="text-xs text-stone-500">企画・キャプション・動画構成をまとめて作ります（1〜2分）</span>
      </div>
    </ActionForm>
  );
}
