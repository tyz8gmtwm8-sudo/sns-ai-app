// 営業時間の変換・定休日・要約（キャプション用）
// Google Places API の営業時間（periods）を、曜日ごとの形にして扱う
import type { OpeningDay, TimeRange } from "@/lib/types";

const DAY_NAMES = ["日", "月", "火", "水", "木", "金", "土"];
// 表示は月曜はじまりにする（日本の店の書き方に合わせる）
const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0];

/** Places API が返す営業時間の1区間（close が無いのは24時間営業） */
export type PlacePeriod = {
  open?: { day?: number; hour?: number; minute?: number };
  close?: { day?: number; hour?: number; minute?: number };
};

const hhmm = (hour = 0, minute = 0) => `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;

/** Places API の periods → 曜日ごとの営業時間（0=日曜〜6=土曜の7日分） */
export function toOpeningHours(periods: PlacePeriod[] | undefined): OpeningDay[] | null {
  if (!periods?.length) return null; // 営業時間の情報がない
  const days: OpeningDay[] = [0, 1, 2, 3, 4, 5, 6].map((day) => ({ day, ranges: [] }));
  for (const p of periods) {
    if (!p.open) continue;
    const day = p.open.day ?? 0;
    // close が無い＝24時間営業（Googleの決まり）
    if (!p.close) {
      for (const d of days) d.ranges.push({ open: "00:00", close: "24:00" });
      break;
    }
    days[day]?.ranges.push({ open: hhmm(p.open.hour, p.open.minute), close: hhmm(p.close.hour, p.close.minute) });
  }
  for (const d of days) d.ranges.sort((a, b) => a.open.localeCompare(b.open));
  return days;
}

/** 営業時間がない曜日を「火曜定休」「月・火曜定休」にする（分からないときは null） */
export function closedDaysFrom(hours: OpeningDay[] | null): string | null {
  if (!hours?.length) return null;
  const closed = WEEK_ORDER.filter((d) => !hours.find((h) => h.day === d)?.ranges.length);
  if (!closed.length) return "無休";
  if (closed.length === 7) return null; // 全部休み＝データがおかしいので出さない
  return `${closed.map((d) => DAY_NAMES[d]).join("・")}曜定休`;
}

// "02:00" → "2:00"（先頭の0を取って読みやすくする）
const short = (t: string) => t.replace(/^0(\d)/, "$1");
const rangeText = (ranges: TimeRange[]) =>
  ranges.map((r) => (r.open === "00:00" && r.close === "24:00" ? "24時間営業" : `${short(r.open)}〜${short(r.close)}`)).join("、");

/** 曜日のまとまりを「月〜金」「土日」「月・水」のように書く */
function dayGroupText(days: number[]) {
  const idx = days.map((d) => WEEK_ORDER.indexOf(d)).sort((a, b) => a - b);
  const consecutive = idx.every((v, i) => i === 0 || v === idx[i - 1] + 1);
  const names = idx.map((i) => DAY_NAMES[WEEK_ORDER[i]]);
  if (names.length >= 3 && consecutive) return `${names[0]}〜${names[names.length - 1]}`;
  return names.join(names.length === 2 && consecutive ? "" : "・");
}

/**
 * キャプション用の営業時間の要約
 * - 営業日が全部同じ時間 → 「11:00〜20:00」
 * - 曜日で違う → 「月〜金 11:00〜20:00／土日 10:00〜21:00」
 * - 情報がない → null
 */
export function summarizeHours(hours: OpeningDay[] | null): string | null {
  if (!hours?.length) return null;
  // 同じ時間帯の曜日をまとめる（月曜はじまりの順で）
  const groups = new Map<string, number[]>();
  for (const d of WEEK_ORDER) {
    const ranges = hours.find((h) => h.day === d)?.ranges ?? [];
    if (!ranges.length) continue; // 定休日は別の項目（closed_days）で出す
    const key = rangeText(ranges);
    groups.set(key, [...(groups.get(key) ?? []), d]);
  }
  if (!groups.size) return null;
  if (groups.size === 1) return [...groups.keys()][0];
  return [...groups.entries()].map(([time, days]) => `${dayGroupText(days)} ${time}`).join("／");
}
