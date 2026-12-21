/**
 * Sends the real order confirmation email to a live inbox.
 *
 * The counterpart to order-email-send-test.cjs, which only covers the four
 * lifecycle emails. Same rule: the transport is NOT mocked, so the real
 * template, the real sendOrderConfirmationEmail and the real Resend/Gmail
 * provider all run. Only Firestore is stubbed, and the stub's set() is a no-op,
 * so a test run cannot write to the orders collection.
 *
 * The admin "new order" alert is suppressed unless --admin is passed, because
 * ADMIN_EMAILS points at the real inbox and a test run should not page it.
 *
 * Usage:
 *   npm run order:confirmation:send-test -- --to=you@example.com
 *   npm run order:confirmation:send-test -- --to=you@example.com --fixture=prepaid
 *   npm run order:confirmation:send-test -- --to=you@example.com --fixture=all_products
 *   npm run order:confirmation:send-test -- --to=you@example.com --admin
 *   npm run order:confirmation:send-test -- --to=you@example.com --dry-run
 *
 * Honours TEST_EMAIL_TO as the default recipient, falling back to GMAIL_USER.
 */

const fs = require("node:fs");
const Module = require("node:module");
const path = require("node:path");
const ts = require("typescript");

function loadTypeScript(file) {
  const source = fs.readFileSync(file, "utf8");
  const output = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
    },
    fileName: file,
  }).outputText;
  const loaded = new Module(file, module);
  loaded.filename = file;
  loaded.paths = Module._nodeModulePaths(path.dirname(file));
  loaded._compile(output, file);
  return loaded.exports;
}

function loadTypeScriptWithMocks(file, mocks) {
  const originalLoad = Module._load;
  Module._load = function mockedLoad(request, parent, isMain) {
    if (Object.prototype.hasOwnProperty.call(mocks, request)) return mocks[request];
    return originalLoad.call(this, request, parent, isMain);
  };
  try {
    return loadTypeScript(file);
  } finally {
    Module._load = originalLoad;
  }
}

const arg = (name, fallback) => {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : fallback;
};
const has = (name) => process.argv.includes(`--${name}`);

const to = arg("to", process.env.TEST_EMAIL_TO || process.env.GMAIL_USER || "").trim();
const dryRun = has("dry-run");
const sendAdmin = has("admin");
const fixtureName = arg("fixture", "cod_deposit").trim();

/**
 * Real catalogue image URLs, so the send-test exercises the thumbnail pipeline
 * against the same ~800 KB PNGs production hits rather than a stub. Two rows
 * deliberately share nothing, and the prepaid fixture reuses pinkMoonstone, so
 * the dedupe-by-URL path gets a live run too.
 */
