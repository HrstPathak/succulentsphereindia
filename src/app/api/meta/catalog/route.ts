import { getFirebaseDb } from "@/lib/firebase-admin";
import { mockProducts } from "@/data/mockProducts";
import { Redis } from "@upstash/redis";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// In-process cache to reduce Firestore reads and avoid timeouts for crawlers like Meta.
// This is a best-effort cache for server instances. For reliable cross-instance caching,
// we use Upstash Redis when configured. The code prefers Redis (shared) then in-process cache.
let _cachedCsv: string | null = null;
let _cachedAt = 0;
let _cachedSiteUrl = "";
const CACHE_TTL_SECONDS = 60 * 60; // 1 hour
const REDIS_KEY = "meta:catalog:csv";

let redisClient: Redis | null = null;
try {
  const url = String(process.env.KV_REST_API_URL || "").trim();
  const token = String(process.env.KV_REST_API_TOKEN || "").trim();
  if (url && token) redisClient = new Redis({ url, token });
} catch {
  redisClient = null;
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
    await redisClient.set(key, value, { ex: CACHE_TTL_SECONDS });
  } catch (_e) {
    // ignore write failures
  }
}

function csvResponse(value: string, cacheStatus?: string) {
  return new Response(value, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": 'inline; filename="succulent-sphere-meta-catalog.csv"',
      "Cache-Control": `public, s-maxage=${CACHE_TTL_SECONDS}, stale-while-revalidate=${CACHE_TTL_SECONDS}`,
      ...(cacheStatus ? { "X-Cache-Status": cacheStatus } : {}),
    },
  });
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

function siteOrigin(request: Request) {
  const configured = String(process.env.NEXT_PUBLIC_SITE_URL || "").trim();
  if (configured) return configured.replace(/\/$/, "");
  return new URL(request.url).origin;
}

async function fetchProductsForFeed() {
  const db = getFirebaseDb();
  // Fetch only top-level product documents. Keep result projection minimal to reduce bandwidth.
  const snapshot = await db.collection("products").limit(2000).get();
  return snapshot.docs.map((doc) => ({ id: doc.id, ...(doc.data() || {}) }));
}

function productImageUrls(product: Record<string, any>) {
  const images = (Array.isArray(product.images) ? product.images : [])
    .map((image: unknown) => {
      if (typeof image === "string") return image.trim();
      if (image && typeof image === "object") return String((image as Record<string, unknown>).url || "").trim();
      return "";
    })
    .filter(Boolean);
  return [...new Set([String(product.image || "").trim(), ...images].filter(Boolean))];
}

/** Public Meta Commerce Manager data feed. Configure it as a scheduled URL feed. */
export async function GET(request: Request) {
  const siteUrl = siteOrigin(request);
  // The feed includes absolute product and image URLs, so keep separate shared
  // entries if the same deployment serves more than one public hostname.
  const redisKey = `${REDIS_KEY}:${encodeURIComponent(siteUrl)}`;

  // Serve cached CSV if fresh.
  const now = Date.now();
  if (_cachedCsv && _cachedSiteUrl === siteUrl && now - _cachedAt < CACHE_TTL_SECONDS * 1000) {
    return csvResponse(_cachedCsv, "INSTANCE");
  }

  // Instance memory is lost on cold starts. Use the shared Redis copy before
  // scanning Firestore and rebuilding a potentially large CSV.
  const sharedCsv = await readRedisCsv(redisKey);
  if (sharedCsv) {
    _cachedCsv = sharedCsv;
    _cachedAt = Date.now();
    _cachedSiteUrl = siteUrl;
    return csvResponse(sharedCsv, "SHARED");
  }

  // Try to build a fresh feed. If Firestore fails, return stale cached data if available.
  try {
    const products = await fetchProductsForFeed();
    const eligibleProducts = products
      .filter((product: any) => !["draft", "archived", "unlisted"].includes(String(product.status || "").toLowerCase()))
      .filter((product: any) => (product.handle || product.id) && (product.title || product.name) && productImageUrls(product).length);
    const maxExtraImages = eligibleProducts.reduce(
      (max: number, product: any) => Math.max(max, productImageUrls(product).length - 1),
      0,
    );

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
      ...Array.from({ length: maxExtraImages }, (_, index) =>
        index === 0 ? "additional_image_link" : `additional_image_link_${index + 1}`,
      ),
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
          ...Array.from({ length: maxExtraImages }, (_, index) => absoluteUrl(images[index + 1] || "", siteUrl)),
          String(product.vendor || "Succulent Sphere"),
          String(product.productType || product.type || "Plants"),
        ].map(csv).join(",");
      });

    const csvText = [columns.join(","), ...rows].join("\n");

    // Cache the generated CSV
    _cachedCsv = csvText;
    _cachedAt = Date.now();
    _cachedSiteUrl = siteUrl;
    await writeRedisCsv(redisKey, csvText);

    return csvResponse(csvText, "MISS");
  } catch (error) {
    // If generating fresh feed fails, return stale cached content if available.
    // Log a concise message and avoid printing error objects to prevent source-map noise.
    console.info(`[meta catalog] feed generation failed: ${String((error as Error)?.message || error)}`);
    if (_cachedCsv && _cachedSiteUrl === siteUrl) {
      return csvResponse(_cachedCsv, "STALE");
    }

    // As a last resort, serve a small fallback feed from bundled mock data so crawlers get a valid payload.
    try {
      const fallbackProducts = mockProducts.slice(0, 50);
      const maxExtraImages = fallbackProducts.reduce(
        (max: number, product: any) => Math.max(max, productImageUrls(product).length - 1),
        0,
      );
      const fallbackRows = fallbackProducts.map((product: any) => {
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
            ...Array.from({ length: maxExtraImages }, (_, index) => absoluteUrl(images[index + 1] || "", siteUrl)),
            String(product.productType || product.type || "Succulent Plant"),
            String(product.productType || product.type || "Plants"),
          ].map(csv).join(",");
        });
      const csvText = [[
        "id",
        "title",
        "description",
        "availability",
        "condition",
        "price",
        "sale_price",
        "link",
        "image_link",
        ...Array.from({ length: maxExtraImages }, (_, index) =>
          index === 0 ? "additional_image_link" : `additional_image_link_${index + 1}`,
        ),
        "brand",
        "product_type",
      ].join(","), ...fallbackRows].join("\n");

      // Cache fallback so subsequent requests are fast
      _cachedCsv = csvText;
      _cachedAt = Date.now();
      _cachedSiteUrl = siteUrl;
      await writeRedisCsv(redisKey, csvText);

      return csvResponse(csvText, "FALLBACK_MOCK");
    } catch (fallbackError) {
      console.info(`[meta catalog] fallback generation failed: ${String((fallbackError as Error)?.message || fallbackError)}`);
      return new Response("Service unavailable", { status: 503, headers: { "Cache-Control": "no-store" } });
    }
  }
}
