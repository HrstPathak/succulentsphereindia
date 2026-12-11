/**
 * Sets the four Haworthia attenuata Hostinger images on the Zebra Haworthia product.
 *
 * Run with: node --env-file=.env.local scripts/update-zebra-haworthia-images.cjs
 */
const { cert, getApps, initializeApp } = require("firebase-admin/app");
const { getFirestore } = require("firebase-admin/firestore");
const { Redis } = require("@upstash/redis");

const productId = "zebra-haworthia";
const productHandle = "zebra-haworthia";
const mediaBase = "https://real-darkseagreen-squirrel-92.hostingersite.com/products/haworthia-attenuata/";
const imageDetails = [
  ["1-Haworthia_attenuata.png", "Zebra Haworthia in a white pot"],
  ["2-Haworthia_attenuata_Close_up.png", "Close-up of Zebra Haworthia leaves"],
  ["3-Haworthia_attenuata_Bulk_pintrest.jpg", "Zebra Haworthia plants in a nursery"],
  ["4-Haworthia_attenuata_in_nursery.jpg", "Zebra Haworthia plant in a nursery"],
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
    await redis.del("catalog:products:v3");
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
