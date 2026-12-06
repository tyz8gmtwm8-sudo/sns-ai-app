"use client";
// ハッシュタグ候補をボタンで並べ、タップでキャプションに入れるタグ（最大5つ）を選び直す部品
// 選ぶたびに、キャプションの最後のハッシュタグ行が書き換わって保存される
import { useState, useTransition } from "react";
import { setCaptionTags } from "@/app/actions/plans";
import { CAPTION_TAG_LIMIT } from "@/lib/caption-tags";
import type { Hashtags } from "@/lib/types";

const SIZES = [
  { key: "large", label: "大規模" },
  { key: "medium", label: "中規模" },
  { key: "small", label: "小規模" },
] as const;

type Props = {
  planId: string;
  candidates: Hashtags | null;
  selected: string[]; // 今キャプションに入っているタグ
};

export function HashtagPicker({ planId, candidates, selected: initial }: Props) {
  const [selected, setSelected] = useState(initial);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [pending, startTransition] = useTransition();

  const all = SIZES.flatMap((s) => candidates?.[s.key] ?? []);
  // 候補にはないけれどキャプションに入っているタグ（手で書き足したもの・再生成で候補から消えたもの）
  const others = selected.filter((t) => !all.includes(t));
  const count = (key: keyof Hashtags) => selected.filter((t) => candidates?.[key]?.includes(t)).length;

  function toggle(tag: string) {
    setError("");
    setMessage("");
    const next = selected.includes(tag) ? selected.filter((t) => t !== tag) : [...selected, tag];
    if (next.length > CAPTION_TAG_LIMIT) {
      setError(`選べるのは${CAPTION_TAG_LIMIT}個までです。先にどれかを外してください。`);
      return;
    }
    const before = selected;
    setSelected(next); // 先に見た目を変えて、保存は後ろで行う
    startTransition(async () => {
      const res = await setCaptionTags(planId, next);
      if (res?.error) {
        setSelected(before); // 保存に失敗したら元に戻す
        setError(res.error);
      } else {
        setMessage(res?.message ?? "");
      }
    });
  }

  const chip = (tag: string) => {
    const on = selected.includes(tag);
    return (
      <button
        key={tag}
        type="button"
        onClick={() => toggle(tag)}
        disabled={pending}
        aria-pressed={on}
        className={`rounded-full border px-3 py-1 text-xs transition disabled:opacity-60 ${
          on ? "border-stone-900 bg-stone-900 text-white" : "border-stone-300 bg-white text-stone-700 hover:border-stone-500"
        }`}
      >
        #{tag}
      </button>
    );
  };

  return (
    <div className="mt-3 rounded-lg bg-stone-50 p-3">
      <p className="text-sm font-semibold">キャプションに入れるタグ（{selected.length}/{CAPTION_TAG_LIMIT}）</p>
      <p className="mt-1 text-xs text-stone-500">
        タップで選ぶ・外すと、キャプションの最後のハッシュタグがすぐに書き換わります。
        （今：大{count("large")}・中{count("medium")}・小{count("small")}）
      </p>
      <div className="mt-3 space-y-2">
        {SIZES.map((s) => (
          <div key={s.key}>
            <p className="text-xs text-stone-500">{s.label}</p>
            <div className="mt-1 flex flex-wrap gap-1.5">{(candidates?.[s.key] ?? []).map(chip)}</div>
          </div>
        ))}
        {others.length > 0 && (
          <div>
            <p className="text-xs text-stone-500">候補にないタグ（キャプションに入っているもの）</p>
            <div className="mt-1 flex flex-wrap gap-1.5">{others.map(chip)}</div>
          </div>
        )}
      </div>
      {pending && <p className="mt-2 text-xs text-stone-500">保存しています…</p>}
      {error && <p className="mt-2 text-xs text-red-600">{error}</p>}
      {!pending && message && <p className="mt-2 text-xs text-green-700">{message}</p>}
    </div>
  );
}