const IMG = {
  echeveriaElegans:
    "https://real-darkseagreen-squirrel-92.hostingersite.com/products/echeveria-elegans/1-Echeveria_Elegans_in_white_polt.jpg",
  haworthia:
    "https://real-darkseagreen-squirrel-92.hostingersite.com/products/haworthia-attenuata/2-Haworthia_attenuata_Close_up.png",
  zebraHaworthia:
    "https://real-darkseagreen-squirrel-92.hostingersite.com/products/haworthia-attenuata/1-Haworthia_attenuata.png",
  vishnuKamal:
    "https://real-darkseagreen-squirrel-92.hostingersite.com/products/vishnu-kamal/1-Vishnu_kamal.jpg",
  pearls:
    "https://real-darkseagreen-squirrel-92.hostingersite.com/products/string-of-pearls/1-String_of_Pearls.jpg",
  burrosTail:
    "https://real-darkseagreen-squirrel-92.hostingersite.com/products/burros-tail/1-Burro_s_Tail.png",
  hensAndChicks:
    "https://real-darkseagreen-squirrel-92.hostingersite.com/products/hens-and-chicks/1-hens_and_chicks_succulent.png",
  blueBird:
    "https://real-darkseagreen-squirrel-92.hostingersite.com/products/echeveria-blue-bird-plant/1-Echeveria_Blue_Bird_Plant_Angle_View.webp",
  lilacina:
    "https://real-darkseagreen-squirrel-92.hostingersite.com/products/echeveria-lilacina/1-61633645-3c62-4f54-9ab8-dc8b064d3097-ezremove.png",
  romeo:
    "https://real-darkseagreen-squirrel-92.hostingersite.com/products/echeveria-agavoides-romeo/1-Echeveria_Agavoides_Romeo_Succulent.png",
  aeonium:
    "https://real-darkseagreen-squirrel-92.hostingersite.com/products/aeonium-kiwi-tricolor-rosette-succulent/1-Aeonium_Kiwi_Tricolor_Rosette_Succulent.jpg",
  campfire:
    "https://real-darkseagreen-squirrel-92.hostingersite.com/products/crassula-campfire-succulent-plant-red-green-color-changing/1-Campfire_plant.jpg",
  bananas:
    "https://real-darkseagreen-squirrel-92.hostingersite.com/products/senecio-radicans-glauca/1-Senecio_Radicans_Glauca_Angle_view.png",
  sedum:
    "https://real-darkseagreen-squirrel-92.hostingersite.com/products/sedum-green-mini/1-Sedum_Green_Mini.png",
  mammillaria:
    "https://real-darkseagreen-squirrel-92.hostingersite.com/products/mammillaria-cactus/1-Haworthiopsis_attenuata.jpg",
  pinkMoonstone:
    "https://real-darkseagreen-squirrel-92.hostingersite.com/products/pink-moonstone-pachyphytum-oviferum-pearl-pink-egg-leaf-succulent/1-Gemini_Generated_Image_5act835act835act.png",
  whiteMoonstone:
    "https://real-darkseagreen-squirrel-92.hostingersite.com/products/moonstone-pachyphytum-oviferum-pearl-white-egg-leaf-succulent/1-moonsone_succulent.jpg",
  bunnyEar:
    "https://real-darkseagreen-squirrel-92.hostingersite.com/products/bunny-ear-yellow-cactus-opuntia-red-polka-dot-decorative-cactus/1-Yello_Bunny_Cactus_in_white_pot.png",
};

/**
 * Realistic fixtures, one per payment shape the template can render.
 *
 * The COD figures are the ones from the live order this was built against:
 * ₹724 total made up of ₹674 of plants plus a ₹50 COD fee, with the ₹100
 * advance already collected. Paid and due sum to 724, not 674, because the
 * deposit is taken against the order total including the fee — which is the
 * behaviour the real wallet flow depends on, so the fixture has to keep it.
 */
