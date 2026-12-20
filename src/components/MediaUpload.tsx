"use client";
// 完成メディア（動画・画像）の選択欄
// 動画は大きいので、サーバーを経由せずブラウザから直接Supabase Storageへ保存する
// （サムネと同じバケット・同じ「アカウントID/ファイル名」の形。保存先パスだけをフォームで送る）
import { useRef, useState } from "react";
import { createClient } from "@/lib/supabase/client";

type Props = {
  accountId: string; // 保存先フォルダ（チームのメンバーで共有する）
  planId: string;
  multiple?: boolean; // カルーセルのときは複数選べる
};

type Uploaded = { path: string; name: string };

export function MediaUpload({ accountId, planId, multiple }: Props) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [uploaded, setUploaded] = useState<Uploaded[]>([]);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState("");

  async function onChange(e: React.ChangeEvent<HTMLInputElement>) {
    const files = Array.from(e.target.files ?? []);
    e.target.value = ""; // 同じファイルを選び直せるようにする
    if (!files.length) return;
    setError("");
    setUploading(true);
    const supabase = createClient();
    const next: Uploaded[] = multiple ? [...uploaded] : [];
    for (const [i, file] of files.entries()) {
      if (!file.type.startsWith("video/") && !file.type.startsWith("image/")) {
        setError("動画か画像のファイルを選んでください");
        continue;
      }
      const ext = file.name.split(".").pop() || (file.type.startsWith("video/") ? "mp4" : "jpg");
      const path = `${accountId}/${planId}-media-${Date.now()}-${i}.${ext}`;
      const { error: upError } = await supabase.storage.from("thumbnails").upload(path, file, { contentType: file.type });
      if (upError) {
        setError(`保存に失敗しました: ${upError.message}`);
        continue;
      }
      next.push({ path, name: file.name });
      if (!multiple) break;
    }
    setUploaded(next);
    setUploading(false);
  }

  async function remove(target: Uploaded) {
    const supabase = createClient();
    await supabase.storage.from("thumbnails").remove([target.path]);
    setUploaded((prev) => prev.filter((u) => u.path !== target.path));
  }

  return (
    <div className="space-y-2">
      {/* 送信するのは保存先パスだけ（ファイル本体はStorageに保存済み） */}
      {uploaded.map((u) => (
        <input key={u.path} type="hidden" name="media_paths" value={u.path} />
      ))}
      <div className="rounded-xl border-2 border-dashed border-stone-300 bg-stone-50 p-5 text-center hover:border-stone-500">
        <input
          ref={inputRef}
          id="media"
          type="file"
          accept="video/*,image/*"
          multiple={multiple}
          className="hidden"
          onChange={onChange}
        />
        <button type="button" className="btn-outline" disabled={uploading} onClick={() => inputRef.current?.click()}>
          {uploading ? "保存しています…" : multiple ? "🎬 動画・画像を選ぶ（複数可）" : "🎬 完成した動画・画像を選ぶ"}
        </button>
        <p className="mt-2 text-xs text-stone-500">選ぶとそのまま保存されます。自動投稿には、このメディアが必要です。</p>
      </div>
      {error && <p className="text-xs text-red-700">⚠️ {error}</p>}
      {uploaded.length > 0 && (
        <ul className="space-y-1">
          {uploaded.map((u) => (
            <li key={u.path} className="flex items-center gap-2 text-sm">
              <span className="text-emerald-700">✓ 保存済み</span>
              <span className="min-w-0 flex-1 truncate">{u.name}</span>
              <button type="button" className="text-xs text-stone-500 underline" onClick={() => remove(u)}>
                取り消す
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
