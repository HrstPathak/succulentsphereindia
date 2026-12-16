import "server-only";

import { cache } from "react";
import { FieldPath } from "firebase-admin/firestore";
import { MAX_PINNED_ARTICLES, comparePinnedOrder } from "@/lib/article-pinning";
import { getFirebaseDb } from "@/lib/firebase-admin";
import { cacheDelete, cacheDeleteAwaited, cacheGet, cacheSet } from "@/lib/redis";
import { getReviewStats, type ProductReview } from "@/lib/reviews";
import { getWalletSummary, type WalletSummary } from "@/lib/wallet";
import { getOrderGrandTotal, getOrderPaymentSummary } from "@/lib/orderAmounts";
import { normalizeImageUrl, normalizeMediaReferences } from "@/lib/imageUrl";

export interface ProductQueryOptions {
  first?: number;
  after?: string | null;
  sortKey?: "BEST_SELLING" | "CREATED_AT" | "PRICE" | "RELEVANCE" | "TITLE";
  reverse?: boolean;
  cache?: RequestCache;
  next?: { revalidate?: number; tags?: string[] };
}

export interface RecommendationProduct {
  id: string; title: string; handle: string; description: string; tags: string[]; category: string;
  careLevel: string; indoorOutdoor: string; price: string; compareAtPrice?: string | null; currency: string;
  image: string; imageAlt?: string; available: boolean; collections: string[];
}

export interface FirebaseArticle {
  id: string; handle: string; title: string; excerpt: string; seoDescription: string; authorName: string;
  contentHtml: string; publishedAt: string; image: { url: string; altText: string; width: number; height: number } | null;
  blogHandle: string; blogTitle: string;
  status?: string;
  pinned?: boolean;
  pinnedAt?: string;
  /** 0-based position among pinned blogs (0 = first card on the home rail). */
  pinnedOrder?: number;
}

export interface FirebaseCustomerOrder {
  id: string; orderNumber: number; processedAt: string; fulfillmentStatus: string; financialStatus: string;
  tags?: string[]; fulfillmentOrderStatuses?: string[]; tracking?: FirebaseOrderTrackingEntry[]; fulfillmentEvents?: string[];
  lineItems: FirebaseCustomerOrderLineItem[];
  currentSubtotalPrice?: Money; currentTotalShippingPrice?: Money; currentTotalTax?: Money; currentTotalPrice?: Money;
  totalPrice: Money;
  paymentMode?: string;
  paymentStatus?: string;
  paymentReceived?: number;
  codDepositAmount?: number;
  codBalance?: number;
  codFee?: number;
  discount?: number;
  shippingAddress?: FirebaseOrderShippingAddress;
}
export interface FirebaseOrderTrackingEntry { number: string; url: string; company: string; }
export interface FirebaseOrderShippingAddress {
  fullName: string; address: string; city: string; state: string; pincode: string; phone: string;
}
export interface FirebaseCustomerOrderLineItem {
  id: string; title: string; quantity: number; variantTitle: string; productHandle: string; image: string; imageAlt?: string;
  customAttributes?: { key: string; value: string }[]; originalTotalPrice?: Money; discountedTotalPrice?: Money; price: Money;
}
export interface FirebaseCustomerAddress {
  id: string; firstName: string; lastName: string; company: string; address1: string; address2: string; city: string;
  province: string; country: string; zip: string; phone: string;
}
export interface FirebaseAuthenticatedCustomer {
  id: string; firstName: string; lastName: string; displayName: string; email: string; phone: string | null;
  defaultAddressId: string | null; addresses: FirebaseCustomerAddress[]; orders: FirebaseCustomerOrder[];
  wallet?: WalletSummary;
}
export type Money = { amount: string; currencyCode: string };

function string(value: unknown, fallback = "") { return typeof value === "string" ? value : value == null ? fallback : String(value); }
function numeric(value: unknown, fallback = 0) { const n = Number(value); return Number.isFinite(n) ? n : fallback; }
function optionalNumeric(value: unknown) { if (value === undefined || value === null || String(value).trim() === "") return undefined; const n = Number(value); return Number.isFinite(n) ? n : undefined; }
function list(value: unknown): string[] { return Array.isArray(value) ? value.map((item) => string(item).trim()).filter(Boolean) : []; }
function cleanHtml(value: unknown) { return string(value).replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim(); }
function normaliseHandle(value: unknown) {
  const raw = Array.isArray(value) ? value[0] : value;
  return string(raw).trim().replace(/^\/+|\/+$/g, "").split("/").pop()?.trim() || "";
}
function money(value: unknown, fallback = "0.00"): Money {
  const data = value && typeof value === "object" ? value as Record<string, unknown> : {};
  return { amount: string(data.amount ?? fallback), currencyCode: string(data.currencyCode ?? "INR") };
}