const FIXTURES = {
  cod_deposit: {
    label: "COD with ₹100 advance (the case this email exists for)",
    build: (recipient) => ({
      orderNumber: 1014,
      customerName: "Rose Maria",
      customerEmail: recipient,
      phone: "9778398376",
      address: "Vellookunnu house, thazepathinaramkandom",
      city: "Kerala",
      state: "Kerala",
      pincode: "685604",
      items: [
        { title: "Pink Moonstone (Pachyphytum oviferum) - Pearl Pink Egg Leaf", quantity: 3, price: 139, image: IMG.pinkMoonstone },
        { title: "Moonstone (Pachyphytum oviferum) - Pearl White Egg Leaf", quantity: 3, price: 79, image: IMG.whiteMoonstone },
      ],
      total: 724,
      paymentMode: "cod_deposit",
      codDepositAmount: 100,
      codBalance: 624,
      codFee: 50,
    }),
  },
  prepaid: {
    label: "Prepaid, paid in full",
    build: (recipient) => ({
      orderNumber: 1015,
      customerName: "Rose Maria",
      customerEmail: recipient,
      phone: "9778398376",
      address: "Vellookunnu house, thazepathinaramkandom",
      city: "Kerala",
      state: "Kerala",
      pincode: "685604",
      items: [
        { title: "Pink Moonstone (Pachyphytum oviferum) - Pearl Pink Egg Leaf", quantity: 3, price: 139, image: IMG.pinkMoonstone },
      ],
      total: 466,
      paymentMode: "prepaid",
      shipping: 49,
    }),
  },
  cod: {
    label: "COD, nothing paid up front — the whole amount is due",
    build: (recipient) => ({
      orderNumber: 1016,
      customerName: "Rose Maria",
      customerEmail: recipient,
      phone: "9778398376",
      address: "Vellookunnu house, thazepathinaramkandom",
      city: "Kerala",
      state: "Kerala",
      pincode: "685604",
      items: [
        { title: "Moonstone (Pachyphytum oviferum) - Pearl White Egg Leaf", quantity: 3, price: 79, image: IMG.whiteMoonstone },
      ],
      total: 287,
      paymentMode: "cod",
      codFee: 50,
    }),
  },
  cod_fully_covered: {
    label: "COD with the balance fully covered by wallet — must read as Prepaid",
    build: (recipient) => ({
      orderNumber: 1017,
      customerName: "Rose Maria",
      customerEmail: recipient,
      phone: "9778398376",
      address: "Vellookunnu house, thazepathinaramkandom",
      city: "Kerala",
      state: "Kerala",
      pincode: "685604",
      items: [
        { title: "Moonstone (Pachyphytum oviferum) - Pearl White Egg Leaf", quantity: 3, price: 79, image: IMG.whiteMoonstone },
      ],
      total: 287,
      paymentMode: "cod_deposit",
      codBalance: 0,
      walletAmountUsed: 237,
    }),
  },
  fifteen_products: {
    label: "15 distinct plants with 15 real catalogue photos",
    build: (recipient) => {
      const products = [
        ["Echeveria Elegans", IMG.echeveriaElegans, 249],
        ["Haworthia Attenuata", IMG.haworthia, 229],
        ["Zebra Haworthia", IMG.zebraHaworthia, 249],
        ["Vishnu Kamal", IMG.vishnuKamal, 299],
        ["String Of Pearls", IMG.pearls, 349],
        ["Burro's Tail", IMG.burrosTail, 329],
        ["Hens And Chicks", IMG.hensAndChicks, 199],
        ["Echeveria Blue Bird", IMG.blueBird, 329],
        ["Echeveria Lilacina", IMG.lilacina, 349],
        ["Echeveria Agavoides Romeo", IMG.romeo, 449],
        ["Aeonium Kiwi Tricolor", IMG.aeonium, 299],
        ["Crassula Campfire", IMG.campfire, 249],
        ["String Of Bananas", IMG.bananas, 329],
        ["Sedum Green Mini", IMG.sedum, 199],
        ["Mammillaria Pincushion Cactus", IMG.mammillaria, 249],
      ];
      return {
        orderNumber: 1018,
        customerName: "Succulent Sphere Email Image Test",
        customerEmail: recipient,
        phone: "9778398376",
        address: "Email delivery test; no shipment",
        city: "Bhimtal",
        state: "Uttarakhand",
        pincode: "263136",
        items: products.map(([title, image, price]) => ({ title, image, quantity: 1, price })),
        total: products.reduce((sum, [, , price]) => sum + price, 0),
        paymentMode: "prepaid",
      };
    },
  },
};

const fixture = fixtureName === "all_products"
  ? { label: "Every product currently in the live Firestore catalogue" }
  : FIXTURES[fixtureName];
if (!fixture) {
  console.error(`--fixture must be one of: ${Object.keys(FIXTURES).join(", ")}`);
  process.exit(2);
}

if (!to && !dryRun) {
  console.error("No recipient. Pass --to=you@example.com or set TEST_EMAIL_TO.");
  process.exit(2);
}

