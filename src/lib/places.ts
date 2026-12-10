// Google Maps Platform で、お店の情報・最寄駅・徒歩時間を調べる
// ※ サーバー側だけで使う（APIキー GOOGLE_MAPS_API_KEY をブラウザに見せないため）
// 参考:
//   Text Search   https://developers.google.com/maps/documentation/places/web-service/text-search
//   Nearby Search https://developers.google.com/maps/documentation/places/web-service/nearby-search
//   Routes API    https://developers.google.com/maps/documentation/routes/compute_route_directions
import { toOpeningHours, type PlacePeriod } from "@/lib/stores/hours";
import type { OpeningDay } from "@/lib/types";

/** 検索で見つかったお店の候補 */
export type PlaceCandidate = {
  placeId: string;
  name: string;
  address: string;
  lat: number | null;
  lng: number | null;
  openingHours: OpeningDay[] | null;
  websiteUrl: string | null;
};

type LatLng = { latitude: number; longitude: number };

// すべてのリクエストで日本語・日本向けの結果にする
const LOCALE = { languageCode: "ja", regionCode: "JP" };

function apiKey() {
  const key = process.env.GOOGLE_MAPS_API_KEY;
  if (!key) throw new Error("GOOGLE_MAPS_API_KEY が設定されていません（.env.local を確認してください）");
  return key;
}

/** Google API にPOSTで依頼して、結果（JSON）を受け取る共通の処理 */
async function post<T>(url: string, fieldMask: string, body: object, what: string): Promise<T> {
  const res = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Goog-Api-Key": apiKey(),
      // 欲しい項目だけを指定する（指定しないとエラーになる。項目によって料金が変わる）
      "X-Goog-FieldMask": fieldMask,
    },
    body: JSON.stringify({ ...body, ...LOCALE }),
    cache: "no-store",
  });
  const data = (await res.json().catch(() => ({}))) as T & { error?: { message?: string } };
  if (!res.ok) throw new Error(`${what}に失敗しました: ${data.error?.message ?? `エラー${res.status}`}`);
  return data;
}

// ---------- (a) お店を検索する（Text Search） ----------
type TextSearchResponse = {
  places?: {
    id: string;
    displayName?: { text: string };
    formattedAddress?: string;
    location?: LatLng;
    regularOpeningHours?: { periods?: PlacePeriod[] };
    websiteUri?: string;
  }[];
};

/** 店名（＋地域名など）で検索して、候補を最大5件返す */
export async function searchPlaces(query: string): Promise<PlaceCandidate[]> {
  const data = await post<TextSearchResponse>(
    "https://places.googleapis.com/v1/places:searchText",
    [
      "places.id",
      "places.displayName",
      "places.formattedAddress",
      "places.location",
      "places.regularOpeningHours",
      "places.websiteUri",
    ].join(","),
    { textQuery: query, pageSize: 5 },
    "お店の検索",
  );
  return (data.places ?? []).map((p) => ({
    placeId: p.id,
    name: p.displayName?.text ?? "",
    address: p.formattedAddress ?? "",
    lat: p.location?.latitude ?? null,
    lng: p.location?.longitude ?? null,
    openingHours: toOpeningHours(p.regularOpeningHours?.periods),
    websiteUrl: p.websiteUri ?? null,
  }));
}

// ---------- (b) 近くの駅を探す（Nearby Search） ----------
type NearbyResponse = { places?: { id: string; displayName?: { text: string }; location?: LatLng }[] };
type Station = { name: string; location: LatLng };

/** お店から半径1500m以内の駅を、近い順に最大3件探す */
async function searchNearbyStations(origin: LatLng): Promise<Station[]> {
  const data = await post<NearbyResponse>(
    "https://places.googleapis.com/v1/places:searchNearby",
    "places.id,places.displayName,places.location",
    {
      includedTypes: ["train_station", "subway_station"],
      maxResultCount: 3,
      rankPreference: "DISTANCE",
      locationRestriction: { circle: { center: origin, radius: 1500 } },
    },
    "最寄駅の検索",
  );
  return (data.places ?? [])
    .filter((p) => p.displayName?.text && p.location)
    .map((p) => ({ name: p.displayName!.text, location: p.location! }));
}

// ---------- (c) 徒歩時間を計算する（Routes API） ----------
type RoutesResponse = { routes?: { duration?: string; distanceMeters?: number }[] };

/** 駅からお店まで歩いたときの時間（秒）。ルートが見つからなければ null */
async function walkSeconds(from: LatLng, to: LatLng): Promise<number | null> {
  const data = await post<RoutesResponse>(
    "https://routes.googleapis.com/directions/v2:computeRoutes",
    "routes.duration,routes.distanceMeters",
    {
      origin: { location: { latLng: from } },
      destination: { location: { latLng: to } },
      travelMode: "WALK",
    },
    "徒歩時間の計算",
  );
  // duration は「"420s"」のような形（秒）
  const sec = Number(data.routes?.[0]?.duration?.replace(/s$/, ""));
  return Number.isFinite(sec) ? sec : null;
}

/**
 * 最寄駅と徒歩時間（分・切り上げ）を求める
 * 近くの駅（最大3件）すべてで徒歩時間を計算し、いちばん短い駅を採用する
 */
export async function findNearestStation(lat: number, lng: number): Promise<{ station: string; walkMinutes: number } | null> {
  const origin = { latitude: lat, longitude: lng };
  const stations = await searchNearbyStations(origin);
  if (!stations.length) return null;

  // 3駅分を同時に計算する（待ち時間を短くするため）
  const results = await Promise.all(
    stations.map(async (s) => ({ name: s.name, sec: await walkSeconds(s.location, origin) })),
  );
  const best = results.filter((r) => r.sec != null).sort((a, b) => a.sec! - b.sec!)[0];
  if (!best) return null;
  return { station: best.name, walkMinutes: Math.max(1, Math.ceil(best.sec! / 60)) };
}
