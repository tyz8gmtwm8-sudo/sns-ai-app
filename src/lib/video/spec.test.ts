// 動画編集の指示（spec）を組み立てる関数のテスト
import { describe, expect, it } from "vitest";
import { clipSeconds, rowsToText, safeClipName, saveSheetFromStore, sectionsFromCuts, textToRows } from "./spec";

const cut = (start: number, end: number, scene: string, telop: string) => ({ start, end, scene, shot: "", telop });

describe("sectionsFromCuts", () => {
  it("構成案の行を順番どおりの区切りにし、最初だけタイトルにする", () => {
    const s = sectionsFromCuts([cut(0, 2, "外観", "まるでタイ！？"), cut(2, 5, "店内", ""), cut(5, 8, "料理", "本格タイ料理")]);
    expect(s.map((x) => x.key)).toEqual(["cut1", "cut2", "cut3"]);
    expect(s[0]).toMatchObject({ style: "title", telop: { main: "まるでタイ！？" } });
    expect(s[1].telop).toBeUndefined(); // テロップが空の行は文字を出さない
    expect(s[2].style).toBe("normal");
  });

  it("場面もテロップも空の行は使わない", () => {
    expect(sectionsFromCuts([cut(0, 0, "", ""), cut(0, 2, "外観", "")])).toHaveLength(1);
  });
});

describe("clipSeconds", () => {
  it("構成案の秒数を素材の数で分ける", () => {
    expect(clipSeconds(cut(0, 6, "", ""), 3)).toBe(2);
  });
  it("短すぎ・長すぎは 0.8〜4秒に収める", () => {
    expect(clipSeconds(cut(0, 1, "", ""), 3)).toBe(0.8);
    expect(clipSeconds(cut(0, 10, "", ""), 1)).toBe(4);
  });
  it("秒数が無ければ標準（undefined）", () => {
    expect(clipSeconds(cut(0, 0, "", ""), 2)).toBeUndefined();
    expect(clipSeconds(undefined, 2)).toBeUndefined();
  });
});

describe("saveSheetFromStore", () => {
  it("分かっている項目だけ行にする", () => {
    const sheet = saveSheetFromStore(
      {
        name: "HATENA",
        address: "〒542-0083 大阪府大阪市中央区東心斎橋1-17-2",
        nearest_station: "心斎橋駅",
        walk_minutes: 3,
        opening_hours: null,
        closed_days: "なし",
      },
      "企画名",
    );
    expect(sheet.title).toBe("HATENA");
    expect(sheet.rows).toEqual([
      ["住所", "大阪府大阪市中央区東心斎橋1-17-2"],
      ["アクセス", "心斎橋駅から徒歩3分"],
      ["定休日", "なし"],
    ]);
  });
  it("お店が無ければ企画名をタイトルにする", () => {
    expect(saveSheetFromStore(null, "企画名")).toMatchObject({ title: "企画名", rows: [] });
  });
});

describe("rowsToText / textToRows", () => {
  it("行の文字列と配列を行き来できる", () => {
    const rows: [string, string][] = [["住所", "大阪市"], ["予算", "¥3,000〜¥4,000"]];
    expect(textToRows(rowsToText(rows))).toEqual(rows);
  });
  it("半角コロンも使え、区切りの無い行は無視する", () => {
    expect(textToRows("予算: 3000円\nメモだけの行\n\n")).toEqual([["予算", "3000円"]]);
  });
});

describe("safeClipName", () => {
  it("日本語名を連番にし、拡張子は小文字にする", () => {
    expect(safeClipName("お店の外観.MOV", 3)).toBe("03.mov");
    expect(safeClipName("noext", 0)).toBe("00.mov");
  });
});