function mapProduct(id: string, raw: Record<string, unknown>, reviews: ProductReview[] = []) {
  const images = Array.isArray(raw.images) ? raw.images : [];
  const orderedImages = images.length
    ? images
        .map((item) => typeof item === "object" && item ? string((item as Record<string, unknown>).url) : string(item))
        .filter(Boolean)
        .map((url) => normalizeImageUrl(url))
    : [normalizeImageUrl(string(raw.image), "")].filter(Boolean);
  const firstImage = orderedImages[0] || string(raw.image) || "/assets/product-1.jpg";
  const firstImageUrl = normalizeImageUrl(firstImage);
  const firstImageAlt = typeof images[0] === "object" && images[0] ? string((images[0] as Record<string, unknown>).altText) : string(raw.imageAlt);
  const stats = getReviewStats(reviews);
  const price = numeric(raw.price);
  const inventory = numeric(raw.inventoryQuantity ?? raw.quantity ?? raw.totalInventory, 0);
  const status = string(raw.status, "active").toLowerCase();
  const soldOut = status === "sold out" || status === "out of stock" || raw.available === false || inventory <= 0;
  return {
    ...raw,
    id,
    title: string(raw.title, "Untitled"), handle: string(raw.handle), description: string(raw.description),
    descriptionHtml: string(raw.descriptionHtml || raw.description), image: firstImageUrl || "/assets/product-1.jpg", imageAlt: firstImageAlt,
    images: orderedImages.length ? orderedImages : [firstImageUrl],
    imageAlts: orderedImages.length ? orderedImages.map((_, index) => typeof (images[index] as Record<string, unknown> | undefined) === "object" && (images[index] as Record<string, unknown> | undefined) ? string((images[index] as Record<string, unknown>).altText) : "") : [firstImageAlt],
    price: price.toFixed(2), compareAtPrice: raw.compareAtPrice == null ? null : numeric(raw.compareAtPrice).toFixed(2),
    currency: string(raw.currency, "INR"), quantity: inventory, inventoryQuantity: inventory, totalInventory: inventory,
    available: !soldOut, availability: soldOut ? "OutOfStock" : "InStock",
    status, tags: list(raw.tags), collections: list(raw.collections), type: string(raw.type || raw.productType || "General"),
    productType: string(raw.productType || raw.type || "General"), careLevel: string(raw.careLevel), indoorOutdoor: string(raw.indoorOutdoor), createdAt: string(raw.createdAt),
    rating: stats.reviewCount ? stats.averageRating : numeric(raw.rating, 0) || undefined, reviewCount: stats.reviewCount || numeric(raw.reviewCount, 0),
    reviews, faqs: Array.isArray(raw.faqs) ? raw.faqs : [], seoTitle: string(raw.seoTitle), seoDescription: string(raw.seoDescription),
  };
}

/** How many published reviews a product page renders. */
const PRODUCT_REVIEW_DISPLAY_LIMIT = 50;

/**
 * Hard ceiling on documents the index-less fallback will read for one product.
 *
 * Deliberately higher than PRODUCT_REVIEW_DISPLAY_LIMIT: because the fallback
 * has no orderBy, Firestore returns an arbitrary subset once a product exceeds
 * this number, so the margin keeps every currently-realistic product (max 6
 * reviews today) on the exact, ordered path. It exists purely as a blast
 * radius, not as a display limit.
 */
const FALLBACK_REVIEW_READ_LIMIT = 200;

/** Redis key for one product's published reviews. */
const reviewsRedisKey = (productId: string) => `catalog:reviews:v1:${productId}`;

/**
 * Drops a product's cached review list.
 *
 * Call this after ANY write that changes a product's reviews: customer
 * submit/edit/delete, admin moderation (published/hidden) and admin creation.
 * A newly published review is the case that matters most — the storefront
 * product page and its star rating are both rendered from this cache, so a
 * stale entry means a review the customer just wrote never appears.
 */
export function invalidateProductReviewsCache(productId: string | null | undefined): void {
  const id = String(productId || "").trim();
  if (!id) return;
  void cacheDelete(reviewsRedisKey(id));
}

export async function invalidateProductReviewsCacheAsync(productId: string | null | undefined): Promise<void> {
  const id = String(productId || "").trim();
  if (!id) return;
  await cacheDeleteAwaited(reviewsRedisKey(id));
}

