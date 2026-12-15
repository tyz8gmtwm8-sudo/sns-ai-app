"use client";
// 動画編集（素材の動画を選ぶ → 構成案どおりのリール動画を自動で作る）
//
// 流れ：
//   1. video_jobs に「編集の指示（spec）」を保存する
//   2. 素材をブラウザから直接 Storage（raw-clips/<ジョブID>/）へアップロードする（動画は大きいのでサーバーを通さない）
//   3. /api/video-jobs/<ジョブID> に POST → Cloud Run のワーカーが編集を始める
//   4. Realtime（データの変化の通知）で「完成」を受け取り、動画を再生・ダウンロードできるようにする
import { useEffect, useMemo, useRef, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import type { Cut } from "@/lib/types";
import {
  BACKGROUND_SECTION,
  MAX_CLIPS_PER_SECTION,
  MAX_UPLOAD_BYTES,
  clipSeconds,
  rowsToText,
  safeClipName,
  sectionsFromCuts,
  textToRows,
  type SaveSheet,
  type VideoSpec,
} from "@/lib/video/spec";

type JobStatus = "queued" | "processing" | "done" | "error";
type Job = {
  id: string;
  status: JobStatus;
  error?: string | null;
  url?: string | null;
  downloadUrl?: string | null;
  updatedAt?: string; // 最後に状態が変わった時刻
};

// 編集中のまま、これ以上状態が変わらなければ「止まった」とみなす（ワーカーが途中で落ちた場合など）
const STALL_MINUTES = 15;
const isStalled = (job: Job | null, now: number) =>
  !!job?.updatedAt &&
  (job.status === "queued" || job.status === "processing") &&
  now - new Date(job.updatedAt).getTime() > STALL_MINUTES * 60 * 1000;
type Clip = { id: string; file: File; preview: string; section: string; mosaic: boolean }; // mosaic: この素材に顔モザイクをかけるか

type Props = {
  planId: string;
  accountId: string;
  userId: string;
  cuts: Cut[]; // 構成案（場面かテロップが入っている行だけ）
  initialSheet: SaveSheet;
  latestJob: { id: string; status: JobStatus; error: string | null; updatedAt: string } | null;
  aiClassify: boolean; // 「おまかせ（AIが分類）」を出すか（ワーカーに Claude の鍵を入れたら true にする）
};

const STATUS_TEXT: Record<JobStatus, string> = {
  queued: "受付済み（編集の開始待ち）",
  processing: "編集中です（1本あたり1〜2分ほどかかります）",
  done: "完成しました",
  error: "エラーで止まりました",
};

const mb = (bytes: number) => `${Math.round(bytes / 1024 / 1024)}MB`;

export function VideoEditor({ planId, accountId, userId, cuts, initialSheet, latestJob, aiClassify }: Props) {
  const sections = useMemo(() => sectionsFromCuts(cuts), [cuts]);
  const usedCuts = useMemo(() => cuts.filter((c) => c.scene.trim() || c.telop.trim()), [cuts]);

  const inputRef = useRef<HTMLInputElement>(null);
  const [clips, setClips] = useState<Clip[]>([]);
  const [telops, setTelops] = useState<string[]>(() => sections.map((s) => s.telop?.main ?? ""));
  const [sheetTitle, setSheetTitle] = useState(initialSheet.title);
  const [sheetRows, setSheetRows] = useState(rowsToText(initialSheet.rows));
  const [mosaic, setMosaic] = useState(true);
  const [stabilize, setStabilize] = useState(true);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [job, setJob] = useState<Job | null>(latestJob);
  const [now, setNow] = useState(() => Date.now()); // 止まったか判定するための「今」（10秒ごとに更新）

  // 画面を閉じるときに、プレビュー用のURLを片付ける
  const clipsRef = useRef(clips);
  useEffect(() => {
    clipsRef.current = clips;
  }, [clips]);
  useEffect(() => () => clipsRef.current.forEach((c) => URL.revokeObjectURL(c.preview)), []);

  // ---- 進み具合を見張る（Realtime ＋ 念のため10秒ごとの確認） ----
  const jobId = job?.id;
  const jobStatus = job?.status;
  useEffect(() => {
    if (!jobId) return;
    let stopped = false;
    // サーバーから最新の状態（完成していれば動画のURL）をもらう
    const refresh = async () => {
      const res = await fetch(`/api/video-jobs/${jobId}`);
      if (!res.ok || stopped) return;
      const data = await res.json();
      setJob({ id: jobId, status: data.status, error: data.error, url: data.url, downloadUrl: data.downloadUrl, updatedAt: data.updatedAt });
      setNow(Date.now());
    };
    if (jobStatus === "done" || jobStatus === "error") {
      // 完成・エラー済みなら、URLを取りに行くだけ（見張りは不要）
      if (jobStatus === "done") refresh();
      return () => { stopped = true; };
    }
    const supabase = createClient();
    const channel = supabase
      .channel(`video_job_${jobId}`)
      .on("postgres_changes", { event: "UPDATE", schema: "public", table: "video_jobs", filter: `id=eq.${jobId}` }, () => refresh())
      .subscribe();
    const timer = setInterval(refresh, 10_000);
    return () => {
      stopped = true;
      clearInterval(timer);
      supabase.removeChannel(channel);
    };
  }, [jobId, jobStatus]);

  // ---- 素材を選ぶ ----
  function onPick(e: React.ChangeEvent<HTMLInputElement>) {
    const files = Array.from(e.target.files ?? []);
    e.target.value = ""; // 同じファイルを選び直せるようにする
    const tooBig = files.filter((f) => f.size > MAX_UPLOAD_BYTES);
    const ok = files.filter((f) => f.size <= MAX_UPLOAD_BYTES && f.type.startsWith("video/"));
    setError(
      tooBig.length
        ? `50MBを超える動画は送れません（Supabase 無料プランの上限）：${tooBig.map((f) => `${f.name}（${mb(f.size)}）`).join("、")}。iPhoneの写真アプリで短く切ってから選んでください。`
        : "",
    );
    setClips((prev) => [
      ...prev,
      ...ok.map((file) => ({ id: crypto.randomUUID(), file, preview: URL.createObjectURL(file), section: "", mosaic: true })),
    ]);
  }

  function removeClip(id: string) {
    setClips((prev) => {
      const target = prev.find((c) => c.id === id);
      if (target) URL.revokeObjectURL(target.preview);
      return prev.filter((c) => c.id !== id);
    });
  }

  const setSection = (id: string, section: string) =>
    setClips((prev) => prev.map((c) => (c.id === id ? { ...c, section } : c)));
  const setClipMosaic = (id: string, on: boolean) =>
    setClips((prev) => prev.map((c) => (c.id === id ? { ...c, mosaic: on } : c)));

  // 区切りごとの素材の数（3本まで）
  const counts = useMemo(() => {
    const m = new Map<string, number>();
    clips.forEach((c) => m.set(c.section, (m.get(c.section) ?? 0) + 1));
    return m;
  }, [clips]);

  // ---- 送信して編集を始める ----
  async function start() {
    setError("");
    if (!clips.length) return setError("素材の動画を選んでください");
    if (!aiClassify && clips.some((c) => !c.section)) return setError("すべての素材に「どの場面か」を選んでください");
    const over = sections.find((s) => (counts.get(s.key) ?? 0) > MAX_CLIPS_PER_SECTION);
    if (over) return setError(`1つの場面に入れられる素材は${MAX_CLIPS_PER_SECTION}本までです（${over.label || over.key}）`);
    if (!sections.some((s) => counts.get(s.key))) return setError("少なくとも1つの場面に素材を割り当ててください");

    // 編集の指示（spec）を組み立てる
    const spec: VideoSpec = {
      sections: sections.map((s, i) => ({ ...s, telop: telops[i].trim() ? { main: telops[i].trim() } : undefined })),
      save_sheet: { ...initialSheet, title: sheetTitle.trim() || initialSheet.title, rows: textToRows(sheetRows) },
      clips: clips.map((c, i) => {
        const index = sections.findIndex((s) => s.key === c.section);
        return {
          path: safeClipName(c.file.name, i),
          section: c.section || undefined, // 空なら AI が分類する
          duration: index >= 0 ? clipSeconds(usedCuts[index], counts.get(c.section) ?? 1) : undefined,
          mosaic: c.mosaic ? undefined : false, // オフにした素材だけ「かけない」と伝える
        };
      }),
      options: { mosaic_faces: mosaic, stabilize },
    };

    const supabase = createClient();
    try {
      setBusy("編集の指示を保存しています…");
      const { data: created, error: insertError } = await supabase
        .from("video_jobs")
        .insert({ user_id: userId, account_id: accountId, plan_id: planId, spec })
        .select("id")
        .single();
      if (insertError) throw new Error(insertError.message);

      for (const [i, c] of clips.entries()) {
        setBusy(`素材をアップロードしています…（${i + 1}/${clips.length}）`);
        const { error: upError } = await supabase.storage
          .from("raw-clips")
          .upload(`${created.id}/${spec.clips[i].path}`, c.file, { contentType: c.file.type || "video/quicktime" });
        if (upError) throw new Error(`「${c.file.name}」のアップロードに失敗しました: ${upError.message}`);
      }

      setBusy("編集を開始しています…");
      const res = await fetch(`/api/video-jobs/${created.id}`, { method: "POST" });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error ?? `編集の開始に失敗しました（${res.status}）`);
      }
      setJob({ id: created.id, status: "queued", updatedAt: new Date().toISOString() });
      setNow(Date.now());
      // 送った素材は画面から外す（もう一度作るときは選び直す）
      clips.forEach((c) => URL.revokeObjectURL(c.preview));
      setClips([]);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy("");
    }
  }

  const stalled = isStalled(job, now);
  const working = job && (job.status === "queued" || job.status === "processing") && !stalled;

  return (
    <section className="card space-y-6">
      <div>
        <h2 className="h2">🎬 動画を自動で作る</h2>
        <p className="mt-1 text-xs text-stone-500">
          撮った素材を選んで「どの場面か」を選ぶと、構成案の順番・テロップどおりにリール動画（縦型・BGMなし）を作ります。
          手ブレの少ない部分を自動で選び、顔にはモザイクをかけます。BGMはInstagramアプリで付けてください。
        </p>
      </div>

      {/* ---- 作った動画の状態 ---- */}
      {job && (
        <div className="space-y-3 rounded-lg bg-stone-50 p-4">
          <p className="text-sm font-medium">
            {stalled ? (
              `⚠️ ${STALL_MINUTES}分以上進んでいないため、止まった可能性があります。もう一度作ってください。`
            ) : (
              <>
                {working && "⏳ "}
                {job.status === "done" && "✅ "}
                {job.status === "error" && "⚠️ "}
                {STATUS_TEXT[job.status]}
              </>
            )}
          </p>
          {job.status === "error" && job.error && <p className="text-xs text-red-700">{job.error}</p>}
          {job.status === "done" && job.url && (
            <div className="space-y-2">
              <video src={job.url} controls playsInline className="max-h-[480px] rounded-lg bg-black" />
              {job.downloadUrl && (
                <a href={job.downloadUrl} className="btn inline-block">⬇️ 動画をダウンロード</a>
              )}
              <p className="text-xs text-stone-500">
                公開前に、①テロップの位置と改行 ②顔モザイクの漏れ ③店舗情報の文字のはみ出し を目で確認してください。
              </p>
            </div>
          )}
        </div>
      )}

      {sections.length === 0 ? (
        <p className="text-sm text-stone-600">先に「リール構成・撮影リスト」タブで構成案を作ってください。</p>
      ) : (
        <>
          {/* ---- 1. 素材を選ぶ ---- */}
          <div className="space-y-3">
            <p className="label">1. 素材の動画を選び、どの場面か選ぶ（1つの場面に{MAX_CLIPS_PER_SECTION}本まで）</p>
            <input ref={inputRef} type="file" accept="video/*" multiple className="hidden" onChange={onPick} />
            <button type="button" className="btn-outline" disabled={!!busy} onClick={() => inputRef.current?.click()}>
              🎞️ 素材の動画を選ぶ（複数可・1本50MBまで）
            </button>
            {clips.length > 0 && (
              <ul className="space-y-2">
                {clips.map((c) => (
                  <li key={c.id} className="flex items-center gap-3 rounded-lg bg-stone-50 p-2">
                    {/* iPhoneの動画（HEVC）は、ブラウザによってはプレビューが出ないことがあります */}
                    <video src={c.preview} muted playsInline preload="metadata" className="h-24 w-14 shrink-0 rounded bg-stone-200 object-cover" />
                    <div className="min-w-0 flex-1 space-y-1">
                      <p className="truncate text-xs text-stone-500">{c.file.name}（{mb(c.file.size)}）</p>
                      <select className="input" value={c.section} onChange={(e) => setSection(c.id, e.target.value)}>
                        <option value="">{aiClassify ? "おまかせ（AIが分類）" : "どの場面か選んでください"}</option>
                        {sections.map((s, i) => (
                          <option key={s.key} value={s.key}>
                            {i + 1}. {s.label || "（場面の説明なし）"}
                            {s.telop ? `「${s.telop.main}」` : ""}
                          </option>
                        ))}
                        <option value={BACKGROUND_SECTION}>最後の店舗情報の背景に使う</option>
                      </select>
                      {/* 料理だけの素材などはオフにすると、顔以外への誤ったモザイクを防げる */}
                      {mosaic && (
                        <label className="flex items-center gap-1 text-xs text-stone-600">
                          <input type="checkbox" checked={c.mosaic} onChange={(e) => setClipMosaic(c.id, e.target.checked)} />
                          顔モザイク（人が映っていない素材はオフにできます）
                        </label>
                      )}
                    </div>
                    <button type="button" className="text-xs text-stone-500 underline" onClick={() => removeClip(c.id)}>
                      外す
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {/* ---- 2. テロップを確認する ---- */}
          <div className="space-y-2">
            <p className="label">2. テロップを確認する（構成案の順番どおりに入ります。改行もそのまま反映）</p>
            {sections.map((s, i) => (
              <div key={s.key} className="grid gap-2 sm:grid-cols-[10rem_1fr] sm:items-start">
                <p className="text-xs text-stone-600">
                  {i + 1}. {s.label || "（場面の説明なし）"}
                  {i === 0 && <span className="badge ml-1">タイトル</span>}
                  <span className="block text-stone-400">素材 {counts.get(s.key) ?? 0}本</span>
                </p>
                <textarea
                  rows={2}
                  className="input"
                  value={telops[i]}
                  placeholder="（テロップなし）"
                  onChange={(e) => setTelops((prev) => prev.map((t, j) => (j === i ? e.target.value : t)))}
                />
              </div>
            ))}
          </div>

          {/* ---- 3. 最後の店舗情報（保存シート） ---- */}
          <div className="space-y-2">
            <p className="label">3. 最後に出す店舗情報（保存シート）</p>
            <input className="input" value={sheetTitle} onChange={(e) => setSheetTitle(e.target.value)} placeholder="店名" />
            <textarea
              rows={5}
              className="input"
              value={sheetRows}
              onChange={(e) => setSheetRows(e.target.value)}
              placeholder={"住所：大阪市中央区…\n予算：¥3,000〜¥4,000"}
            />
            <p className="text-xs text-stone-500">「ラベル：内容」を1行に1つ（6行まで）。予算などを書き足せます。</p>
          </div>

          {/* ---- 4. オプションと送信 ---- */}
          <div className="space-y-3">
            <div className="flex flex-wrap gap-4 text-sm">
              <label className="flex items-center gap-1">
                <input type="checkbox" checked={mosaic} onChange={(e) => setMosaic(e.target.checked)} /> 顔にモザイクをかける
              </label>
              <label className="flex items-center gap-1">
                <input type="checkbox" checked={stabilize} onChange={(e) => setStabilize(e.target.checked)} /> 手ブレを補正する
              </label>
            </div>
            {error && <p className="text-xs text-red-700">⚠️ {error}</p>}
            <button type="button" className="btn" disabled={!!busy || !!working} onClick={start}>
              {busy || (working ? "編集中です…" : job ? "🎬 もう一度作る" : "🎬 動画を作る")}
            </button>
          </div>
        </>
      )}
    </section>
  );
}
