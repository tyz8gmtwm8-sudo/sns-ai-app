// テンプレート関数（お店ブロック）と、営業時間・定休日の処理のテスト
import { describe, expect, it } from "vitest";
import { buildStoreBlock, putStoreBlock, shortAddress, stripStoreInfoFromBody } from "./caption";
import { closedDaysFrom, summarizeHours, toOpeningHours } from "./hours";
import type { OpeningDay } from "@/lib/types";

// 曜日ごとの営業時間を作るための小さな関数（day: 0=日〜6=土）
const week = (f: (day: number) => [string, string][]): OpeningDay[] =>
  [0, 1, 2, 3, 4, 5, 6].map((day) => ({ day, ranges: f(day).map(([open, close]) => ({ open, close })) }));

const full = {
  name: "カフェA",
  instagram_account: "@cafe_a_kobe",
  address: "〒650-0021 兵庫県神戸市中央区三宮町1-1-1",
  nearest_station: "三宮駅",
  walk_minutes: 4,
  menu_prices: [
    { label: "ランチ", price: "¥1,800〜" },
    { label: "パフェ", price: "¥1,200" },
  ],
  // 火曜定休、他は 11:00〜20:00
  opening_hours: week((d) => (d === 2 ? [] : [["11:00", "20:00"]])),
  closed_days: "火曜定休",
};

describe("buildStoreBlock（お店ブロックのテンプレート）", () => {
  const LINE = "──────────────────";

  it("グルメの型と同じ、区切り線の囲み（インスタ・住所・交通・営業時間）になる（価格は載せない）", () => {
    expect(buildStoreBlock(full)).toBe(
      [
        LINE,
        "インスタ　@cafe_a_kobe",
        "住所　兵庫県神戸市中央区三宮町1-1-1",
        "交通　三宮駅から徒歩4分",
        "営業時間　11:00〜20:00 ※火曜定休",
        LINE,
      ].join("\n"),
    );
    expect(buildStoreBlock(full)).not.toContain("¥");
  });

  it("住所の先頭の郵便番号（全角も）を取る", () => {
    expect(shortAddress("〒650-0004 兵庫県神戸市")).toBe("兵庫県神戸市");
    expect(shortAddress("〒６５０-０００４ 兵庫県神戸市")).toBe("兵庫県神戸市");
    expect(shortAddress("兵庫県神戸市")).toBe("兵庫県神戸市");
    expect(shortAddress(null)).toBe("");
  });

  it("分からない項目は【要確認】にする（行は消さない）", () => {
    const block = buildStoreBlock({
      ...full,
      instagram_account: null,
      address: null,
      nearest_station: null,
      walk_minutes: null,
      opening_hours: null,
      closed_days: null,
    });
    expect(block).toBe([LINE, "インスタ　@【要確認】", "住所　【要確認】", "交通　【要確認】", "営業時間　【要確認】", LINE].join("\n"));
  });

  it("営業時間だけ・定休日だけのとき", () => {
    expect(buildStoreBlock({ ...full, closed_days: null })).toContain("営業時間　11:00〜20:00\n");
    expect(buildStoreBlock({ ...full, opening_hours: null })).toContain("営業時間　【要確認】 ※火曜定休");
  });

  it("駅はあるが徒歩が分からないときは駅名だけ", () => {
    expect(buildStoreBlock({ ...full, walk_minutes: null })).toContain("交通　三宮駅\n");
  });
});