async function readReviewsFromFirestore(productId: string) {
  const map = (snapshot: FirebaseFirestore.QuerySnapshot) =>
    snapshot.docs
      .map((doc) => ({ id: doc.id, ...doc.data() } as ProductReview))
      .sort((a, b) => string(b.createdAt).localeCompare(string(a.createdAt)));

  // Preferred path: ordering by createdAt on top of the two equality filters
  // needs the composite index (productId, status, createdAt). It is the only
  // path that both sorts correctly AND caps the read at 50 documents.
  try {
    return map(
      await getFirebaseDb()
        .collection("reviews")
        .where("productId", "==", productId)
        .where("status", "==", "published")
        .orderBy("createdAt", "desc")
        .limit(PRODUCT_REVIEW_DISPLAY_LIMIT)
        .get(),
    );
  } catch {
    // Index absent. Two equality filters on single fields are served by the
    // automatic single-field indexes, so this query still runs — it just cannot
    // order or cap server-side.
    //
    // The .limit() is what stops a product with thousands of reviews from
    // reading every one of them, which was the original risk in the unbounded
    // fallback. Be precise about what it costs: WITHOUT an orderBy Firestore
    // returns an ARBITRARY subset once a product exceeds this limit, so a
    // product with more than 200 published reviews would show an arbitrary
    // selection rather than the 50 most recent.
    //
    // That is a deliberate trade: a wrong-ish review list is acceptable, a
    // single product consuming a quarter of the daily read quota is not. At
    // the current maximum of 6 reviews per product the two are identical.
    // Creating the (productId, status, createdAt) composite index removes the
    // trade-off entirely and makes the query above the one that runs.
    return map(
      await getFirebaseDb()
        .collection("reviews")
        .where("productId", "==", productId)
        .where("status", "==", "published")
        .limit(FALLBACK_REVIEW_READ_LIMIT)
        .get(),
    );
  }
}

async function getReviewsForProduct(productId: string): Promise<ProductReview[]> {
  const key = reviewsRedisKey(productId);
  const cached = await cacheGet<ProductReview[]>(key);
  // An empty array is a legitimate cache value ("this product has no reviews"),
  // so only null/undefined counts as a miss. JSON round-tripping is safe here
  // because every field on ProductReview is a string, number or boolean.
  if (Array.isArray(cached)) return cached;

  const reviews = await readReviewsFromFirestore(productId);
  void cacheSet(key, reviews);
  return reviews;
}

// Catalog cache: allProducts() powers every storefront catalog path (shop,
// collections, /api/products, search, combo). Each call used to read the whole
// products collection (up to 1000 docs) — multiplied by every filter/sort/
// pagination request and every ISR regeneration, that alone could exhaust the
// Firestore free-tier daily read quota.
//
// The cache has three tiers now:
//
//   1. per-instance memory  — microseconds, but dies with the process
//   2. shared Redis         — survives cold starts, so a NEW Vercel instance
//                             pays 1 Redis GET instead of 147 Firestore reads
//   3. Firestore            — only when both miss, and only the winner writes
//
// Tier 2 is the one that matters on serverless. The CDN (s-maxage in
// next.config.js) already absorbs repeat visits, so by the time a request
// reaches this function the CDN entry has usually expired — meaning it is
// typically a COLD instance. Before Redis, every one of those paid a full
// Firestore read. Now only the very first pays.
//
// The matching client half of this lives in src/lib/cachedFetch.ts.
const CATALOG_CACHE_TTL_MS =
  Math.max(30_000, Number.parseInt(process.env.CATALOG_CACHE_TTL_MS || "", 10) || 5 * 60 * 1000);
const CATALOG_REDIS_KEY = "catalog:products:v9";
let catalogCache: { at: number; items: ReturnType<typeof mapProduct>[] } | null = null;
let catalogRefresh: Promise<ReturnType<typeof mapProduct>[]> | null = null;

/**
 * Clears the catalog everywhere it is held.
 *
 * Must also drop the shared Redis copy, not just this instance's memory. The
 * admin product routes call this after a write; without the DEL the new price
 * would stay invisible sitewide until the Redis TTL expired, which for a store
 * means selling at the wrong number. The Redis delete is fire-and-forget so a
 * cache outage cannot delay or fail the admin's save.
 */
export function invalidateCatalogCache() {
  catalogCache = null;
  catalogRefresh = null;
  void cacheDelete(CATALOG_REDIS_KEY);
}

