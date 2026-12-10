/** Sends the real checkout reminder template to a live inbox without reading or writing Firestore. */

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

const to = process.argv.find((arg) => arg.startsWith("--to="))?.slice(5)?.trim();
if (!to || !/^\S+@\S+\.\S+$/.test(to)) {
  console.error("Pass a valid recipient with --to=you@example.com");
  process.exit(2);
}

const emailSender = loadTypeScriptWithMocks(
  path.join(process.cwd(), "src", "lib", "email-sender.ts"),
  { "server-only": {} },
);
if (!emailSender.configuredEmailProvider()) {
  console.error("No email provider is configured in .env.local.");
  process.exit(2);
}

const emailChrome = loadTypeScript(
  path.join(process.cwd(), "src", "lib", "email-templates", "emailChrome.ts"),
);
const siteOrigin = loadTypeScript(
  path.join(process.cwd(), "src", "lib", "site-origin.ts"),
);
const template = loadTypeScriptWithMocks(
  path.join(process.cwd(), "src", "lib", "email-templates", "checkoutReminder.ts"),
  { "./emailChrome": emailChrome, "../site-origin": siteOrigin },
);
const thumbnails = loadTypeScriptWithMocks(
  path.join(process.cwd(), "src", "lib", "email-thumbnail.ts"),
  { "server-only": {} },
);

(async () => {
  const sourceItems = [{
    title: "Pink Moonstone Succulent",
    quantity: 1,
    price: 199,
    image: "https://real-darkseagreen-squirrel-92.hostingersite.com/products/pink-moonstone-pachyphytum-oviferum-pearl-pink-egg-leaf-succulent/1-Gemini_Generated_Image_5act835act835act.png",
  }];
  const prepared = await thumbnails.buildProductThumbnails(sourceItems);
  const email = template.buildCheckoutReminderEmail({
    firstName: "Harshit",
    siteOrigin: "https://succulentsphere.vercel.app",
    items: prepared.items,
  });
  const delivery = await emailSender.sendEmail({
    to,
    subject: email.subject,
    html: email.html,
    text: email.text,
    ...(prepared.attachments.length ? { inlineImages: prepared.attachments } : {}),
  });
  console.log(`Checkout reminder sent to ${to} via ${delivery.provider}.`);
  console.log(`Embedded product images: ${prepared.attachments.length}; shop link: ${email.shopUrl}`);
})().catch((error) => {
  console.error(`Checkout reminder send failed: ${String(error?.message || error)}`);
  process.exitCode = 1;
});
