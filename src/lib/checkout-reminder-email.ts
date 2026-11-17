import "server-only";

import { buildProductThumbnails } from "@/lib/email-thumbnail";
import { sendEmail } from "@/lib/email-sender";
import {
  buildCheckoutReminderEmail,
  type CheckoutReminderItem,
} from "@/lib/email-templates/checkoutReminder";

type CheckoutReminderInput = {
  to: string;
  firstName?: string | null;
  siteOrigin?: string | null;
  items?: Array<CheckoutReminderItem & { imageUrl?: string; image_url?: string }>;
};

export async function sendCheckoutReminderEmail(input: CheckoutReminderInput) {
  const to = String(input.to || "").trim().toLowerCase();
  if (!/^\S+@\S+\.\S+$/.test(to)) throw new Error("A valid customer email address is required.");

  const sourceItems = (Array.isArray(input.items) ? input.items : []).slice(0, 4).map((item) => ({
    ...item,
    image: String(item.image || item.imageUrl || item.image_url || "").trim(),
  }));
  const thumbnails = await buildProductThumbnails(sourceItems);
  const email = buildCheckoutReminderEmail({
    firstName: input.firstName,
    siteOrigin: input.siteOrigin,
    items: thumbnails.items,
  });

  const delivery = await sendEmail({
    to,
    subject: email.subject,
    html: email.html,
    text: email.text,
    ...(thumbnails.attachments.length ? { inlineImages: thumbnails.attachments } : {}),
  });

  return {
    sent: true as const,
    provider: delivery.provider,
    id: delivery.id,
    embeddedImages: thumbnails.attachments.length,
    skippedImages: thumbnails.skipped,
    shopUrl: email.shopUrl,
  };
}