// The real transport. "server-only" throws outside a Next.js server runtime,
// so it is the one thing stubbed here.
const emailSender = loadTypeScriptWithMocks(
  path.join(process.cwd(), "src", "lib", "email-sender.ts"),
  { "server-only": {} },
);

if (!emailSender.configuredEmailProvider() && !dryRun) {
  console.error(
    "No email provider configured. Set RESEND_API_KEY + ORDER_EMAIL_FROM, or GMAIL_USER + GMAIL_APP_PASSWORD in .env.local.",
  );
  process.exit(2);
}

// Every Firestore write is a no-op. A test send must not create or mutate an
// order document, and a fresh orderId below means it would only ever write to
// its own throwaway doc anyway.
const firebaseAdmin = {
  getFirebaseDb: () => ({
    collection: () => ({
      doc: () => ({
        get: async () => ({ data: () => ({}) }),
        set: async () => {},
      }),
    }),
  }),
};

/**
 * The templates import the shared chrome with a relative "./emailChrome"
 * specifier (see the note in emailChrome.ts — a path alias would be emitted
 * verbatim by tsc and then fail to resolve on plain node). Node cannot require
 * a .ts file, so the chrome is transpiled once here and handed to the
 * templates through the same Module._load interception the aliases use.
 */
const emailChrome = loadTypeScript(
  path.join(process.cwd(), "src", "lib", "email-templates", "emailChrome.ts"),
);

function loadTemplate(file) {
  return loadTypeScriptWithMocks(
    path.join(process.cwd(), "src", "lib", "email-templates", file),
    { "./emailChrome": emailChrome },
  );
}

const orderEmail = loadTypeScriptWithMocks(
  path.join(process.cwd(), "src", "lib", "order-email.ts"),
  {
    "server-only": {},
    "@/lib/firebase-admin": firebaseAdmin,
    "@/lib/email-sender": emailSender,
    // The real thumbnail pipeline, not a stub: this script exists to exercise
    // the actual fetch, resize and cid-rewrite against live catalogue images.
    "@/lib/email-thumbnail": loadTypeScriptWithMocks(
      path.join(process.cwd(), "src", "lib", "email-thumbnail.ts"),
      {
        "server-only": {},
        "@/lib/imageUrl": { normalizeImageUrl: (value, fallback) => String(value || fallback || "") },
        "@/lib/media": { MEDIA_BASE_URL: "https://cdn.example.com" },
      },
    ),
    "@/lib/delhiveryTracking": {
      buildDelhiveryTrackingUrl: (n) => `https://www.delhivery.com/track/package/${n}`,
    },
    "@/lib/email-templates/orderStatus": loadTemplate("orderStatus.ts"),
    "@/lib/email-templates/orderConfirmation": loadTemplate("orderConfirmation.ts"),
  },
);

async function buildAllProductsOrder(recipient) {
  const { cert, getApps, initializeApp } = require("firebase-admin/app");
  const { getFirestore } = require("firebase-admin/firestore");
  const ownsApp = getApps().length === 0;
  const app = ownsApp
    ? initializeApp({
        credential: cert({
          projectId: process.env.FIREBASE_PROJECT_ID,
          clientEmail: process.env.FIREBASE_CLIENT_EMAIL,
          privateKey: String(process.env.FIREBASE_PRIVATE_KEY || "").replace(/\\n/g, "\n"),
        }),
      })
    : getApps()[0];
  try {
    const snapshot = await getFirestore(app).collection("products").get();
    const products = snapshot.docs.map((doc) => ({ id: doc.id, ...doc.data() }));
    if (!products.length) throw new Error("The live product catalogue is empty.");
    const items = products.map((product) => {
      const images = Array.isArray(product.images) ? product.images : [];
      const imageCandidates = images
        .map((image) => typeof image === "string" ? image : image?.url)
        .filter((url) => typeof url === "string" && url.trim());
      const primaryImage = typeof product.image === "string"
        ? product.image
        : product.image?.url || "";
      const priceValue = typeof product.price === "object"
        ? product.price?.amount
        : product.price;
      return {
        title: String(product.title || product.handle || product.id),
        quantity: 1,
        price: Number(priceValue) || 0,
        image: primaryImage,
        imageAlt: String(product.imageAlt || product.title || "Succulent product"),
        imageCandidates: [...new Set([primaryImage, ...imageCandidates].filter(Boolean))],
      };
    });
    console.log(`  loaded ${items.length} products from Firestore`);
    return {
      orderNumber: 1148,
      customerName: "Succulent Sphere Full Catalogue Email Test",
      customerEmail: recipient,
      phone: "",
      address: "Catalogue email test; no shipment",
      city: "Bhimtal",
      state: "Uttarakhand",
      pincode: "263136",
      items,
      total: items.reduce((sum, item) => sum + item.price, 0),
      paymentMode: "prepaid",
    };
  } finally {
    if (ownsApp) await app.delete();
  }
}

