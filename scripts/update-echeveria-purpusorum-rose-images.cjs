/**
 * Restores the Hostinger image gallery for Echeveria Purpusorum Rose.
 *
 * Run with: node --env-file=.env.local scripts/update-echeveria-purpusorum-rose-images.cjs
 */
const { cert, getApps, initializeApp } = require("firebase-admin/app");
const { getFirestore } = require("firebase-admin/firestore");
const { Redis } = require("@upstash/redis");

const productHandle = "echeveria-purpusorum-rose";
const mediaBase = `https://real-darkseagreen-squirrel-92.hostingersite.com/products/${productHandle}/`;
const imageDetails = [
  ["1-Echeveria_Purpusorum_Succulent.jpg", "Echeveria Purpusorum Rose succulent"],
  ["2-Echeveria_Purpusorum_close_up.jpg", "Close-up of Echeveria Purpusorum Rose"],
  ["1-69f57e84-560b-47c9-a3d6-3dc0d58b6fa2.jpg", "Echeveria Purpusorum Rose in a pot"],
  ["2-IMG_3958.png", "Echeveria Purpusorum Rose, top view"],
  ["3-111.jpg", "Echeveria Purpusorum Rose in a small pot"],
  ["3-IMG_3881.png", "Echeveria Purpusorum Rose, close detail"],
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
  const matches = await db.collection("products").where("handle", "==", productHandle).limit(2).get();
  if (matches.size !== 1) throw new Error(`Expected one product with handle ${productHandle}; found ${matches.size}.`);

  const product = matches.docs[0];
  const images = imageDetails.map(([filename, altText]) => ({
    url: `${mediaBase}${encodeURIComponent(filename)}`,
    altText,
  }));
  await product.ref.update({
    image: images[0].url,
    imageAlt: images[0].altText,
    images,
    imageAlts: images.map(({ altText }) => altText),
    updatedAt: new Date().toISOString(),
  });

  const saved = await product.ref.get();
  console.log(JSON.stringify({
    id: saved.id,
    handle: saved.get("handle"),
    image: saved.get("image"),
    imageCount: (saved.get("images") || []).length,
  }, null, 2));

  if (process.env.KV_REST_API_URL && process.env.KV_REST_API_TOKEN) {
    const redis = new Redis({ url: process.env.KV_REST_API_URL, token: process.env.KV_REST_API_TOKEN });
    await redis.del("catalog:products:v5");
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

  await app.delete();
}

main().catch((error) => {
  console.error(error.code ? `${error.code}: ${error.message}` : error.message || error);
  process.exitCode = 1;
});

