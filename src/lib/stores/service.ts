// お店の登録 → Google APIで自動取得 → 自動調査 → キャプションへの反映、の流れをまとめる
import { after } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createAdminClient } from "@/lib/supabase/admin";
import { findNearestStation, type PlaceCandidate } from "@/lib/places";
import { getConnection } from "@/lib/instagram/sync";
import { fetchProfile } from "@/lib/instagram/graph";
import { decrypt } from "@/lib/crypto";
import type { Account, Store } from "@/lib/types";
import { closedDaysFrom } from "./hours";
import { buildStoreBlock, putStoreBlock } from "./caption";
import { decideStatus, type ResearchResult } from "./research-result";
import { runResearch } from "./research";

type Ctx = { supabase: SupabaseClient; userId: string; account: Account };

/** 「調査中」のまま止まっているとみなす時間（定期実行で拾い直す） */
export const STUCK_AFTER_MS = 30 * 60 * 1000;

// 調査で入る項目（再調査のときに消す）
const RESEARCH_FIELDS = {
  instagram_account: null,
  menu_prices: null,
  source_urls: null,
  confidence: null,
  research_error: null,
  researched_at: null,
  confirmed_at: null,
};

// ---------- 1. 登録（Google APIで取れる分を自動取得して保存） ----------
/**
 * 候補から選んだお店を登録する
 * - 同じお店（同じ google_place_id）がこのアカウントにあれば、新しく作らずにそれを使う
 * - 最寄駅・徒歩時間の取得に失敗しても、取れた分だけ保存して warning で知らせる
 */
export async function registerStore(ctx: Ctx, place: PlaceCandidate, query: string) {
  const { supabase, userId, account } = ctx;

  const { data: existing } = await supabase
    .from("stores")
    .select("id")
    .eq("account_id", account.id)
    .eq("google_place_id", place.placeId)
    .maybeSingle();
  if (existing) return { storeId: existing.id as string, existed: true, warning: null };

  let station: Awaited<ReturnType<typeof findNearestStation>> = null;
  let warning: string | null = null;
  if (place.lat != null && place.lng != null) {
    try {
      station = await findNearestStation(place.lat, place.lng);
      if (!station) warning = "近く（1500m以内）に駅が見つからなかったため、最寄駅は空のままです";
    } catch (e) {
      warning = `最寄駅・徒歩時間は取得できませんでした（${e instanceof Error ? e.message : String(e)}）`;
    }
  } else {
    warning = "お店の位置が分からないため、最寄駅は空のままです";
  }

  const { data, error } = await supabase
    .from("stores")
    .insert({
      user_id: userId,
      account_id: account.id,
      name: place.name,
      area_query: query,
      google_place_id: place.placeId,
      address: place.address || null,
      lat: place.lat,
      lng: place.lng,
      opening_hours: place.openingHours,
      closed_days: closedDaysFrom(place.openingHours),
      website_url: place.websiteUrl,
      nearest_station: station?.station ?? null,
      walk_minutes: station?.walkMinutes ?? null,
      status: "researching",
    })
    .select("id")
    .single();
  if (error || !data) throw new Error(`お店の保存に失敗しました: ${error?.message}`);
  return { storeId: data.id as string, existed: false, warning };
}

// ---------- 2. 自動調査（画面の処理とは分けて、後ろで動かす） ----------
/**
 * 画面に返事をしたあとで、自動調査を始める（Next.js の after）
 * 画面は「調査中…」を表示して、数秒ごとに状態を確かめる
 */
export function scheduleResearch(storeId: string) {
  after(async () => {
    try {
      await researchStore(storeId);
    } catch (e) {
      console.error("お店の自動調査でエラー", e);
    }
  });
}

/**
 * 1件のお店を調査して保存する
 * ログインしていない場面（after・定期実行）でも動くよう、管理者用の接続を使う
 */
