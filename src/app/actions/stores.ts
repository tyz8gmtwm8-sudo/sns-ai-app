"use server";
// お店（店舗情報）の登録・調査・修正・確定
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireOnboardedAccount } from "@/lib/account";
import { toErrorState, type ActionState } from "@/lib/action-state";
import { searchPlaces, type PlaceCandidate } from "@/lib/places";
import { refreshStoreCaptions, registerStore, restartResearch, scheduleResearch } from "@/lib/stores/service";
import { findStoreInstagram } from "@/lib/agents/store-instagram";
import { getConnection } from "@/lib/instagram/sync";
import { fetchProfile, type IgProfile } from "@/lib/instagram/graph";
import { decrypt } from "@/lib/crypto";
import type { MenuPrice, Store } from "@/lib/types";

// ---------- 検索 ----------
export type PlaceSearchResult = { candidates?: PlaceCandidate[]; error?: string };

/** 検索ワードでお店の候補を探す（Places API の Text Search） */
export async function searchStorePlaces(query: string): Promise<PlaceSearchResult> {
  await requireOnboardedAccount(); // ログインしている人だけ（APIの料金を他人に使われないように）
  const q = query.trim();
  if (!q) return { error: "店名を入力してください" };
  if (q.length > 100) return { error: "100文字以内で入力してください" };
  try {
    const candidates = await searchPlaces(q);
    if (!candidates.length) return { error: "お店が見つかりませんでした。地域名（例：三宮）も一緒に入れてみてください" };
    return { candidates };
  } catch (e) {
    console.error(e);
    return { error: e instanceof Error ? e.message : "お店の検索に失敗しました" };
  }
}

// ---------- 登録 ----------
// ブラウザから送られてきた候補のデータの形を確かめる（書き換えられていても変な値を保存しないため）
const timeText = z.string().regex(/^\d{2}:\d{2}$/);
const candidateSchema = z.object({
  placeId: z.string().min(1).max(300),
  name: z.string().min(1).max(200),
  address: z.string().max(300),
  lat: z.number().min(-90).max(90).nullable(),
  lng: z.number().min(-180).max(180).nullable(),
  openingHours: z
    .array(z.object({ day: z.number().int().min(0).max(6), ranges: z.array(z.object({ open: timeText, close: timeText })).max(10) }))
    .max(7)
    .nullable(),
  websiteUrl: z.url().max(500).nullable(),
});

export type RegisterResult = { storeId?: string; existed?: boolean; warning?: string | null; error?: string };

/** 候補から選んだお店を登録し、続けて自動調査を始める */
export async function createStore(candidate: PlaceCandidate, query: string): Promise<RegisterResult> {
  const parsed = candidateSchema.safeParse(candidate);
  if (!parsed.success) return { error: "お店のデータが正しくありません。もう一度検索してください" };
  try {
    const ctx = await requireOnboardedAccount();
    const res = await registerStore(ctx, parsed.data, query.trim().slice(0, 100));
    // 新しく登録したときだけ調査する（すでにあるお店はそのまま使う）
    if (!res.existed) scheduleResearch(res.storeId);
    revalidatePath("/stores");
    return res;
  } catch (e) {
    console.error(e);
    return { error: e instanceof Error ? e.message : "お店の登録に失敗しました" };
  }
}

// ---------- 調査の状況（画面から数秒ごとに確認する） ----------
export async function getStoreStatus(storeId: string): Promise<Store["status"] | null> {
  const { supabase, account } = await requireOnboardedAccount();
  const { data } = await supabase.from("stores").select("status").eq("id", storeId).eq("account_id", account.id).maybeSingle();
  return (data?.status as Store["status"]) ?? null;
}

// ---------- 手での修正 ----------
/** 「メニュー名｜価格」の行を、メニュー価格の一覧にする */
function parsePrices(text: string): MenuPrice[] | null {
  const rows = text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const [label, ...rest] = line.split(/[|｜]/);
      return { label: label.trim(), price: rest.join("｜").trim() };
    })
    .filter((r) => r.label || r.price)
    .slice(0, 10);
  return rows.length ? rows : null;
}

export async function updateStore(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const storeId = String(formData.get("store_id"));
  const text = (k: string) => String(formData.get(k) ?? "").trim() || null;

  const name = text("name");
  if (!name) return { error: "店名を入力してください" };
  let instagram = text("instagram_account");
  if (instagram) {
    instagram = "@" + instagram.replace(/^@+/, "");
    if (!/^@[A-Za-z0-9._]{1,30}$/.test(instagram)) return { error: "インスタは英数字・ピリオド・アンダーバーで入力してください" };
  }
  const walkText = text("walk_minutes");
  const walk = walkText ? Number(walkText) : null;
  if (walk != null && (!Number.isInteger(walk) || walk < 0 || walk > 600)) return { error: "徒歩は分（整数）で入力してください" };

  try {
    const { supabase, account } = await requireOnboardedAccount();
    const { error } = await supabase
      .from("stores")
      .update({
        name,
        address: text("address"),
        website_url: text("website_url"),
        nearest_station: text("nearest_station"),
        walk_minutes: walk,
        closed_days: text("closed_days"),
        instagram_account: instagram,
        menu_prices: parsePrices(String(formData.get("menu_prices") ?? "")),
      })
      .eq("id", storeId)
      .eq("account_id", account.id);
    if (error) throw new Error(error.message);
    await refreshStoreCaptions(supabase, storeId);
  } catch (e) {
    return toErrorState(e);
  }
  revalidatePath(`/stores/${storeId}`);
  revalidatePath("/stores");
  return { message: "保存しました（このお店を使っているキャプションにも反映しました）" };
}

