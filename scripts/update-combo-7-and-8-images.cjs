/**
 * Repairs the cover and gallery images for Combo 7 and Combo 8.
 *
 * Run with: node --env-file=.env.local scripts/update-combo-7-and-8-images.cjs
 */
const { cert, getApps, initializeApp } = require("firebase-admin/app");
const { getFirestore } = require("firebase-admin/firestore");
const { Redis } = require("@upstash/redis");

const mediaHost = "https://real-darkseagreen-squirrel-92.hostingersite.com/products";
const products = [
  {
    id: "2O0UBlg9K9YutySfPicD",
    handle: "combo-7-the-pastel-flame-bundle",
    title: "Combo 7 - The Pastel & Flame Bundle",
    files: [
      ["1-Combo-7-main-image.png", "Combo 7 Pastel and Flame succulent bundle"],
      ["1-Campfire_plant.avif", "Campfire succulent in the Combo 7 bundle"],
      ["1-Echeveria_Chocolate_Succulent.avif", "Chocolate Echeveria in the Combo 7 bundle"],
      ["1-Echeveria_Elegans_in_white_polt.avif", "Echeveria Elegans in the Combo 7 bundle"],
      ["1-moonsone_succulent.avif", "Moonstone succulent in the Combo 7 bundle"],
    ],
  },
  {
    id: "n4Z0fnGbnqBa1ydDAefr",
    handle: "combo-8-the-rose-scarlet",
    title: "Combo 8 - The Rose & Scarlet",
    files: [
      ["Pastel Succulent Quartet.webp", "Pastel succulent quartet for Combo 8"],
      ["1-Echeveria_Frill_Curls.avif", "Frill Curls Echeveria in the Combo 8 bundle"],
      ["1-Echeveria_Perle.avif", "Echeveria Perle in the Combo 8 bundle"],
      ["1-Red_Pagoda.avif", "Red Pagoda succulent in the Combo 8 bundle"],
      ["1-Tang_Rose.avif", "Tang Rose succulent in the Combo 8 bundle"],
    ],
  },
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
  const batch = db.batch();
  const updates = products.map((product) => {
    const images = product.files.map(([filename, altText]) => ({
      url: `${mediaHost}/${product.handle}/${encodeURIComponent(filename)}`,
      altText,
    }));
    batch.update(db.collection("products").doc(product.id), {
      image: images[0].url,
      imageAlt: images[0].altText,
      images,
      imageAlts: images.map(({ altText }) => altText),
      updatedAt: new Date().toISOString(),
    });
    return { handle: product.handle, image: images[0].url, imageCount: images.length };
  });

  await batch.commit();
  console.log(JSON.stringify({ updated: updates }, null, 2));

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
        body: JSON.stringify({ handles: products.map(({ handle }) => handle) }),
        signal: AbortSignal.timeout(15000),
      });
      if (!response.ok) console.warn(`Catalog revalidation returned HTTP ${response.status}.`);
    } catch (error) {
      console.warn(`Catalog revalidation could not run: ${error.message || error}`);
    }
  }

  await app.delete();
}

main().catch((error) => {
  console.error(error.code ? `${error.code}: ${error.message}` : error.message || error);
  process.exitCode = 1;
});
