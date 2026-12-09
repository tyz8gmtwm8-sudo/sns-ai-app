// 投稿作成AI：キャプション・ハッシュタグ・BGM候補・テロップを作る
import { generateJson, type ImageInput } from "@/lib/gemini";
import { loadAgentPrompt } from "@/lib/prompts";
import type { Account, Bgm, Hashtags, Materials, Plan, Store } from "@/lib/types";
import { describeAccount } from "./context";

const schema = {
  type: "object",
  properties: {
    // 改行がないと読みにくいので、改行の入れ方も伝える
    caption: { type: "string", description: "投稿のキャプション。段落ごとに改行（\\n）と空行を入れる。ハッシュタグは含めない。" },
    hashtags: {
      type: "object",
      properties: {
        large: { type: "array", items: { type: "string" } },
        medium: { type: "array", items: { type: "string" } },
        small: { type: "array", items: { type: "string" } },
      },
      required: ["large", "medium", "small"],
    },
    // 候補の中から、キャプションに実際に入れる5つ（大規模2・中規模2・小規模1）
    picked: {
      type: "object",
      description: "hashtags の候補から、この投稿に一番合うものを large 2個・medium 2個・small 1個選ぶ。候補と同じ表記で「#」は付けない。",
      properties: {
        large: { type: "array", items: { type: "string" } },
        medium: { type: "array", items: { type: "string" } },
        small: { type: "array", items: { type: "string" } },
      },
      required: ["large", "medium", "small"],
    },
    bgm: {
      type: "array",
      items: {
        type: "object",
        properties: {
          name: { type: "string" },
          artist: { type: "string" },
          source: { type: "string", enum: ["instagram", "free"] },
          reason: { type: "string" },
        },
        required: ["name", "artist", "source", "reason"],
      },
    },
    telops: { type: "array", items: { type: "string" } },
  },
  required: ["caption", "hashtags", "picked", "bgm", "telops"],
};

export type WriterResult = { caption: string; hashtags: Hashtags; picked: Hashtags; bgm: Bgm[]; telops: string[] };

export async function runWriter(input: {
  account: Account;
  plan: Plan;
  current?: Materials | null; // 再生成時は今の内容を渡す
  ideas?: { text: string; images: ImageInput[] }; // ネタ帳
  instruction?: string;
  store?: Store | null; // 企画で選んだお店（お店の情報ブロックはプログラムが付ける）
}): Promise<WriterResult> {
  return generateJson<WriterResult>({
    system: await loadAgentPrompt("writer", input.account),
    prompt: [
      `# アカウント情報\n${describeAccount(input.account)}`,
      `# 採用企画\nタイトル: ${input.plan.title}\n投稿種類: ${input.plan.post_type}\n内容: ${input.plan.concept}`,
      input.ideas?.text ? `# ネタ帳（ここに書かれた事実を使う）\n${input.ideas.text}` : "",
      input.store ? storeNote(input.store) : "",
      input.current ? `# 現在の素材\n${JSON.stringify({ caption: input.current.caption, hashtags: input.current.hashtags, bgm: input.current.bgm, telops: input.current.telops })}` : "",
      input.instruction ? `# 運営者からの指示（最優先で必ず反映する）\n${input.instruction}` : "",
    ]
      .filter(Boolean)
      .join("\n\n"),
    images: input.ideas?.images,
    schema,
  });
}

/**
 * お店を選んだときの指示
 * 店名・住所・最寄駅・営業時間・インスタ・価格のブロックは、プログラムがキャプションの最後に付けるので、AIには本文だけを書かせる
 */
function storeNote(store: Store) {
  return [
    "# お店の情報（キャプションの最後にプログラムが自動で付ける）",
    `店名: ${store.name}`,
    store.nearest_station ? `最寄駅: ${store.nearest_station}` : "",
    "このお店の基本情報（📍で始まる店名の行・住所・交通・営業時間・定休日・インスタ・価格の一覧、区切り線（──）の囲み）は、キャプションに書かないこと。",
    "本文（フック・お店や料理の魅力・感想・保存を促す一文）だけを書く。本文の中で店名やエリアに触れるのはよい。",
  ]
    .filter(Boolean)
    .join("\n");
}
