"use client";
// ハッシュタグ候補をボタンで並べ、キャプションに入れるタグ（最大5つ）を選び直す部品
// タップで選ぶ・外す → 「編集を保存」を押すと、キャプションの最後のハッシュタグ行が書き換わる
import { useState, useTransition } from "react";
import { setCaptionTags } from "@/app/actions/plans";
import { CAPTION_TAG_LIMIT } from "@/lib/caption-tags";
import type { Hashtags } from "@/lib/types";

const SIZES = [
  { key: "large", label: "大規模（100万件以上）" },
  { key: "medium", label: "中規模（10万〜100万件）" },
  { key: "small", label: "小規模・ニッチ（10万件未満）" },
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
  // 保存していない変更があるか
  const changed = selected.join(" ") !== initial.join(" ");

  // タップは選ぶ・外すだけ（保存はしない）
  function toggle(tag: string) {
    setError("");
    setMessage("");
    if (selected.includes(tag)) {
      setSelected(selected.filter((t) => t !== tag));
    } else if (selected.length >= CAPTION_TAG_LIMIT) {
      setError(`選べるのは${CAPTION_TAG_LIMIT}個までです。先にどれかを外してください。`);
    } else {
      setSelected([...selected, tag]);
    }
  }

  // 「編集を保存」でキャプションに反映する
  function save() {
    setError("");
    setMessage("");
    startTransition(async () => {
      const res = await setCaptionTags(planId, selected);
      if (res?.error) setError(res.error);
      else setMessage(res?.message ?? "");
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
    <div className="mt-3">
      <p className="text-sm font-semibold">
        キャプションに入れるタグ（{selected.length}/{CAPTION_TAG_LIMIT}）
        <span className="ml-2 text-xs font-normal text-stone-500">
          大{count("large")}・中{count("medium")}・小{count("small")}
        </span>
      </p>
      <p className="mt-1 text-xs text-stone-500">タップで選ぶ・外して、「編集を保存」を押すとキャプションの最後のハッシュタグが書き換わります。</p>
      <div className="mt-3 space-y-3">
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
      <button type="button" onClick={save} disabled={pending} className="btn-outline mt-4">
        {pending ? "保存しています…" : "編集を保存"}
      </button>
      {changed && !pending && !message && <p className="mt-2 text-xs text-amber-700">まだ保存されていません。</p>}
      {error && <p className="mt-2 text-sm text-red-600">⚠️ {error}</p>}
      {message && !pending && <p className="mt-2 text-sm text-emerald-700">{message}</p>}
    </div>
  );
}