export async function researchStore(storeId: string, supabase: SupabaseClient = createAdminClient()) {
  const { data } = await supabase.from("stores").select("*").eq("id", storeId).maybeSingle();
  const store = data as (Store & { user_id: string }) | null;
  if (!store || store.status !== "researching") return; // 消された・すでに確定されたなど

  const res = await runResearch({ name: store.name, address: store.address, websiteUrl: store.website_url });

  if (!res.ok) {
    // 3回再試行してもダメだったら「要確認」にして、エラーを残す
    await supabase
      .from("stores")
      .update({ status: "needs_review", research_error: res.error, researched_at: new Date().toISOString() })
      .eq("id", storeId)
      .eq("status", "researching");
  } else {
    const result = await verifyInstagram(supabase, store.account_id, res.result);
    const status = decideStatus(result.confidence);
    const now = new Date().toISOString();
    await supabase
      .from("stores")
      .update({
        instagram_account: result.instagram_account,
        menu_prices: result.menu_prices,
        source_urls: result.source_urls,
        confidence: result.confidence,
        research_error: null,
        status,
        researched_at: now,
        confirmed_at: status === "confirmed" ? now : null,
      })
      .eq("id", storeId)
      .eq("status", "researching"); // 調査中に手で確定された場合は上書きしない
  }
  await refreshStoreCaptions(supabase, storeId);
}

/**
 * Instagram連携していれば、AIが見つけたアカウントが本当にあるかを確かめる
 * 確かめられなかったときは、自信度を low に下げる（要確認に回す）
 */
async function verifyInstagram(supabase: SupabaseClient, accountId: string, r: ResearchResult): Promise<ResearchResult> {
  if (!r.instagram_account || r.confidence.instagram !== "high") return r;
  const conn = await getConnection(supabase, accountId);
  if (conn?.status !== "active") return r; // 連携していなければ、AIの判断のまま
  const profile = await fetchProfile(conn.ig_user_id, r.instagram_account.replace(/^@/, ""), decrypt(conn.page_token_enc));
  return profile ? r : { ...r, confidence: { ...r.confidence, instagram: "low" } };
}

/** 再調査：調査結果を消して「調査中」に戻し、もう一度調査する */
export async function restartResearch(supabase: SupabaseClient, storeId: string) {
  const { error } = await supabase
    .from("stores")
    .update({ ...RESEARCH_FIELDS, status: "researching" })
    .eq("id", storeId);
  if (error) throw new Error(`再調査の準備に失敗しました: ${error.message}`);
  scheduleResearch(storeId);
}

/** 定期実行用：「調査中」のまま止まっているお店を拾い直す（after が途中で止まったときの保険） */
export async function resumeStuckResearch(supabase: SupabaseClient, limit = 3) {
  const before = new Date(Date.now() - STUCK_AFTER_MS).toISOString();
  const { data } = await supabase
    .from("stores")
    .select("id")
    .eq("status", "researching")
    .lt("updated_at", before)
    .order("updated_at")
    .limit(limit);
  for (const s of data ?? []) {
    // updated_at を今にして、同時に2回動かないようにしてから調べる
    await supabase.from("stores").update({ research_error: null }).eq("id", s.id);
    await researchStore(s.id, supabase);
  }
  return (data ?? []).length;
}

// ---------- 3. キャプションへの反映 ----------
/** このお店を選んでいる企画のキャプションの、お店ブロックを最新にする */
export async function refreshStoreCaptions(supabase: SupabaseClient, storeId: string) {
  const { data: store } = await supabase.from("stores").select("*").eq("id", storeId).maybeSingle();
  if (!store) return;
  const block = buildStoreBlock(store as Store);
  const { data: plans } = await supabase.from("plans").select("id").eq("store_id", storeId);
  for (const p of plans ?? []) {
    const { data: m } = await supabase.from("materials").select("caption").eq("plan_id", p.id).maybeSingle();
    if (!m) continue; // まだ素材を作っていない企画
    const caption = putStoreBlock(m.caption ?? "", block);
    if (caption !== m.caption) {
      await supabase.from("materials").update({ caption, updated_at: new Date().toISOString() }).eq("plan_id", p.id);
    }
  }
}