// ---------- 確定・再調査 ----------
export async function confirmStore(formData: FormData) {
  const storeId = String(formData.get("store_id"));
  const { supabase, account } = await requireOnboardedAccount();
  await supabase
    .from("stores")
    .update({ status: "confirmed", confirmed_at: new Date().toISOString() })
    .eq("id", storeId)
    .eq("account_id", account.id);
  await refreshStoreCaptions(supabase, storeId);
  revalidatePath(`/stores/${storeId}`);
  revalidatePath("/stores");
}

export async function reresearchStore(formData: FormData) {
  const storeId = String(formData.get("store_id"));
  const { supabase, account } = await requireOnboardedAccount();
  const { data } = await supabase.from("stores").select("id").eq("id", storeId).eq("account_id", account.id).maybeSingle();
  if (!data) return;
  await restartResearch(supabase, storeId);
  revalidatePath(`/stores/${storeId}`);
  revalidatePath("/stores");
}

// ---------- インスタの候補探し（AIが候補を出し、人が選ぶ） ----------
export type InstagramSearchResult = {
  candidates?: {
    username: string;
    reason: string;
    // Instagram連携で確認できたときだけ入る（実在するビジネスアカウントの名前・自己紹介）
    profile: IgProfile | null;
  }[];
  canVerify?: boolean; // Instagram連携していて、実在確認ができる状態か
  error?: string;
};

/** Gemini（Google検索つき）で、お店のインスタの候補を探す */
export async function findInstagramForStore(storeId: string): Promise<InstagramSearchResult> {
  const { supabase, account } = await requireOnboardedAccount();
  const { data: store } = await supabase
    .from("stores")
    .select("name, address, website_url")
    .eq("id", storeId)
    .eq("account_id", account.id)
    .maybeSingle();
  if (!store) return { error: "お店が見つかりませんでした" };
  try {
    const found = await findStoreInstagram({
      name: store.name.slice(0, 100),
      address: (store.address ?? "").slice(0, 200),
      website: store.website_url?.slice(0, 300) ?? null,
    });
    if (!found.length) return { error: "インスタが見つかりませんでした。分かれば下の「手で修正する」で入力してください" };

    // Instagram連携していれば、候補のアカウントが本当にあるかを確かめる
    const conn = await getConnection(supabase, account.id);
    const active = conn?.status === "active" ? conn : null;
    const token = active ? decrypt(active.page_token_enc) : "";
    const candidates = await Promise.all(
      found.map(async (c) => ({ ...c, profile: active ? await fetchProfile(active.ig_user_id, c.username, token) : null })),
    );
    return { candidates, canVerify: !!active };
  } catch (e) {
    console.error(e);
    const msg = e instanceof Error ? e.message : "";
    // Google検索の利用枠がないキーでは 429 になる
    if (/429|quota|RESOURCE_EXHAUSTED|利用回数の上限/i.test(msg)) {
      return { error: "AIのGoogle検索の利用枠が足りないため、探せませんでした。分かれば下の「手で修正する」で入力してください" };
    }
    return { error: msg || "インスタの検索に失敗しました" };
  }
}

/** 候補から選んだインスタを、お店に保存する（このお店を使っているキャプションの「インスタ」欄にも入る） */
export async function setStoreInstagram(storeId: string, username: string): Promise<ActionState> {
  const ig = "@" + username.trim().replace(/^@+/, "");
  if (!/^@[A-Za-z0-9._]{1,30}$/.test(ig)) return { error: "インスタのアカウント名が正しくありません" };
  try {
    const { supabase, account } = await requireOnboardedAccount();
    const { data: store } = await supabase.from("stores").select("confidence").eq("id", storeId).eq("account_id", account.id).maybeSingle();
    if (!store) return { error: "お店が見つかりませんでした" };
    // 人が確かめて選んだので、インスタの自信度は「高」にする
    const confidence = { ...(store.confidence ?? { prices: null }), instagram: "high" };
    const { error } = await supabase.from("stores").update({ instagram_account: ig, confidence }).eq("id", storeId);
    if (error) throw new Error(error.message);
    await refreshStoreCaptions(supabase, storeId);
  } catch (e) {
    return toErrorState(e);
  }
  revalidatePath(`/stores/${storeId}`);
  revalidatePath("/stores");
  return { message: `${ig} を保存しました（このお店を使っているキャプションの「インスタ」欄にも入りました）` };
}
