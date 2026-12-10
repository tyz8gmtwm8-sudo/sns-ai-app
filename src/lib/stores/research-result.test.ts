// 調査結果のJSON検証と、自信度によるステータス判定のテスト
import { describe, expect, it } from "vitest";
import { decideStatus, lowConfidenceItems, parseResearchResult } from "./research-result";

const valid = {
  instagram_account: "@cafe_a_kobe",
  menu_prices: [{ label: "ランチ", price: "¥1,800〜" }],
  source_urls: ["https://cafe-a.example.com/menu"],
  confidence: { instagram: "high", prices: "high" },
};
const json = (v: unknown) => JSON.stringify(v);

describe("parseResearchResult（JSONの検証）", () => {
  it("正しい形ならそのまま読める", () => {
    expect(parseResearchResult(json(valid))).toEqual(valid);
  });

  it("```json の囲みや前後の文章があっても読める", () => {
    expect(parseResearchResult("結果です\n```json\n" + json(valid) + "\n```")).toEqual(valid);
  });

  it("JSONがなければエラー", () => {
    expect(() => parseResearchResult("見つかりませんでした")).toThrow("JSONが見つかりません");
  });

  it("instagram_account が @ から始まらなければエラー", () => {
    expect(() => parseResearchResult(json({ ...valid, instagram_account: "cafe_a_kobe" }))).toThrow("instagram_account");
  });

  it("instagram_account に使えない文字があればエラー", () => {
    expect(() => parseResearchResult(json({ ...valid, instagram_account: "@cafe-a" }))).toThrow("instagram_account");
  });

  it("menu_prices が10件を超えたらエラー", () => {
    const prices = Array.from({ length: 11 }, (_, i) => ({ label: `メニュー${i}`, price: "¥500" }));
    expect(() => parseResearchResult(json({ ...valid, menu_prices: prices }))).toThrow("menu_prices");
  });

  it("menu_prices の label・price が文字列でなければエラー", () => {
    expect(() => parseResearchResult(json({ ...valid, menu_prices: [{ label: "ランチ", price: 1800 }] }))).toThrow("menu_prices");
  });

  it("confidence が high / low / null 以外ならエラー", () => {
    expect(() => parseResearchResult(json({ ...valid, confidence: { instagram: "medium", prices: "high" } }))).toThrow("confidence");
  });

  it("https 以外の出典URLは取り除く（全体は失敗にしない）", () => {
    const r = parseResearchResult(
      json({ ...valid, source_urls: ["http://a.example.com", "https://b.example.com/x", "javascript:alert(1)", "https:/broken"] }),
    );
    expect(r.source_urls).toEqual(["https://b.example.com/x"]);
  });

  it("見つからなかった項目は、自信度も null にそろえる（推測で埋めない）", () => {
    const r = parseResearchResult(
      json({ ...valid, instagram_account: null, menu_prices: [], confidence: { instagram: "high", prices: "high" } }),
    );
    expect(r.menu_prices).toBeNull();
    expect(r.confidence).toEqual({ instagram: null, prices: null });
  });
});

describe("decideStatus（自信度によるステータス判定）", () => {
  it("instagram も prices も high なら confirmed", () => {
    expect(decideStatus({ instagram: "high", prices: "high" })).toBe("confirmed");
  });

  it("どちらかが low なら needs_review", () => {
    expect(decideStatus({ instagram: "high", prices: "low" })).toBe("needs_review");
    expect(decideStatus({ instagram: "low", prices: "high" })).toBe("needs_review");
  });

  it("どちらかが null（見つからない）なら needs_review", () => {
    expect(decideStatus({ instagram: null, prices: "high" })).toBe("needs_review");
    expect(decideStatus({ instagram: "high", prices: null })).toBe("needs_review");
  });
});

describe("lowConfidenceItems（要確認の項目名）", () => {
  it("high 以外の項目を返す", () => {
    expect(lowConfidenceItems({ instagram: "high", prices: "low" })).toEqual(["メニュー価格"]);
    expect(lowConfidenceItems({ instagram: null, prices: "high" })).toEqual(["インスタ"]);
    expect(lowConfidenceItems(null)).toEqual(["インスタ", "メニュー価格"]);
  });
});
