import { getFirebaseDb } from "@/lib/firebase-admin";
import { mockProducts } from "@/data/mockProducts";
import { Redis } from "@upstash/redis";

// TTL for caches
export const CACHE_TTL_SECONDS = 60 * 60; // 1 hour
export const REDIS_KEY = "meta:catalog:csv:v2";
// Meta accepts up to 20 supplementary product images in one field.
const MAX_ADDITIONAL_IMAGES = 20;
// Long-lived TTL for the cached CSV itself: the hourly "warm" scheduler checks
// GENERATED_AT_KEY instead of re-reading Firestore, so the CSV must outlive the
// serving freshness window or every hourly run would still rebuild the feed.
const FEED_CACHE_TTL_SECONDS = 7 * 24 * 60 * 60;
const REDIS_REQUEST_TIMEOUT_MS = 5_000;
const FIRESTORE_READ_TIMEOUT_MS = 20_000;
// How old the generated feed may be before the scheduler regenerates it.
// Meta catalog feeds do not need hourly rebuilds — a daily refresh is plenty.
// Tunable via META_FEED_MAX_AGE_HOURS.
const FEED_MAX_AGE_MS =
  Math.max(1, Number.parseInt(process.env.META_FEED_MAX_AGE_HOURS || "", 10) || 23) * 60 * 60 * 1000;
export const GENERATED_AT_KEY = "meta:catalog:generatedAt";

let redisClient: Redis | null = null;
try {
  const url = String(process.env.KV_REST_API_URL || "").trim();
  const token = String(process.env.KV_REST_API_TOKEN || "").trim();
  if (url && token) {
    redisClient = new Redis({
      url,
      token,
      retry: { retries: 0 },
      signal: () => AbortSignal.timeout(REDIS_REQUEST_TIMEOUT_MS),
    });
  }
} catch {
  redisClient = null;
}

function redisKeyForSite(siteUrl: string) {
  return `${REDIS_KEY}:${encodeURIComponent(siteUrl)}`;
}

async function readRedisCsv(key: string) {
  if (!redisClient) return null;
  try {
    const v = await redisClient.get(key);
    return typeof v === "string" ? v : null;
  } catch (_e) {
    return null;
  }
}

async function writeRedisCsv(key: string, value: string) {
  if (!redisClient) return;
  try {
    await redisClient.set(key, value, { ex: FEED_CACHE_TTL_SECONDS });
  } catch (_e) {
    // ignore write failures
  }
}

function csv(value: unknown) {
  const text = String(value ?? "").replace(/\r?\n/g, " ").trim();
  return `"${text.replace(/"/g, '""')}"`;
}

function textFromHtml(value: unknown) {
  return String(value ?? "")
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 5000);
}

function absoluteUrl(value: unknown, siteUrl: string) {
  const raw = String(value ?? "").trim();
  if (!raw) return "";
  try {
    return new URL(raw, siteUrl).toString();
  } catch {
    return "";
  }
}

function normalizeRetailerId(value: unknown) {
  const raw = String(value ?? "").trim();
  const slug = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
  return slug || "product";
}

function productImageUrls(product: Record<string, any>) {
  const entries = Array.isArray(product.images) ? product.images : [];
  const images = entries
    .map((image: unknown) => {
      if (typeof image === "string") return image.trim();
      if (image && typeof image === "object") return String((image as Record<string, unknown>).url || "").trim();
      return "";
    })
    .filter(Boolean);
  const primary = String(product.image || "").trim();
  return [...new Set([primary, ...images].filter(Boolean))];
}

export async function fetchProductsForFeed(limit = 2000) {
  const db = getFirebaseDb();
  const startedAt = Date.now();
  console.info(`[metaFeed] stage=firestore_read start limit=${limit}`);
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const snapshot = await Promise.race([
    db.collection("products").limit(limit).get(),
    new Promise<never>((_, reject) => {
      timeout = setTimeout(
        () => reject(new Error(`Firestore product read exceeded ${FIRESTORE_READ_TIMEOUT_MS}ms`)),
        FIRESTORE_READ_TIMEOUT_MS,
      );
    }),
  ]).finally(() => {
    if (timeout) clearTimeout(timeout);
  });
  console.info(`[metaFeed] stage=firestore_read done elapsed_ms=${Date.now() - startedAt} count=${snapshot.size}`);
  return snapshot.docs.map((doc) => ({ id: doc.id, ...(doc.data() || {}) }));
}

