/**
 * Restores the two Hostinger gallery images for Donkey Tail.
 *
 * Run with: node --env-file=.env.local scripts/update-donkey-tail-images.cjs
 */
const { cert, getApps, initializeApp } = require("firebase-admin/app");
const { getFirestore } = require("firebase-admin/firestore");
const { Redis } = require("@upstash/redis");

const productId = "donkey-tail";
const productHandle = productId;
const mediaBase = `https://real-darkseagreen-squirrel-92.hostingersite.com/products/${productHandle}/`;
const imageDetails = [
  ["1-Donkey_Tail.png", "Donkey Tail succulent plant"],
  ["Donkey_Tail_2.avif", "Donkey Tail succulent plant, alternate view"],
];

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
  const app = getApp();
  const db = getFirestore(app);
  const ref = db.collection("products").doc(productId);
  const snapshot = await ref.get();
  if (!snapshot.exists || snapshot.get("handle") !== productHandle) {
    throw new Error(`Product ${productId} was not found with handle ${productHandle}.`);
  }

  const images = imageDetails.map(([filename, altText]) => ({
    url: `${mediaBase}${encodeURIComponent(filename)}`,
    altText,
  }));
  await ref.update({
    image: images[0].url,
    images,
    imageAlt: images[0].altText,
    updatedAt: new Date().toISOString(),
  });

  if (process.env.KV_REST_API_URL && process.env.KV_REST_API_TOKEN) {
    const redis = new Redis({ url: process.env.KV_REST_API_URL, token: process.env.KV_REST_API_TOKEN });
    await redis.del("catalog:products:v2");
  }

  const cronSecret = String(process.env.CRON_SECRET || "").trim();
  if (cronSecret) {
    try {
      const response = await fetch("https://succulentsphere.vercel.app/api/admin/revalidate-products", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${cronSecret}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ handles: [productHandle] }),
        signal: AbortSignal.timeout(15000),
      });
      if (!response.ok) console.warn(`Catalog revalidation returned HTTP ${response.status}.`);
    } catch (error) {
      console.warn(`Catalog revalidation could not run: ${error.message || error}`);
    }
  }

  console.log(`Updated ${productHandle}: ${images.map(({ url }) => url).join(", ")}`);
  await app.delete();
}

main().catch((error) => {
  console.error(error.code ? `${error.code}: ${error.message}` : error.message || error);
  process.exitCode = 1;
});