describe("putStoreBlock（キャプションへの差し込み）", () => {
  const block = buildStoreBlock(full);

  it("本文 → お店ブロック → ハッシュタグ行 の順に並ぶ", () => {
    const caption = putStoreBlock("本文です\n\n保存してね\n\n#神戸カフェ #三宮ランチ", block);
    expect(caption).toBe(`本文です\n\n保存してね\n\n${block}\n\n#神戸カフェ #三宮ランチ`);
  });

  it("2回目は、前のお店ブロックを入れ替える（増えない）", () => {
    const once = putStoreBlock("本文です\n\n#タグ", block);
    const updated = putStoreBlock(once, buildStoreBlock({ ...full, walk_minutes: 6 }));
    expect(updated.match(/インスタ　/g)).toHaveLength(1);
    expect(updated).toContain("徒歩6分");
    expect(updated.endsWith("#タグ")).toBe(true);
  });

  it("ハッシュタグがまだないときも、末尾にタグを入れる余地を残す（お店ブロックで終わる）", () => {
    expect(putStoreBlock("本文です", block)).toBe(`本文です\n\n${block}`);
  });

  it("空のブロックを渡すと、お店ブロックを外す", () => {
    const withBlock = putStoreBlock("本文です\n\n#タグ", block);
    expect(putStoreBlock(withBlock, "")).toBe("本文です\n\n#タグ");
  });
});

describe("stripStoreInfoFromBody（AIが書いたお店の情報を取り除く）", () => {
  it("区切り線の囲みだけを取り除き、先頭の📍の行は残す", () => {
    const body = ["📍 カフェA｜兵庫/三宮", "本文です", "──────\nインスタ　@x\n住所　神戸市\n──────"].join("\n\n");
    expect(stripStoreInfoFromBody(body)).toBe("📍 カフェA｜兵庫/三宮\n\n本文です");
  });

  it("📍の行があるキャプションでも、お店ブロックは最後の囲みだけを入れ替える", () => {
    const caption = putStoreBlock("📍 カフェA｜兵庫/三宮\n\n本文です", buildStoreBlock(full));
    expect(caption.startsWith("📍 カフェA｜兵庫/三宮\n\n本文です\n\n──")).toBe(true);
  });
});

describe("営業時間・定休日", () => {
  it("Places API の periods を曜日ごとの形にする（夜は翌日の閉店時刻もそのまま）", () => {
    const hours = toOpeningHours([
      { open: { day: 1, hour: 11, minute: 0 }, close: { day: 1, hour: 15, minute: 0 } },
      { open: { day: 1, hour: 17, minute: 30 }, close: { day: 2, hour: 1, minute: 0 } },
    ]);
    expect(hours?.[1].ranges).toEqual([
      { open: "11:00", close: "15:00" },
      { open: "17:30", close: "01:00" },
    ]);
    expect(hours?.[0].ranges).toEqual([]);
  });

  it("close がないのは24時間営業", () => {
    const hours = toOpeningHours([{ open: { day: 0, hour: 0, minute: 0 } }]);
    expect(summarizeHours(hours)).toBe("24時間営業");
    expect(closedDaysFrom(hours)).toBe("無休");
  });

  it("営業時間のない曜日を「◯曜定休」にする（月曜はじまりの順）", () => {
    expect(closedDaysFrom(week((d) => (d === 2 ? [] : [["11:00", "20:00"]])))).toBe("火曜定休");
    expect(closedDaysFrom(week((d) => (d === 0 || d === 1 ? [] : [["11:00", "20:00"]])))).toBe("月・日曜定休");
  });

  it("営業時間の情報がなければ定休日も出さない", () => {
    expect(closedDaysFrom(null)).toBeNull();
    expect(toOpeningHours(undefined)).toBeNull();
  });

  it("曜日で時間が違えば、まとめて書く", () => {
    const hours = week((d) => (d === 0 || d === 6 ? [["10:00", "21:00"]] : [["11:00", "20:00"]]));
    expect(summarizeHours(hours)).toBe("月〜金 11:00〜20:00／土日 10:00〜21:00");
  });

  it("お昼と夜で分かれるお店は「、」でつなぐ", () => {
    const hours = week(() => [
      ["11:30", "14:00"],
      ["17:00", "22:00"],
    ]);
    expect(summarizeHours(hours)).toBe("11:30〜14:00、17:00〜22:00");
  });
});