/** Generate CSV for the given site origin */
export async function generateCsv(siteUrl: string) {
  const products = await fetchProductsForFeed();
  const eligibleProducts = products
    .filter((product: any) => !["draft", "archived", "unlisted"].includes(String(product.status || "").toLowerCase()))
    .filter((product: any) => (product.handle || product.id) && (product.title || product.name) && productImageUrls(product).length);
  const columns = [
    "id",
    "title",
    "description",
    "availability",
    "condition",
    "price",
    "sale_price",
    "link",
    "image_link",
    "additional_image_link",
    "brand",
    "product_type",
  ];

  const rows = eligibleProducts.map((product: any) => {
      const salePrice = Number(product.price);
      const mainPrice = Number(product.compareAtPrice ?? product.price);
      const soldOut = String(product.status || "").toLowerCase() === "sold out" || String(product.status || "").toLowerCase() === "out of stock" || product.available === false || Number(product.inventoryQuantity ?? product.quantity ?? 0) <= 0;
      const inStock = !soldOut;
      const displayPrice = Number.isFinite(mainPrice) && mainPrice > 0 ? mainPrice : salePrice;
      const discountedPrice = Number.isFinite(salePrice) && salePrice > 0 ? salePrice : displayPrice;
      const retailerId = normalizeRetailerId(product.handle || product.id || product.title || product.name);

      const images = productImageUrls(product);
      return [
        retailerId,
        product.title || product.name || "",
        textFromHtml(product.descriptionHtml || product.description || product.title || product.name),
        inStock ? "in stock" : "out of stock",
        "new",
        `${Number.isFinite(displayPrice) ? displayPrice.toFixed(2) : "0.00"} INR`,
        Number.isFinite(discountedPrice) && Number(product.compareAtPrice ?? 0) > 0 && discountedPrice < displayPrice ? `${discountedPrice.toFixed(2)} INR` : "",
        absoluteUrl(`/products/${encodeURIComponent(String(product.handle || product.id || ""))}`, siteUrl),
        absoluteUrl(images[0], siteUrl),
        images
          .slice(1, MAX_ADDITIONAL_IMAGES + 1)
          .map((image: string) => absoluteUrl(image, siteUrl))
          .filter(Boolean)
          .join("|"),
        String(product.vendor || "Succulent Sphere"),
        String(product.productType || product.type || "Plants"),
      ].map(csv).join(",");
  });

  const csvText = [columns.join(","), ...rows].join("\n");
  return csvText;
}

/** Try to get CSV from Redis or from a user-provided presigned upload URL (GET). */
export async function getCachedCsv(siteUrl: string) {
  // Prefer Redis if available
  const r = await readRedisCsv(redisKeyForSite(siteUrl));
  if (r) return { source: "redis", csv: r };

  // No Redis value. If a presigned getter URL is provided, try fetching it.
  const presignedGet = String(process.env.META_CSV_GET_URL || "").trim();
  if (presignedGet) {
    try {
      const res = await fetch(presignedGet, { signal: AbortSignal.timeout(8_000) });
      if (res.ok) {
        const text = await res.text();
        return { source: "remote", csv: text };
      }
    } catch {
      // ignore
    }
  }

  return null;
}

/** Write CSV to Redis and optionally upload to a presigned PUT URL if provided. */
export async function writeCaches(csvText: string, siteUrl: string) {
  await writeRedisCsv(redisKeyForSite(siteUrl), csvText);

  // If a presigned upload URL is configured, PUT the CSV there so it becomes a durable static file.
  const presignedPut = String(process.env.META_CSV_PRESIGNED_PUT_URL || "").trim();
  if (presignedPut) {
    try {
      await fetch(presignedPut, {
        method: "PUT",
        headers: { "Content-Type": "text/csv; charset=utf-8" },
        body: csvText,
        signal: AbortSignal.timeout(8_000),
      });
    } catch (e) {
      console.info("[metaFeed] presigned PUT failed:", String((e as Error)?.message || e));
    }
  }
}

async function readGeneratedAt(): Promise<number | null> {
  if (!redisClient) return null;
  try {
    const v = await redisClient.get(GENERATED_AT_KEY);
    if (v === null || v === undefined) return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  } catch {
    return null;
  }
}

async function writeGeneratedAt(at: number) {
  if (!redisClient) return;
  try {
    await redisClient.set(GENERATED_AT_KEY, String(at), { ex: FEED_CACHE_TTL_SECONDS });
  } catch {
    // ignore write failures
  }
}

