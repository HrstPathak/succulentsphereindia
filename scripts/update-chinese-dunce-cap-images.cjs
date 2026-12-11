/**
 * Restores the three Hostinger images for Chinese Dunce Cap.
 *
 * Run with: node --env-file=.env.local scripts/update-chinese-dunce-cap-images.cjs
 */
const { cert, getApps, initializeApp } = require("firebase-admin/app");
const { getFirestore } = require("firebase-admin/firestore");
const { Redis } = require("@upstash/redis");

const productHandle = "chinese-dunce-cap-orostachys-iwarenge";
const mediaBase = `https://real-darkseagreen-squirrel-92.hostingersite.com/products/${productHandle}/`;
const imageDetails = [
  ["1-Chinese_Dunce_cap_Succulent.jpg", "Chinese Dunce Cap succulent"],
  ["1-Chinese_Dunce_Cap.png", "Chinese Dunce Cap succulent, alternate view"],
  ["2-Chinese_Dunce_Cap_top_view.png", "Top view of Chinese Dunce Cap"],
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
    await redis.del("catalog:products:v4");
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