(async () => {
  const recipient = to || "dry-run@example.com";
  const order = fixtureName === "all_products"
    ? await buildAllProductsOrder(recipient)
    : fixture.build(recipient);
  // A unique order id per run keeps provider idempotency from suppressing a
  // repeat test. Firestore writes are stubbed, so no real order is changed.
  order.orderId = `confirmation-send-test-${Date.now()}`;
  console.log(
    `${dryRun ? "DRY RUN" : "sending"} fixture "${fixtureName}" via ${
      emailSender.configuredEmailProvider() || "none"
    } -> ${to || "(nobody)"}`,
  );
  console.log(`  ${fixture.label}`);

  if (dryRun) {
    const { buildOrderConfirmationEmail } = loadTemplate("orderConfirmation.ts");
    const { buildProductThumbnails } = loadTypeScriptWithMocks(
      path.join(process.cwd(), "src", "lib", "email-thumbnail.ts"),
      {
        "server-only": {},
        "@/lib/imageUrl": { normalizeImageUrl: (value, fallback) => String(value || fallback || "") },
        "@/lib/media": { MEDIA_BASE_URL: "https://cdn.example.com" },
      },
    );
    // Dry run still runs the real thumbnail pipeline, so it reports the true
    // payload size the send would produce rather than a guess.
    const t0 = Date.now();
    const thumbnailed = await buildProductThumbnails(order.items || []);
    const email = buildOrderConfirmationEmail({ ...order, items: thumbnailed.items });
    const bytes = thumbnailed.attachments.reduce((n, a) => n + a.content.length, 0);
    console.log(
      `  ${String(email.html.length / 1024).padStart(6)}KB html  ` +
        `${String(email.text.length)}B text  "${email.subject}"`,
    );
    console.log(`  preheader: ${email.preheader}`);
    const missing = thumbnailed.items.filter((item) => !item.image).map((item) => item.title);
    if (missing.length) console.log(`  missing thumbnails: ${missing.join("; ")}`);
    console.log(
      `  thumbnails: ${thumbnailed.attachments.length} embedded, ` +
        `${(bytes / 1024).toFixed(1)}KB total, ${thumbnailed.skipped} skipped, ` +
        `${Date.now() - t0}ms`,
    );
    return;
  }

  if (!sendAdmin) {
    process.env.ADMIN_EMAILS = "";
    console.log("  admin alert suppressed (pass --admin to include it)");
  }

  try {
    const result = await orderEmail.sendOrderConfirmationEmail(order);
    if (result.sent) console.log(`  sent  ${result.id || ""}`);
    else if (result.skipped) console.log(`  SKIPPED  ${result.reason || "(provider de-duplicated)"}`);
    else console.log("  FAILED  (reason recorded on the order doc)");
    process.exitCode = result.sent ? 0 : 1;
  } catch (error) {
    console.error(`  ERROR  ${error.message}`);
    process.exitCode = 1;
  }
})();