export async function invalidateCatalogCacheAsync(): Promise<void> {
  catalogCache = null;
  catalogRefresh = null;
  await cacheDeleteAwaited(CATALOG_REDIS_KEY);
}

async function readCatalogFromFirestore() {
  const snapshot = await getFirebaseDb().collection("products").limit(1000).get();
  // Catalog and filter pages do not need every individual review document.
  // Fetching reviews once per product made a 119-item catalog request issue
  // hundreds of Firestore reads and delayed normal storefront pages.
  return snapshot.docs.map((doc) => mapProduct(doc.id, doc.data()));
}

export async function fetchAllProductsListFromFirestore(options: ProductQueryOptions = {}) {
  return sortProducts(await readCatalogFromFirestore(), options);
}

export async function fetchProductHandlesForStaticGeneration() {
  const snapshot = await getFirebaseDb().collection("products").select("handle").get();
  return snapshot.docs
    .map((doc) => string(doc.get("handle")).trim())
    .filter(Boolean);
}

/** Reads the shared copy. Returns null on a miss, a bad shape, or any error. */
async function readCatalogFromRedis() {
  const cached = await cacheGet<ReturnType<typeof mapProduct>[]>(CATALOG_REDIS_KEY);
  if (!Array.isArray(cached) || !cached.length) return null;
  // Guard the shape: a truncated or hand-edited key must degrade to Firestore
  // rather than poison the storefront with undefined products.
  if (!cached.every((item) => item && typeof item === "object" && typeof item.id === "string")) {
    return null;
  }
  return cached;
}

async function loadCatalog() {
  const cached = await readCatalogFromRedis();
  if (cached) return cached;

  const items = await readCatalogFromFirestore();
  // Best-effort populate for the next cold instance. A failure here costs
  // nothing but a future Firestore read.
  void cacheSet(CATALOG_REDIS_KEY, items);
  return items;
}

async function allProducts() {
  const now = Date.now();
  if (catalogCache && now - catalogCache.at < CATALOG_CACHE_TTL_MS) {
    return catalogCache.items;
  }

  // Stale-while-revalidate: once the TTL lapses, return the previous snapshot
  // immediately and refresh in the background. Callers never queue behind a
  // cold Firestore read, and a single shared refresh serves every concurrent
  // request instead of one read per request.
  if (catalogCache) {
    if (!catalogRefresh) {
      catalogRefresh = loadCatalog()
        .then((items) => {
          catalogCache = { at: Date.now(), items };
          return items;
        })
        .finally(() => {
          catalogRefresh = null;
        });
    }
    return catalogCache.items;
  }

  // Cold start: nothing to serve yet, so wait for the first real read.
  if (!catalogRefresh) {
    catalogRefresh = loadCatalog()
      .then((items) => {
        catalogCache = { at: Date.now(), items };
        return items;
      })
      .finally(() => {
        catalogRefresh = null;
      });
  }
  return catalogRefresh;
}

function sortProducts(items: any[], options: ProductQueryOptions) {
  const multiplier = options.reverse ? -1 : 1;
  const key = options.sortKey || "BEST_SELLING";
  return [...items].sort((a, b) => {
    let result = 0;
    if (key === "PRICE") result = numeric(a.price) - numeric(b.price);
    else if (key === "TITLE") result = string(a.title).localeCompare(string(b.title));
    else if (key === "CREATED_AT") result = string(a.createdAt).localeCompare(string(b.createdAt));
    else result = numeric(b.salesCount ?? b.reviewCount) - numeric(a.salesCount ?? a.reviewCount);
    return result * multiplier;
  });
}

