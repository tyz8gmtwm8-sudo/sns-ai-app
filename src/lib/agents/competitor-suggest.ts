// 競合候補さがしAI：Google検索を使って、アカウント方針（ヒアリング結果）に合う
// 競合・参考アカウントの候補を提案する
// ※ AIの答えは間違うことがあるので、画面では「候補」として出し、本人に選んでもらう
import { generateWithSearch } from "@/lib/gemini";
import { loadPrompt } from "@/lib/prompts";
import { describeAccount } from "@/lib/agents/context";
import type { Account } from "@/lib/types";

export type CompetitorCandidate = { username: string; reason: string };

// Instagramのユーザー名に使える文字（英数字・ピリオド・アンダーバー、30文字まで）
const USERNAME = /^[A-Za-z0-9._]{1,30}$/;
// アカウントではないInstagramのページ（URLから拾ったときに除く）
const NOT_ACCOUNT = new Set(["p", "reel", "reels", "explore", "stories", "accounts", "tv", "about", "developer"]);

export async function suggestCompetitorCandidates(account: Account) {
  // 除外リスト：自分のアカウントと、すでに登録済みの競合は候補に入れない
  const exclude = [...new Set([account.ig_username, ...(account.policy?.competitors ?? [])].filter(Boolean) as string[])];

  const { text } = await generateWithSearch({
    system: await loadPrompt("competitor-suggest"),
    prompt: [
      `# アカウント情報\n${describeAccount(account)}`,
      `# 除外リスト（候補に入れない）\n${exclude.length ? exclude.map((u) => "@" + u).join("、") : "なし"}`,
    ].join("\n\n"),
  });

  const excluded = new Set(exclude.map((u) => u.toLowerCase()));
  const found = new Map<string, CompetitorCandidate>();
  const add = (raw: string, reason: string) => {
    const username = raw.replace(/^@/, "").replace(/\.$/, "").toLowerCase();
    if (USERNAME.test(username) && !NOT_ACCOUNT.has(username) && !excluded.has(username) && !found.has(username)) {
      found.set(username, { username, reason: reason.trim() });
    }
  };

  // 「@ユーザー名 | 理由」の形の行を読み取る
  for (const line of text.split("\n")) {
    const m = line.match(/@([A-Za-z0-9._]{1,30})\s*[|｜]\s*(.*)$/);
    if (m) add(m[1], m[2]);
  }
  // 形が崩れていても、本文にInstagramのURLがあれば拾う
  for (const m of text.matchAll(/instagram\.com\/([A-Za-z0-9._]{1,30})/gi)) add(m[1], "");

  return [...found.values()].slice(0, 6);
}
