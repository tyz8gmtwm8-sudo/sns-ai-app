// お店のインスタ・メニュー価格の自動調査（Web検索ができるAIを使う）
// どのAIを使うかは環境変数 RESEARCH_PROVIDER で切り替える
//   gemini（初期値）：Google検索＋ページ読み取り（URL Context）つきのGemini
//   claude         ：web search / web fetch ツールつきのClaude
// RESEARCH_API_KEY：そのAIのAPIキー（gemini で空なら GEMINI_API_KEY を使う）
import Anthropic from "@anthropic-ai/sdk";
import { generateWithSearch } from "@/lib/gemini";
import { loadPrompt } from "@/lib/prompts";
import { parseResearchResult, type ResearchResult } from "./research-result";

export type ResearchInput = { name: string; address: string | null; websiteUrl: string | null };

// Claudeで使うモデル
const CLAUDE_MODEL = "claude-opus-5-5";

/** 調査AIへの依頼文 */
function buildPrompt(input: ResearchInput) {
  return [
    `# 店名\n${input.name}`,
    `# 住所\n${input.address || "不明"}`,
    `# 公式サイト（website_url）\n${input.websiteUrl || "なし"}`,
  ].join("\n\n");
}

/** Gemini（Google検索＋ページ読み取り）で調べて、返事の文章を返す */
async function askGemini(system: string, prompt: string) {
  const { text } = await generateWithSearch({
    system,
    prompt,
    urlContext: true,
    apiKey: process.env.RESEARCH_API_KEY || undefined,
  });
  return text;
}

/** Claude（web search / web fetch）で調べて、返事の文章を返す */
async function askClaude(system: string, prompt: string) {
  const apiKey = process.env.RESEARCH_API_KEY;
  if (!apiKey) throw new Error("RESEARCH_PROVIDER=claude のときは RESEARCH_API_KEY が必要です（.env.local を確認してください）");
  // 失敗時のやり直しはこのファイルの runResearch で行うので、SDK側のやり直しは1回までにする
  const client = new Anthropic({ apiKey, timeout: 120 * 1000, maxRetries: 1 });

  const messages: Anthropic.Beta.BetaMessageParam[] = [{ role: "user", content: prompt }];
  // 検索やページ読み取りが長くなると、途中で一度止まる（pause_turn）ので、続きを頼む
  for (let turn = 0; turn < 4; turn++) {
    const res = await client.beta.messages.create({
      model: CLAUDE_MODEL,
      max_tokens: 16000,
      output_config: { effort: "medium" },
      // 安全上の理由で断られたときに、別のモデルで自動でやり直す
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      system,
      tools: [
        { type: "web_search_20260209", name: "web_search", max_uses: 5 },
        { type: "web_fetch_20260209", name: "web_fetch", max_uses: 5 },
      ],
      messages,
    });
    if (res.stop_reason === "pause_turn") {
      messages.push({ role: "assistant", content: res.content });
      continue;
    }
    if (res.stop_reason === "refusal") throw new Error("AIが調査を断りました");
    return res.content
      .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === "text")
      .map((b) => b.text)
      .join("\n");
  }
  throw new Error("調査が長くなりすぎたため、途中で止めました");
}

/** 1回分の調査（返事のJSONの検証まで） */
async function researchOnce(input: ResearchInput): Promise<ResearchResult> {
  const system = await loadPrompt("store-research");
  const prompt = buildPrompt(input);
  const provider = (process.env.RESEARCH_PROVIDER || "gemini").toLowerCase();
  const text = provider === "claude" ? await askClaude(system, prompt) : await askGemini(system, prompt);
  return parseResearchResult(text);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * 調査する。失敗したら3回まで再試行する（最初の1回＋再試行3回）
 * timeBudgetMs を過ぎたら、新しくやり直さない（処理時間の上限を超えないため）
 */
export async function runResearch(
  input: ResearchInput,
  { retries = 3, timeBudgetMs = 200 * 1000, wait = sleep } = {},
): Promise<{ ok: true; result: ResearchResult } | { ok: false; error: string }> {
  const started = Date.now();
  let lastError = "";
  for (let attempt = 0; attempt <= retries; attempt++) {
    if (attempt > 0) {
      if (Date.now() - started > timeBudgetMs) {
        lastError = `${lastError}（時間切れのため再試行を中止）`;
        break;
      }
      await wait(2000 * attempt); // 2秒→4秒→6秒と、少しずつ待つ時間を延ばす
    }
    try {
      return { ok: true, result: await researchOnce(input) };
    } catch (e) {
      lastError = e instanceof Error ? e.message : String(e);
      console.warn(`お店の自動調査に失敗（${attempt + 1}回目）: ${lastError}`);
    }
  }
  return { ok: false, error: lastError || "調査に失敗しました" };
}