function queryMatches(product: any, rawQuery: string) {
  const query = string(rawQuery).trim().toLowerCase();
  if (!query) return true;
  const tagMatches = [...query.matchAll(/tag:\"([^\"]+)\"/g)].map((match) => match[1].toLowerCase());
  const typeMatches = [...query.matchAll(/product_type:\"([^\"]+)\"/g)].map((match) => match[1].toLowerCase());
  if (tagMatches.length && !tagMatches.every((tag) => list(product.tags).some((item) => item.toLowerCase() === tag))) return false;
  if (typeMatches.length && !typeMatches.every((type) => string(product.productType || product.type).toLowerCase() === type)) return false;
  const terms = query.replace(/tag:\"[^\"]+\"|product_type:\"[^\"]+\"|[()]/g, " ").replace(/\b(and|or)\b/g, " ").replace(/\"/g, " ").split(/\s+/).filter((term) => term.length > 1);
  const searchable = [product.title, product.description, product.productType, ...list(product.tags), ...list(product.collections)].join(" ").toLowerCase();
  return !terms.length || terms.some((term) => searchable.includes(term));
}

export async function fetchProductsByQuery(searchQuery: string, options: ProductQueryOptions = {}) {
  const first = Math.max(1, Math.min(options.first || 24, 100));
  const products = sortProducts((await allProducts()).filter((product) => queryMatches(product, searchQuery)), options);
  return { edges: products.slice(0, first).map((node) => ({ node })), pageInfo: { hasNextPage: products.length > first, endCursor: null } };
}
export async function fetchProductsList(limit = 24, options: ProductQueryOptions = {}) { return sortProducts(await allProducts(), options).slice(0, limit); }
export async function fetchAllProductsList(options: ProductQueryOptions = {}) { return sortProducts(await allProducts(), options); }
/**
 * Product lookup by handle, deduplicated per request.
 *
 * A product page resolves its product TWICE: once in `generateMetadata` for
 * the title/description/OG tags, and once in the page body for the render.
 * Nothing shared the result, so each page view issued two identical Firestore
 * reads for the document and two for its reviews.
 *
 * React's `cache()` scopes the memo to a single server render, which is
 * exactly the lifetime of the duplicate we want to collapse. It is request-
 * scoped, not global, so it cannot serve one visitor's product to another, and
 * it does not outlive the render — a price edited by the admin is picked up on
 * the very next request rather than being pinned in memory.
 *
 * Outside a React render (a script, a cron) `cache()` degrades to a plain
 * call, so behaviour is unchanged there.
 */
const fetchProductByHandleCached = cache(async (handle: string) => {
  const snapshot = await getFirebaseDb().collection("products").where("handle", "==", handle).limit(1).get();
  if (snapshot.empty) return null;
  const doc = snapshot.docs[0]!;
  const reviews = await getReviewsForProduct(doc.id);
  return mapProduct(doc.id, doc.data(), reviews);
});

export async function fetchProductByHandle(handleInput: unknown) {
  const handle = normaliseHandle(handleInput); if (!handle) return null;
  return fetchProductByHandleCached(handle);
}
export async function fetchProductsByIds(ids: string[]) {
  const uniqueIds = [...new Set(ids.map((id) => string(id).trim()).filter(Boolean))].slice(0, 30);
  if (!uniqueIds.length) return [];

  // The wishlist hydrates through this function on every page load. When the
  // in-memory catalog cache is already warm (any storefront catalog page warms
  // it) serve the hits straight from memory and only round-trip Firestore for
  // ids that are not in it — no reads, no added latency for the common case.
  const byId = new Map<string, any>();
  if (catalogCache && Date.now() - catalogCache.at < CATALOG_CACHE_TTL_MS) {
    const wanted = new Set(uniqueIds);
    for (const item of catalogCache.items) {
      if (wanted.has(item.id)) byId.set(item.id, item);
    }
  }

  const missingIds = uniqueIds.filter((id) => !byId.has(id));
  if (missingIds.length) {
    const chunks: string[][] = []; for (let i = 0; i < missingIds.length; i += 30) chunks.push(missingIds.slice(i, i + 30));
    const snapshots = await Promise.all(chunks.map((chunk) => getFirebaseDb().collection("products").where(FieldPath.documentId(), "in", chunk).get()));
    for (const doc of snapshots.flatMap((snapshot) => snapshot.docs)) byId.set(doc.id, mapProduct(doc.id, doc.data()));
  }

  return uniqueIds.map((id) => byId.get(id)).filter(Boolean);
}
export async function fetchRecommendationCandidates(handleInput: unknown, maxCandidates = 30) {
  const current = await fetchProductByHandle(handleInput); if (!current) return { current: null, candidates: [] as RecommendationProduct[] };
  const candidates = (await allProducts()).filter((item) => item.id !== current.id).map((item) => ({ item, score: (item.productType === current.productType ? 20 : 0) + item.tags.filter((tag: string) => current.tags.includes(tag)).length * 5 + (item.available ? 5 : 0) })).sort((a, b) => b.score - a.score).slice(0, maxCandidates).map(({ item }) => ({ id: item.id, title: item.title, handle: item.handle, description: item.description, tags: item.tags, category: item.productType, careLevel: string(item.careLevel), indoorOutdoor: string(item.indoorOutdoor), price: item.price, compareAtPrice: item.compareAtPrice, currency: item.currency, image: item.image, imageAlt: item.imageAlt, available: item.available, collections: item.collections }));
  return { current: { id: current.id, title: current.title, handle: current.handle, description: current.description, tags: current.tags, category: current.productType, careLevel: string(current.careLevel), indoorOutdoor: string(current.indoorOutdoor), price: current.price, compareAtPrice: current.compareAtPrice, currency: current.currency, image: current.image, imageAlt: current.imageAlt, available: current.available, collections: current.collections }, candidates };
}

function mapArticle(id: string, data: Record<string, unknown>): FirebaseArticle {
  const image = data.image && typeof data.image === "object" ? data.image as Record<string, unknown> : null;
  const imageUrl = image ? string(image.url) : "";
  return { id, handle: string(data.handle), title: string(data.title), excerpt: string(data.excerpt) || cleanHtml(data.contentHtml).slice(0, 160), seoDescription: string(data.seoDescription) || cleanHtml(data.contentHtml).slice(0, 220), authorName: string(data.authorName, "Succulent Sphere Editorial Team"), contentHtml: normalizeMediaReferences(data.contentHtml), publishedAt: string(data.publishedAt), status: string(data.status, "published"), pinned: data.pinned === true, pinnedAt: string(data.pinnedAt), pinnedOrder: data.pinnedOrder === null || data.pinnedOrder === undefined || !Number.isFinite(Number(data.pinnedOrder)) ? undefined : Number(data.pinnedOrder), image: image ? { url: imageUrl ? normalizeImageUrl(imageUrl) : "", altText: string(image.altText, string(data.title)), width: numeric(image.width, 1600), height: numeric(image.height, 900) } : null, blogHandle: string(data.blogHandle, "plant-care"), blogTitle: string(data.blogTitle, "Plant Care") };
}
export async function fetchPlantCareArticles(limit = 24): Promise<FirebaseArticle[]> {
  // Note: deliberately NOT using .where("status","==","published") here —
  // combining a where() equality filter with orderBy() on a different field
  // requires a composite Firestore index, which we'd rather not depend on.
  // We fetch by publishedAt (single-field, auto-indexed) and filter drafts
  // in memory instead — same result, no index needed.
  const snapshot = await getFirebaseDb().collection("articles").orderBy("publishedAt", "desc").limit(limit).get();
  const published = snapshot.docs
    .map((doc) => mapArticle(doc.id, doc.data()))
    .filter((a) => a.status === "published");
  // Pinned articles float to the top (in the rail order the admin arranged),
  // then the rest by publish date
  return published
    .sort((a, b) => {
      const pa = a.pinned ? 1 : 0;
      const pb = b.pinned ? 1 : 0;
      if (pa !== pb) return pb - pa;
      if (pa === 1) return comparePinnedOrder(a, b);
      return String(b.publishedAt).localeCompare(String(a.publishedAt));
    })
    .slice(0, limit);
}
export async function fetchPinnedPlantCareArticles(limit = MAX_PINNED_ARTICLES): Promise<FirebaseArticle[]> {
  // Single-field where() on "pinned" (auto-indexed) + in-memory sort/filter —
  // no composite index required. Drafts are excluded. Several blogs can be
  // pinned at once, so we trim to `limit` after ordering them exactly like the
  // home page rail (pinnedOrder 0 = first card).
  const snapshot = await getFirebaseDb()
    .collection("articles")
    .where("pinned", "==", true)
    .limit(limit * 3)
    .get();
  return snapshot.docs
    .map((doc) => mapArticle(doc.id, doc.data()))
    .filter((a) => a.status === "published")
    .sort(comparePinnedOrder)
    .slice(0, limit);
}

export async function fetchPlantCareArticleByHandle(handleInput: unknown): Promise<FirebaseArticle | null> {
  const handle = normaliseHandle(handleInput);
  const snapshot = await getFirebaseDb().collection("articles").where("handle", "==", handle).limit(1).get();
  if (snapshot.empty) return null;
  const article = mapArticle(snapshot.docs[0]!.id, snapshot.docs[0]!.data());
  // Drafts stay hidden from direct URLs until they are published
  return article.status === "published" ? article : null;
}
function mapOrder(id: string, raw: Record<string, any>): FirebaseCustomerOrder {
  const lineItems = Array.isArray(raw.lineItems) ? raw.lineItems : [];
  const customer = raw.customer && typeof raw.customer === "object" ? raw.customer : {};
  const address = raw.shippingAddress && typeof raw.shippingAddress === "object" ? raw.shippingAddress : {};
  const payment = getOrderPaymentSummary(raw);
  const grandTotal = payment.grandTotal;
  const rawPaymentMode = String(raw.paymentMode || raw.payment_method).trim().toLowerCase();
  const financialStatus = string(raw.financialStatus, "PENDING");
  const paymentStatus = string(raw.paymentStatus);
  const paymentMode = rawPaymentMode === "admin_test"
    ? "admin_test"
    : payment.paymentMode === "COD"
      ? payment.depositAmount > 0 ? "cod_deposit" : "cod"
      : "prepaid";
  const paidStatus = ["PAID", "CAPTURED", "SUCCESS"].includes(financialStatus.toUpperCase()) || ["paid", "captured", "success"].includes(paymentStatus.toLowerCase());
  const explicitPaidAmount = optionalNumeric(raw.paymentReceived ?? raw.paidAmount ?? raw.razorpayAmount);
  const paymentReceived = paymentMode === "admin_test"
    ? 0
    : payment.paymentMode === "COD"
      ? payment.paidAmount
      : explicitPaidAmount ?? (paidStatus ? grandTotal : 0);
  const totalCurrency =
    raw.currentTotalPrice?.currencyCode ||
    raw.totalPrice?.currencyCode ||
    raw.currency ||
    "INR";
  return {
    id,
    orderNumber: numeric(raw.orderNumber),
    processedAt: string(raw.processedAt || raw.createdAt),
    fulfillmentStatus: string(raw.fulfillmentStatus, "UNFULFILLED"),
    financialStatus,
    paymentMode,
    paymentStatus,
    paymentReceived,
    codDepositAmount: payment.depositAmount,
    codBalance: payment.codBalance,
    codFee: optionalNumeric(raw.codFee),
    discount: optionalNumeric(raw.discount),
    shippingAddress: {
      fullName: string(customer.fullName || customer.name || address.fullName || raw.customerName),
      address: string(customer.address || address.address || address.address1 || raw.address),
      city: string(customer.city || address.city || raw.city),
      state: string(customer.state || address.state || raw.state),
      pincode: string(customer.pincode || address.pincode || address.zip || raw.pincode),
      phone: string(customer.phone || address.phone || raw.phone),
    },
    tags: list(raw.tags),
    fulfillmentOrderStatuses: list(raw.fulfillmentOrderStatuses),
    tracking: Array.isArray(raw.tracking) ? raw.tracking.map((x: any) => ({ number: string(x.number), url: string(x.url), company: string(x.company) })) : [],
    fulfillmentEvents: list(raw.fulfillmentEvents),
    lineItems: lineItems.map((item: any, index: number) => ({ id: string(item.id, `${id}-${index}`), title: string(item.title), quantity: numeric(item.quantity, 1), variantTitle: string(item.variantTitle), productHandle: string(item.productHandle), image: string(item.image), imageAlt: string(item.imageAlt), customAttributes: Array.isArray(item.customAttributes) ? item.customAttributes : [], originalTotalPrice: item.originalTotalPrice ? money(item.originalTotalPrice) : undefined, discountedTotalPrice: item.discountedTotalPrice ? money(item.discountedTotalPrice) : undefined, price: money(item.price ?? { amount: item.unitPrice, currencyCode: raw.currency || "INR" }) })),
    currentSubtotalPrice: raw.currentSubtotalPrice ? money(raw.currentSubtotalPrice) : money({ amount: raw.subtotal, currencyCode: raw.currency || "INR" }),
    currentTotalShippingPrice: raw.currentTotalShippingPrice ? money(raw.currentTotalShippingPrice) : money({ amount: raw.shipping, currencyCode: raw.currency || "INR" }),
    currentTotalTax: raw.currentTotalTax ? money(raw.currentTotalTax) : undefined,
    currentTotalPrice: money({ amount: grandTotal, currencyCode: totalCurrency }),
    totalPrice: money({ amount: grandTotal, currencyCode: totalCurrency }),
  };
}
export async function fetchOrderByEmailAndNumber(email: string, orderNumber: string) { const snapshot = await getFirebaseDb().collection("orders").where("emailLower", "==", email.toLowerCase()).where("orderNumber", "==", Number(orderNumber.replace(/^#/, ""))).limit(1).get(); return snapshot.empty ? null : mapOrder(snapshot.docs[0]!.id, snapshot.docs[0]!.data()); }
export async function fetchCustomerOrdersByUid(uid: string, limitCount = 50) {
  // Capped: /account only renders 3 recent orders, /account/orders paginates
  // client-side. Unbounded .get() made repeat buyers fetch every order doc
  // (with full lineItems) on every account view. 50 covers ~all real users
  // while bounding read cost + TTFB. No orderBy here on purpose: where(userId)
  // + orderBy(processedAt) needs a composite index; we sort in memory instead.
  const snapshot = await getFirebaseDb().collection("orders").where("userId", "==", uid).limit(limitCount).get();
  return snapshot.docs
    .map((doc) => mapOrder(doc.id, doc.data()))
    .sort((a, b) => b.processedAt.localeCompare(a.processedAt));
}
export async function fetchCustomerByUid(uid: string, options?: { includeOrders?: boolean; orderLimit?: number; walletTransactionLimit?: number }): Promise<FirebaseAuthenticatedCustomer | null> {
  try {
    const db = getFirebaseDb();
    const userRef = db.collection("users").doc(uid);
    // Fire profile + addresses + wallet reads in parallel: previously these
    // were 3 serial round-trips (user -> addresses -> orders -> wallet),
    // each adding its full latency to /account TTFB.
    const [userDoc, addressesSnapshot] = await Promise.all([
      userRef.get(),
      userRef.collection("addresses").get(),
    ]);
    if (!userDoc.exists) return null;

    const data = userDoc.data() || {};
    const includeOrders = options?.includeOrders !== false;
    const [orders, wallet] = await Promise.all([
      includeOrders ? fetchCustomerOrdersByUid(uid, options?.orderLimit ?? 50) : Promise.resolve([]),
      getWalletSummary(uid, {
        transactionLimit: options?.walletTransactionLimit,
      }).catch((error) => {
        console.info(`[fetchCustomerByUid] Wallet lookup failed; continuing without wallet: ${String((error as Error)?.message || error)}`);
        return undefined;
      }),
    ]);

    return {
      id: uid,
      firstName: string(data.firstName),
      lastName: string(data.lastName),
      displayName: string(data.displayName),
      email: string(data.email),
      phone: data.phone ? string(data.phone) : null,
      defaultAddressId: data.defaultAddressId ? string(data.defaultAddressId) : null,
      addresses: addressesSnapshot.docs.map((doc) => ({
        id: doc.id,
        firstName: string(doc.get("firstName")),
        lastName: string(doc.get("lastName")),
        company: string(doc.get("company")),
        address1: string(doc.get("address1")),
        address2: string(doc.get("address2")),
        city: string(doc.get("city")),
        province: string(doc.get("province")),
        country: string(doc.get("country")),
        zip: string(doc.get("zip")),
        phone: string(doc.get("phone")),
      })),
      orders,
      wallet,
    };
  } catch (error) {
    // Firestore errors (quota, network, credential issues) may surface here.
    // Log a clear diagnostic message and return null so callers fall back to token claims.
    // This prevents 500 responses in the storefront when Firestore is temporarily unavailable.
    // eslint-disable-next-line no-console
    console.info(`[fetchCustomerByUid] Firestore lookup failed; returning null: ${String((error as Error)?.message || error)}`);
    return null;
  }
}
export async function updateUserProfile(uid: string, input: { firstName: string; lastName: string; phone?: string }) { await getFirebaseDb().collection("users").doc(uid).set({ ...input, displayName: `${input.firstName} ${input.lastName}`.trim(), updatedAt: new Date().toISOString() }, { merge: true }); }
export async function createAddress(uid: string, address: Omit<FirebaseCustomerAddress, "id">) { const ref = await getFirebaseDb().collection("users").doc(uid).collection("addresses").add({ ...address, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }); const userRef = getFirebaseDb().collection("users").doc(uid); const user = await userRef.get(); if (!user.get("defaultAddressId")) await userRef.set({ defaultAddressId: ref.id }, { merge: true }); return ref.id; }
export async function updateAddress(uid: string, addressId: string, address: Partial<Omit<FirebaseCustomerAddress, "id">>) { await getFirebaseDb().collection("users").doc(uid).collection("addresses").doc(addressId).set({ ...address, updatedAt: new Date().toISOString() }, { merge: true }); }
export async function deleteAddress(uid: string, addressId: string) { const db = getFirebaseDb(); await db.collection("users").doc(uid).collection("addresses").doc(addressId).delete(); const userRef = db.collection("users").doc(uid); const user = await userRef.get(); if (user.get("defaultAddressId") === addressId) { const first = await userRef.collection("addresses").limit(1).get(); await userRef.set({ defaultAddressId: first.docs[0]?.id || null }, { merge: true }); } }
export async function setDefaultAddress(uid: string, addressId: string) { const ref = getFirebaseDb().collection("users").doc(uid).collection("addresses").doc(addressId); if (!(await ref.get()).exists) throw new Error("Address not found."); await ref.parent.parent!.set({ defaultAddressId: addressId }, { merge: true }); }
