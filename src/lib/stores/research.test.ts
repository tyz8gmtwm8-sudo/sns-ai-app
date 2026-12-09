// 自動調査のテスト（再試行・公式サイトがないとき・サイトがInstagramのとき）
// 本物のAIは呼ばず、Geminiの呼び出しを偽物（モック）に差し替えて確かめる
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/gemini", () => ({ generateWithSearch: vi.fn() }));
vi.mock("@/lib/prompts", () => ({ loadPrompt: vi.fn(async () => "指示文") }));

import { generateWithSearch } from "@/lib/gemini";
import { NO_WEBSITE_MESSAGE, runResearch } from "./research";

const mocked = vi.mocked(generateWithSearch);
const input = { name: "カフェA", address: "神戸市中央区", websiteUrl: "https://cafe-a.example.com/" };
const okText = JSON.stringify({
  instagram_account: "@cafe_a_kobe",
  menu_prices: null,
  source_urls: [],
  confidence: { instagram: "low", prices: null },
});
const noWait = async () => {}; // テストでは待たない

beforeEach(() => {
  mocked.mockReset();
  delete process.env.RESEARCH_PROVIDER; // 初期値（gemini）を使う
});

describe("runResearch（再試行）", () => {
  it("1回目で成功すれば、そのまま結果を返す", async () => {
    mocked.mockResolvedValueOnce({ text: okText, sources: [] });
    const res = await runResearch(input, { wait: noWait });
    expect(res.ok).toBe(true);
    expect(mocked).toHaveBeenCalledTimes(1);
  });

  it("Geminiでは Google検索を使わず、ページ読み取りだけで調べる", async () => {
    mocked.mockResolvedValueOnce({ text: okText, sources: [] });
    await runResearch(input, { wait: noWait });
    expect(mocked.mock.calls[0][0]).toMatchObject({ urlContext: true, googleSearch: false });
    expect(mocked.mock.calls[0][0].prompt).toContain("https://cafe-a.example.com/");
  });

  it("形が正しくない返事は失敗として、やり直す", async () => {
    mocked
      .mockResolvedValueOnce({ text: "わかりませんでした", sources: [] })
      .mockResolvedValueOnce({ text: okText, sources: [] });
    const res = await runResearch(input, { wait: noWait });
    expect(res.ok).toBe(true);
    expect(mocked).toHaveBeenCalledTimes(2);
  });

  it("失敗が続いたら、最初の1回＋再試行3回で止めて、エラー内容を返す", async () => {
    mocked.mockRejectedValue(new Error("AIが混み合っています"));
    const res = await runResearch(input, { wait: noWait });
    expect(mocked).toHaveBeenCalledTimes(4);
    expect(res).toEqual({ ok: false, error: "AIが混み合っています" });
  });

  it("時間切れのときは、それ以上やり直さない", async () => {
    mocked.mockRejectedValue(new Error("失敗"));
    const res = await runResearch(input, { wait: noWait, timeBudgetMs: -1 });
    expect(mocked).toHaveBeenCalledTimes(1);
    expect(res.ok).toBe(false);
  });
});

describe("runResearch（AIを呼ばない場合）", () => {
  it("公式サイトが分からなければ、AIを呼ばずに理由を返す（再試行もしない）", async () => {
    const res = await runResearch({ ...input, websiteUrl: null }, { wait: noWait });
    expect(mocked).not.toHaveBeenCalled();
    expect(res).toEqual({ ok: false, error: NO_WEBSITE_MESSAGE });
  });

  it("Googleマップのサイトが Instagram なら、そのアカウントを自信度「高」で入れる", async () => {
    const res = await runResearch({ ...input, websiteUrl: "https://www.instagram.com/cafe_a_kobe/" }, { wait: noWait });
    expect(mocked).not.toHaveBeenCalled();
    expect(res).toEqual({
      ok: true,
      result: {
        instagram_account: "@cafe_a_kobe",
        menu_prices: null,
        source_urls: ["https://www.instagram.com/cafe_a_kobe/"],
        confidence: { instagram: "high", prices: null },
      },
    });
  });

  it("Instagramの投稿ページ（/p/...）はアカウントとして扱わない", async () => {
    mocked.mockResolvedValueOnce({ text: okText, sources: [] });
    await runResearch({ ...input, websiteUrl: "https://www.instagram.com/p/ABC123/" }, { wait: noWait });
    expect(mocked).toHaveBeenCalledTimes(1);
  });
});
