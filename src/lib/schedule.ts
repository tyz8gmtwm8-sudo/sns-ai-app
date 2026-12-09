// 自動投稿の日時計算（日本時間の20:00）
// サーバー（Vercel）はUTCで動くので、JSTへの変換をここで明示的に行う

const JST_OFFSET_MS = 9 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * 完成報告のタイミングから、自動投稿の予定日時を求める
 * - 日本時間で20:00より前なら、その日の20:00
 * - 20:00ちょうど、または過ぎていれば、翌日の20:00
 */
export function nextAutoPostAt(now: Date): Date {
  // 日本時間での「今日20:00」をUTCの時刻に直す（JST 20:00 = UTC 11:00）
  const jstNow = new Date(now.getTime() + JST_OFFSET_MS);
  const today20Jst = Date.UTC(jstNow.getUTCFullYear(), jstNow.getUTCMonth(), jstNow.getUTCDate(), 20, 0, 0, 0) - JST_OFFSET_MS;
  // 20:00ちょうどは「過ぎた」扱いにして翌日にする
  return new Date(now.getTime() < today20Jst ? today20Jst : today20Jst + DAY_MS);
}

/** 日本時間での日付（年・月・日）を取り出す */
function jstDateParts(d: Date) {
  const jst = new Date(d.getTime() + JST_OFFSET_MS);
  return { y: jst.getUTCFullYear(), m: jst.getUTCMonth(), d: jst.getUTCDate() };
}

/**
 * 予定日時の表示ラベル
 * 例：今日が予定日なら「本日 20:00」、翌日なら「明日 20:00」、それ以外は「12月15日 20:00」
 */
export function autoPostLabel(scheduled: Date, now: Date = new Date()): string {
  const s = jstDateParts(scheduled);
  const n = jstDateParts(now);
  const dayDiff = Math.round((Date.UTC(s.y, s.m, s.d) - Date.UTC(n.y, n.m, n.d)) / DAY_MS);
  if (dayDiff === 0) return "本日 20:00";
  if (dayDiff === 1) return "明日 20:00";
  return `${s.m + 1}月${s.d}日 20:00`;
}

/** 予定日時を日本時間で「2026年12月10日 20:00」の形にする */
export function formatAutoPostAt(scheduled: Date): string {
  return new Intl.DateTimeFormat("ja-JP", {
    timeZone: "Asia/Tokyo",
    year: "numeric",
    month: "long",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(scheduled);
}
