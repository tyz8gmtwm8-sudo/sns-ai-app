// Instagramへの投稿（公開）処理（サーバー側専用）
// 完成報告で保存した動画・画像を、予定時刻にGraph APIで公開する
// 仕様：https://developers.facebook.com/docs/instagram-platform/content-publishing
import type { SupabaseClient } from "@supabase/supabase-js";
import { GraphError } from "./graph";

const VERSION = process.env.META_GRAPH_VERSION || "v25.0";
const GRAPH = `https://graph.facebook.com/${VERSION}`;

// 完成メディアを保存しているStorageバケット（サムネと同じ）
export const MEDIA_BUCKET = "thumbnails";
// 署名URLの有効期限（秒）。Graph APIがサーバー側で取りに行くので、余裕を持って2時間
const SIGNED_URL_EXPIRES_SEC = 2 * 60 * 60;
// 動画の処理待ち（コンテナがFINISHEDになるまで）の上限
const STATUS_CHECKS = 24; // 10秒おきに24回 = 最大約4分
const STATUS_INTERVAL_MS = 10 * 1000;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Graph API に POST リクエストを送り、返事（JSON）を受け取る */
async function graphPost<T>(path: string, params: Record<string, string>): Promise<T> {
  const res = await fetch(`${GRAPH}/${path.replace(/^\//, "")}`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(params),
    cache: "no-store",
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || body.error) {
    const err = body.error ?? {};
    throw new GraphError(`Instagram APIエラー: ${err.message ?? res.statusText}`, err.code);
  }
  return body as T;
}

/** Graph API に GET リクエストを送る（graph.ts の graphGet と同じ形） */
async function graphGet<T>(path: string, params: Record<string, string>): Promise<T> {
  const url = new URL(`${GRAPH}/${path.replace(/^\//, "")}`);
  Object.entries(params).forEach(([k, v]) => url.searchParams.set(k, v));
  const res = await fetch(url, { cache: "no-store" });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || body.error) {
    const err = body.error ?? {};
    throw new GraphError(`Instagram APIエラー: ${err.message ?? res.statusText}`, err.code);
  }
  return body as T;
}

const VIDEO_EXTS = new Set(["mp4", "mov"]);
const extOf = (path: string) => path.split(".").pop()?.toLowerCase() ?? "";
export const isVideoPath = (path: string) => VIDEO_EXTS.has(extOf(path));

/** Storageのパスから、Graph APIが取りに行ける署名URLを作る（管理者クライアントで呼ぶ） */
async function signedMediaUrl(admin: SupabaseClient, path: string): Promise<string> {
  const { data, error } = await admin.storage.from(MEDIA_BUCKET).createSignedUrl(path, SIGNED_URL_EXPIRES_SEC);
  if (error || !data?.signedUrl) throw new Error(`メディアのURL作成に失敗しました: ${error?.message ?? "不明なエラー"}`);
  return data.signedUrl;
}

/** 動画コンテナの処理が終わる（FINISHEDになる）まで待つ */
async function waitContainerReady(containerId: string, token: string) {
  for (let i = 0; i < STATUS_CHECKS; i++) {
    const res = await graphGet<{ status_code?: string; status?: string }>(containerId, {
      fields: "status_code,status",
      access_token: token,
    });
    if (res.status_code === "FINISHED") return;
    if (res.status_code === "ERROR" || res.status_code === "EXPIRED") {
      throw new Error(`動画の処理に失敗しました${res.status ? `: ${res.status}` : ""}`);
    }
    await sleep(STATUS_INTERVAL_MS);
  }
  throw new Error("動画の処理が時間内に終わりませんでした");
}

export type PublishResult = { igMediaId: string; permalink: string | null; postedAt: string };

/**
 * 完成メディアをInstagramに公開する
 * - 動画1本 → リール（REELS）
 * - 画像1枚 → 通常投稿（IMAGE）
 * - 複数 → カルーセル（動画混在可）
 * キャプションは完成報告の最終キャプションをそのまま使う
 */
export async function publishToInstagram(args: {
  admin: SupabaseClient;
  igUserId: string;
  token: string;
  caption: string;
  mediaPaths: string[];
}): Promise<PublishResult> {
  const { admin, igUserId, token, caption, mediaPaths } = args;
  if (!mediaPaths.length) throw new Error("投稿する動画・画像がありません");

  const urls = await Promise.all(mediaPaths.map((p) => signedMediaUrl(admin, p)));
  const items = mediaPaths.map((path, i) => ({ url: urls[i], video: isVideoPath(path) }));

  let containerId: string;
  if (items.length === 1) {
    // 1件だけ：動画はリール、画像は通常投稿としてコンテナを作る
    const item = items[0];
    const params: Record<string, string> = { access_token: token, caption };
    if (item.video) {
      params.media_type = "REELS";
      params.video_url = item.url;
    } else {
      params.image_url = item.url;
    }
    const created = await graphPost<{ id: string }>(`${igUserId}/media`, params);
    containerId = created.id;
    if (item.video) await waitContainerReady(containerId, token);
  } else {
    // 複数：先に子コンテナを作り、まとめてカルーセルにする
    const childIds: string[] = [];
    for (const item of items) {
      const params: Record<string, string> = { access_token: token, is_carousel_item: "true" };
      if (item.video) {
        params.media_type = "VIDEO";
        params.video_url = item.url;
      } else {
        params.image_url = item.url;
      }
      const child = await graphPost<{ id: string }>(`${igUserId}/media`, params);
      if (item.video) await waitContainerReady(child.id, token);
      childIds.push(child.id);
    }
    const created = await graphPost<{ id: string }>(`${igUserId}/media`, {
      access_token: token,
      media_type: "CAROUSEL",
      children: childIds.join(","),
      caption,
    });
    containerId = created.id;
  }

  // 公開
  const published = await graphPost<{ id: string }>(`${igUserId}/media_publish`, {
    access_token: token,
    creation_id: containerId,
  });

  // 公開した投稿のリンクと日時を取得する
  let permalink: string | null = null;
  let postedAt = new Date().toISOString();
  try {
    const media = await graphGet<{ permalink?: string; timestamp?: string }>(published.id, {
      fields: "permalink,timestamp",
      access_token: token,
    });
    permalink = media.permalink ?? null;
    if (media.timestamp) postedAt = new Date(media.timestamp).toISOString();
  } catch {
    // リンクが取れなくても、公開自体は成功しているのでそのまま進める
  }
  return { igMediaId: published.id, permalink, postedAt };
}
