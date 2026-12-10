/**
 * Restores the four Hostinger gallery images for Sempervivum arachnoideum.
 *
 * Run with: node --env-file=.env.local scripts/update-sempervivum-arachnoideum-images.cjs
 */
const { cert, getApps, initializeApp } = require("firebase-admin/app");
const { getFirestore } = require("firebase-admin/firestore");
const { Redis } = require("@upstash/redis");

const productId = "sempervivum-arachnoideum-cobweb";
const productHandle = productId;
const mediaBase = `https://real-darkseagreen-squirrel-92.hostingersite.com/products/${productHandle}/`;
const imageDetails = [
  ["1-cobweb.png", "Cobweb Houseleek succulent"],
  ["1-Sempervivum_arachnoideum.png", "Sempervivum arachnoideum plant"],
  ["2-Sempervivum_arachnoideum.jpg", "Sempervivum arachnoideum close-up"],
  ["3-Sempervivum_arachnoideum.jpg", "Sempervivum arachnoideum detail view"],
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
    await redis.del("catalog:products:v1");
  }

  const updated = await ref.get();
  console.log(JSON.stringify({
    id: updated.id,
    handle: updated.get("handle"),
    image: updated.get("image"),
    images: updated.get("images"),
  }, null, 2));
  await app.delete();
}

main().catch((error) => {
  console.error(error.message || error);
  process.exitCode = 1;
});
