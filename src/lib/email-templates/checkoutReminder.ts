import {
  BRAND,
  DEFAULT_SUPPORT_PHONE,
  FONT_SANS,
  FONT_SERIF,
  PANEL_WIDTH,
  PREHEADER_PAD,
  assetBaseUrl,
  assetUrl,
  cta,
  documentShell,
  escapeHtml,
  footer,
  masthead,
} from "./emailChrome";
import { DEFAULT_PUBLIC_SITE_ORIGIN, resolvePublicSiteOrigin } from "../site-origin";

export type CheckoutReminderItem = {
  title: string;
  quantity?: number;
  price?: number;
  image?: string;
  imageAlt?: string;
};

export type CheckoutReminderInput = {
  firstName?: string | null;
  items?: CheckoutReminderItem[];
  siteOrigin?: string | null;
  siteUrl?: string | null;
  assetBaseUrl?: string | null;
  supportPhone?: string | null;
};

const MEDIA_CSS = [
  "        .ss-pad { padding-left:22px !important;padding-right:22px !important; }",
  "        .ss-title { font-size:30px !important;line-height:1.16 !important; }",
  "        .ss-item-title { font-size:12px !important; }",
].join("\n");

function productRows(items: CheckoutReminderItem[]) {
  return items
    .slice(0, 4)
    .map((item) => {
      const quantity = Math.max(1, Math.floor(Number(item.quantity) || 1));
      const price = Number(item.price);
      const image = String(item.image || "").trim();
      const safeImage = image.startsWith("cid:") || /^https:\/\//i.test(image);
      const imageCell = safeImage
        ? `<img src="${escapeHtml(image)}" width="68" height="68" alt="${escapeHtml(item.imageAlt || item.title)}" style="display:block;width:68px;height:68px;border:0;border-radius:12px;object-fit:cover;background:${BRAND.disc}" />`
        : `<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td width="68" height="68" align="center" valign="middle" bgcolor="${BRAND.disc}" style="width:68px;height:68px;border-radius:12px;font-size:27px">&#127797;</td></tr></table>`;
      return `<tr>
        <td valign="middle" width="82" style="width:82px;padding:12px 0;border-bottom:1px solid ${BRAND.hairline}">${imageCell}</td>
        <td valign="middle" style="padding:12px 8px 12px 4px;border-bottom:1px solid ${BRAND.hairline}">
          <div class="ss-item-title" style="font-family:${FONT_SANS};font-size:13px;line-height:1.45;font-weight:bold;color:${BRAND.ink}">${escapeHtml(item.title || "Succulent")}</div>
          <div style="padding-top:4px;font-family:${FONT_SANS};font-size:11px;line-height:1.4;color:${BRAND.muted}">Quantity ${quantity}</div>
        </td>
        <td align="right" valign="middle" style="padding:12px 0;border-bottom:1px solid ${BRAND.hairline};font-family:${FONT_SANS};font-size:12px;font-weight:bold;color:${BRAND.panel}">${Number.isFinite(price) && price > 0 ? `&#8377;${escapeHtml(price.toFixed(2))}` : ""}</td>
      </tr>`;
    })
    .join("\n");
}

function buildText(args: {
  name: string;
  cartUrl: string;
  shopUrl: string;
  items: CheckoutReminderItem[];
  siteHost: string;
  phone: string;
}) {
  const lines = args.items.slice(0, 4).map((item) => {
    const quantity = Math.max(1, Math.floor(Number(item.quantity) || 1));
    return `  ${item.title || "Succulent"} — Qty ${quantity}`;
  });
  return `Hi ${args.name},

Your plants are waiting for you.

It looks like your checkout did not finish. The succulents you picked are ready when you are—come back and find the perfect green addition to your home.
${lines.length ? `\nYOUR PLANT PICKS\n${lines.join("\n")}\n` : ""}
Return to your cart: ${args.cartUrl}
Keep browsing the shop: ${args.shopUrl}

If you need a hand, reply to this email or call us at ${args.phone}.

Succulent Sphere
${args.siteHost}

You are receiving this because a checkout was started at Succulent Sphere.`;
}

export function buildCheckoutReminderEmail(input: CheckoutReminderInput) {
  const configuredSiteUrl = input.siteOrigin || input.siteUrl || DEFAULT_PUBLIC_SITE_ORIGIN;
  const siteUrl = resolvePublicSiteOrigin(input.siteOrigin || configuredSiteUrl).replace(/\/+$/, "");
  const siteHost = siteUrl.replace(/^https?:\/\//, "");
  const base = assetBaseUrl(input.assetBaseUrl);
  const phone = String(input.supportPhone || DEFAULT_SUPPORT_PHONE).trim();
  const name = String(input.firstName || "").trim().split(/\s+/)[0] || "there";
  const items = Array.isArray(input.items) ? input.items.slice(0, 4) : [];
  const shopUrl = `${siteUrl}/shop?sort=low-to-high`;
  const cartUrl = `${siteUrl}/cart`;
  const subject = "Your plants are waiting for you 🌿";
  const preheader = "Your handpicked plants are still waiting. Find your next favourite in our shop.";
  const rows = productRows(items);
  const itemSection = rows
    ? `<tr><td class="ss-pad" style="padding:24px 34px 0">
          <div style="font-family:${FONT_SANS};font-size:10px;font-weight:bold;letter-spacing:1.8px;color:${BRAND.muted}">YOUR PLANT PICKS</div>
          <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="margin-top:8px">${rows}</table>
        </td></tr>`
    : "";

  const html = documentShell({
    title: subject,
    mediaCss: MEDIA_CSS,
    preheaderHtml: `${escapeHtml(preheader)} ${PREHEADER_PAD}`,
    bodyHtml: `      <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="max-width:${PANEL_WIDTH}px;margin:0 auto;background:${BRAND.card};border-radius:16px">
        ${masthead()}
        <tr><td style="padding:0;background:${BRAND.cream};font-size:0;line-height:0">
          <img src="${escapeHtml(assetUrl(base, "hero-email.jpg"))}" width="${PANEL_WIDTH}" alt="A carefully packed selection of healthy succulents from Succulent Sphere" style="display:block;width:100%;max-width:${PANEL_WIDTH}px;height:auto;border:0;outline:none;text-decoration:none" />
        </td></tr>
        <tr><td class="ss-pad" bgcolor="${BRAND.panelDeep}" style="padding:28px 38px 30px;background:${BRAND.panelDeep}">
          <div style="font-family:${FONT_SANS};font-size:10px;font-weight:bold;letter-spacing:2px;color:${BRAND.panelEyebrow}">A LITTLE GREEN IS WAITING</div>
          <div class="ss-title" style="padding-top:10px;font-family:${FONT_SERIF};font-size:34px;line-height:1.12;color:#FFFFFF">Your plants are waiting, ${escapeHtml(name)}.</div>
          <div style="padding-top:12px;font-family:${FONT_SANS};font-size:14px;line-height:1.7;color:${BRAND.panelText}">It looks like your checkout didn’t finish. The succulents you picked are still ready to bring a little more life to your home.</div>
        </td></tr>
        ${itemSection}
        <tr><td class="ss-pad" align="center" style="padding:26px 34px 30px">
          <div style="font-family:${FONT_SERIF};font-size:19px;line-height:1.4;color:${BRAND.ink}">Find a plant that feels like yours.</div>
          ${cta({ label: "Return to your cart", url: cartUrl, iconUrl: assetUrl(base, "icon-leaf-white.png"), iconWidth: 17, iconHeight: 17 })}
          <div style="padding-top:14px;font-family:${FONT_SANS};font-size:11px;line-height:1.6;color:${BRAND.muted}">Still browsing? <a href="${escapeHtml(shopUrl)}" style="color:${BRAND.panel};font-weight:bold">Explore the shop from lowest price</a>.</div>
        </td></tr>
        ${footer({ orderNumber: "", phone, siteHost, reason: "You are receiving this because a checkout was started at Succulent Sphere." })}
      </table>`,
  });

  return {
    subject,
    preheader,
    html,
    text: buildText({ name, cartUrl, shopUrl, items, siteHost, phone }),
    cartUrl,
    shopUrl,
  };
}

export default buildCheckoutReminderEmail;
