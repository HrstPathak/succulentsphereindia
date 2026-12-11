/**
 * Restores the five Hostinger gallery images for Aeonium Arboreum in Firestore.
 *
 * Run with: node --env-file=.env.local scripts/update-aeonium-arboreum-images.cjs
 */
const { cert, getApps, initializeApp } = require("firebase-admin/app");
const { getFirestore } = require("firebase-admin/firestore");
const { Redis } = require("@upstash/redis");

const productId = "aeonium-arboreum";
const productHandle = "aeonium-arboreum";
const mediaBase = "https://real-darkseagreen-squirrel-92.hostingersite.com/products/aeonium-arboreum/";
const filenames = [
  "1-Aeonium_Arboreum_succulent.jpg",
  "1-Aeonium_Arboreum.png",
  "2-Aeonium_Arboreum_close_up.jpg",
  "2-Aeonium_Arboreum.jpg",
  "3-Aeonium_Arboreum_Side_look.png",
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
  const db = getFirestore(getApp());
  const ref = db.collection("products").doc(productId);
  const snapshot = await ref.get();
  if (!snapshot.exists || snapshot.get("handle") !== productHandle) {
    throw new Error(`Product ${productId} was not found with handle ${productHandle}.`);
  }

  const images = filenames.map((filename) => `${mediaBase}${encodeURIComponent(filename)}`);
  await ref.update({
    image: images[0],
    images,
    updatedAt: new Date().toISOString(),
  });

  if (process.env.KV_REST_API_URL && process.env.KV_REST_API_TOKEN) {
    const redis = new Redis({ url: process.env.KV_REST_API_URL, token: process.env.KV_REST_API_TOKEN });
    await redis.del("catalog:products:v7");
  }

  const updated = await ref.get();
  console.log(JSON.stringify({
    id: updated.id,
    handle: updated.get("handle"),
    image: updated.get("image"),
    images: updated.get("images"),
  }, null, 2));
  await getApp().delete();
}

main().catch((error) => {
  console.error(error.message || error);
  process.exitCode = 1;
});