/** Generate and write caches; fall back to mock CSV if generation fails */
export async function generateAndCache(siteUrl: string) {
  const generationStartedAt = Date.now();
  console.info("[metaFeed] stage=generation start");
  try {
    // Skip the full-catalog regeneration while the feed is still fresh: the
    // hourly scheduler used to re-read the entire products collection on all
    // 24 daily runs (~2000 reads each), which alone could exhaust the
    // Firestore free-tier daily read quota. Regenerate at most once per
    // META_FEED_MAX_AGE_HOURS (default 23h).
    let stageStartedAt = Date.now();
    console.info("[metaFeed] stage=read_generated_at start");
    const generatedAt = await readGeneratedAt();
    console.info(`[metaFeed] stage=read_generated_at done elapsed_ms=${Date.now() - stageStartedAt} found=${Boolean(generatedAt)}`);
    if (generatedAt && Date.now() - generatedAt < FEED_MAX_AGE_MS) {
      stageStartedAt = Date.now();
      console.info("[metaFeed] stage=read_cached_csv start");
      const cached = await getCachedCsv(siteUrl);
      console.info(`[metaFeed] stage=read_cached_csv done elapsed_ms=${Date.now() - stageStartedAt} found=${Boolean(cached)}`);
      if (cached) {
        console.info(`[metaFeed] stage=generation done elapsed_ms=${Date.now() - generationStartedAt} source=cached_fresh`);
        return { ok: true, csv: cached.csv, source: "cached_fresh" };
      }
    }
    stageStartedAt = Date.now();
    console.info("[metaFeed] stage=build_csv start");
    const csvText = await generateCsv(siteUrl);
    console.info(`[metaFeed] stage=build_csv done elapsed_ms=${Date.now() - stageStartedAt} bytes=${Buffer.byteLength(csvText)}`);
    stageStartedAt = Date.now();
    console.info("[metaFeed] stage=write_csv_cache start");
    await writeCaches(csvText, siteUrl);
    console.info(`[metaFeed] stage=write_csv_cache done elapsed_ms=${Date.now() - stageStartedAt}`);
    stageStartedAt = Date.now();
    console.info("[metaFeed] stage=write_generated_at start");
    await writeGeneratedAt(Date.now());
    console.info(`[metaFeed] stage=write_generated_at done elapsed_ms=${Date.now() - stageStartedAt}`);
    console.info(`[metaFeed] stage=generation done elapsed_ms=${Date.now() - generationStartedAt} source=generated`);
    return { ok: true, csv: csvText, source: "generated" };
  } catch (e) {
    console.info(`[metaFeed] stage=generation failed elapsed_ms=${Date.now() - generationStartedAt} error=${String((e as Error)?.message || e)}`);
    // Try to return any cached CSV
    const cached = await getCachedCsv(siteUrl);
    if (cached) return { ok: true, csv: cached.csv, source: cached.source };

    // As last resort, build a small fallback from bundled mockProducts
    try {
      const columns = [
        "id",
        "title",
        "description",
        "availability",
        "condition",
        "price",
        "sale_price",
        "link",
        "image_link",
        "additional_image_link",
        "brand",
        "product_type",
      ];
      const rows = mockProducts.slice(0, 50).map((product: any) => {
        const retailerId = normalizeRetailerId(product.handle || product.id || product.title || product.name);
        const inStock = product.available !== false;
        const images = productImageUrls(product);
        return [
          retailerId,
          product.title || product.name || "",
          textFromHtml(product.description || product.title || product.name || ""),
          inStock ? "in stock" : "out of stock",
          "new",
          `${Number.isFinite(Number(product.price)) ? Number(product.price).toFixed(2) : "0.00"} INR`,
          "",
          absoluteUrl(`/products/${encodeURIComponent(String(product.handle || product.id || ""))}`, siteUrl),
          absoluteUrl(images[0] || product.image, siteUrl),
          images
            .slice(1, MAX_ADDITIONAL_IMAGES + 1)
            .map((image: string) => absoluteUrl(image, siteUrl))
            .filter(Boolean)
            .join("|"),
          String(product.productType || product.type || "Succulent Plant"),
          String(product.productType || product.type || "Plants"),
        ].map(csv).join(",");
      });
      const csvText = [[...columns].join(","), ...rows].join("\n");
      // Cache fallback
      await writeCaches(csvText, siteUrl);
      return { ok: true, csv: csvText, source: "fallback_mock" };
    } catch (fallbackError) {
      console.info("[metaFeed] fallback failed:", String((fallbackError as Error)?.message || fallbackError));
      return { ok: false, error: String((e as Error)?.message || e) };
    }
  }
}
