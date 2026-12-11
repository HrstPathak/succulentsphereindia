/**
 * Applies every product update in prepared-product-image-updates.json in one
 * Firestore batch. Run with: node --env-file=.env.local scripts/execute-prepared-product-image-updates.cjs
 */
const fs = require("node:fs");
const path = require("node:path");
const { cert, getApps, initializeApp } = require("firebase-admin/app");
const { getFirestore } = require("firebase-admin/firestore");
const { Redis } = require("@upstash/redis");

const manifestPath = path.join(__dirname, "prepared-product-image-updates.json");

function getApp() {
  if (getApps().length) return getApps()[0];
  return initializeApp({
    credential: cert({
      projectId: process.env.FIREBASE_PROJECT_ID,
      clientEmail: process.env.FIREBASE_CLIENT_EMAIL,
      privateKey: String(process.env.FIREBASE_PRIVATE_KEY || "").replace(/\\n/g, "\n"),
    }),
  });
}

async function main() {
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  if (!Array.isArray(manifest.products) || manifest.products.length === 0) {
    throw new Error("The prepared image update list is empty.");
  }

  const app = getApp();
  const db = getFirestore(app);
  const records = await Promise.all(manifest.products.map(async (product) => {
    if (!product.handle || !product.documentId || !Array.isArray(product.images) || !product.images.length) {
      throw new Error(`Invalid prepared update for ${product.handle || "unknown product"}.`);
    }
    const ref = db.collection("products").doc(product.documentId);
    const snapshot = await ref.get();
    if (!snapshot.exists || snapshot.get("handle") !== product.handle) {
      throw new Error(`Product record ${product.documentId} does not match handle ${product.handle}.`);
    }
    if (product.cover !== product.images[0].url) {
      throw new Error(`Cover URL must be the first gallery image for ${product.handle}.`);
    }
    return { ref, product };
  }));

  const batch = db.batch();
  const updatedAt = new Date().toISOString();
  for (const { ref, product } of records) {
    const images = product.images.map(({ url, altText }) => ({ url, altText }));
    batch.update(ref, {
      image: product.cover,
      imageAlt: images[0].altText,
      images,
      imageAlts: images.map(({ altText }) => altText),
      updatedAt,
    });
  }
  await batch.commit();

  const verified = await Promise.all(records.map(async ({ ref, product }) => {
    const saved = await ref.get();
    const images = saved.get("images") || [];
    if (saved.get("image") !== product.cover || images.length !== product.images.length) {
      throw new Error(`Post-write verification failed for ${product.handle}.`);
    }
    return { handle: product.handle, cover: saved.get("image"), imageCount: images.length };
  }));

  if (process.env.KV_REST_API_URL && process.env.KV_REST_API_TOKEN) {
    const redis = new Redis({ url: process.env.KV_REST_API_URL, token: process.env.KV_REST_API_TOKEN });
    await redis.del("catalog:products:v8");
  }

  manifest.status = "executed";
  manifest.executedAt = updatedAt;
  fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  console.log(JSON.stringify({ updated: verified }, null, 2));
  await app.delete();
}

main().catch((error) => {
  console.error(error.code ? `${error.code}: ${error.message}` : error.message || error);
  process.exitCode = 1;
});
