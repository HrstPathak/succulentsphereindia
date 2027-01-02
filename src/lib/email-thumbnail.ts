import "server-only";
import { normalizeImageUrl } from "@/lib/imageUrl";
import { MEDIA_BASE_URL } from "@/lib/media";

/**
 * Small product thumbnails for checkout reminder emails.
 *
 * These few CID images stay visible when a recipient disables remote images.
 * Gmail may show CID image parts in the attachment tray, so order confirmations
 * use hosted image URLs instead.
 */

/** Displayed size of the thumbnail cell in the template. */
const THUMB_PX = 64;

/** 2x for retina screens. */
const SOURCE_PX = THUMB_PX * 2;

/** JPEG quality. Below ~70 a green plant starts to look bruised. */
const QUALITY = 72;

/** Give up on a slow catalogue host rather than delaying the whole send. */
const FETCH_TIMEOUT_MS = 6000;

/**
 * Refuse to pull anything enormous into memory. The largest catalogue shot seen
 * is well under this; anything bigger is a video frame that was saved by
 * accident.
 */
const MAX_SOURCE_BYTES = 8 * 1024 * 1024;

/**
 * Thumbnail attachments are used by order confirmations and checkout
 * reminders. Keep their payload bounded so larger orders do not create
 * oversized messages.
 */
const MAX_THUMBS = 16;

/** Keeps the reminder email's embedded thumbnails small. */
const MAX_TOTAL_BYTES = 900 * 1024;

export type InlineImage = {
  /** The `cid:` name referenced from the HTML, without the `cid:` prefix. */
  cid: string;
  content: Buffer;
  contentType: string;
  filename: string;
};

export type ThumbnailedItems<T extends { image?: string; imageCandidates?: string[] }> = {
  /** The same items, with `image` rewritten to a `cid:` reference. */
  items: T[];
  attachments: InlineImage[];
  /** How many images were dropped because they could not be prepared. */
  skipped: number;
};

export type ProductImageItems<T extends { image?: string; imageCandidates?: string[] }> = {
  /** Product items retaining public HTTPS image URLs for email HTML. */
  items: T[];
  /** Rows without a usable public image URL. */
  skipped: number;
};

function usableRemoteUrl(value: unknown): string {
  let url = normalizeImageUrl(value, "").trim();
  if (url.startsWith("/sites/images/")) {
    url = `${MEDIA_BASE_URL.replace(/\/+$/, "")}${url}`;
  }
  if (!/^https?:\/\//i.test(url)) return "";
  try {
    // A URL that parses is one worth fetching; this also rejects the malformed
    // strings that would otherwise surface as an unhelpful fetch error.
    new URL(url);
    return url;
  } catch {
    return "";
  }
}

/** Keeps product photos as public URLs instead of adding one MIME part per row. */
export function buildProductImageUrls<T extends { image?: string; imageCandidates?: string[] }>(
  items: T[],
): ProductImageItems<T> {
  let skipped = 0;
  const prepared = items.map((item) => {
    const image = [...new Set(
      [item.image, ...(Array.isArray(item.imageCandidates) ? item.imageCandidates : [])]
        .map(usableRemoteUrl)
        .filter(Boolean),
    )][0] || "";
    if (!image) skipped += 1;
    return { ...item, image };
  });
  return { items: prepared, skipped };
}


async function fetchSource(url: string): Promise<Buffer | null> {
  const response = await fetch(url, {
    // The catalogue host already serves long-lived cache headers; reusing them
    // keeps repeat orders off the origin.
    redirect: "follow",
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    headers: { accept: "image/*" },
  });
  if (!response.ok) return null;

  // Check the declared size before reading, so an oversized body is refused
  // without being buffered.
  const declared = Number(response.headers.get("content-length") || 0);
  if (declared > MAX_SOURCE_BYTES) return null;

  const buffer = Buffer.from(await response.arrayBuffer());
  return buffer.byteLength <= MAX_SOURCE_BYTES ? buffer : null;
}

async function toThumbnail(source: Buffer): Promise<Buffer | null> {
  // Imported lazily. sharp is a native module: requiring it at module scope
  // would make the whole email module fail to load on a runtime that cannot
  // load it, and the right response to a missing image optimiser is to send the
  // email without thumbnails, not to not send the email.
  const { default: sharp } = await import("sharp");
  return sharp(source)
    .rotate()
    // fit: "cover" crops to a square rather than letterboxing. Catalogue shots
    // are inconsistently proportioned and a letterboxed 64px cell ends up with
    // a stripe of background down one side.
    .resize(SOURCE_PX, SOURCE_PX, { fit: "cover", position: "attention" })
    .jpeg({ quality: QUALITY, mozjpeg: true })
    .toBuffer();
}

/**
 * Replaces remote image URLs with `cid:` references for reminder emails.
 *
 * Items are processed in order and the first occurrence of a given URL wins, so
 * a cart with three identical pots embeds the bytes once.
 */
export async function buildProductThumbnails<T extends { image?: string; imageCandidates?: string[] }>(
  items: T[],
): Promise<ThumbnailedItems<T>> {
  const attachments: InlineImage[] = [];
  const byUrl = new Map<string, string>();
  const out: T[] = [];
  let skipped = 0;
  let totalBytes = 0;

  for (const item of items) {
    const candidateUrls = [...new Set(
      [item.image, ...(Array.isArray(item.imageCandidates) ? item.imageCandidates : [])]
        .map(usableRemoteUrl)
        .filter(Boolean),
    )];

    if (!candidateUrls.length) {
      // No usable image. Leave `image` empty so the template renders the row
      // without a thumbnail cell rather than a broken one.
      out.push({ ...item, image: "" });
      continue;
    }

    const existing = candidateUrls.map((url) => byUrl.get(url)).find(Boolean);
    if (existing) {
      out.push({ ...item, image: existing });
      continue;
    }

    if (attachments.length >= MAX_THUMBS || totalBytes >= MAX_TOTAL_BYTES) {
      // Out of budget. Render the remaining rows without a thumbnail.
      skipped += 1;
      out.push({ ...item, image: "" });
      continue;
    }

    let thumbnail = "";
    for (const url of candidateUrls) {
      const existing = byUrl.get(url);
      if (existing) {
        thumbnail = existing;
        break;
      }
      try {
        const source = await fetchSource(url);
        const content = source ? await toThumbnail(source) : null;
        if (!content) continue;
        if (totalBytes + content.byteLength > MAX_TOTAL_BYTES) continue;

        const cid = `product-${attachments.length}`;
        attachments.push({
          cid,
          content,
          contentType: "image/jpeg",
          filename: `${cid}.jpg`,
        });
        totalBytes += content.byteLength;
        thumbnail = `cid:${cid}`;
        byUrl.set(url, thumbnail);
        break;
      } catch {
        // Try the next catalogue image for this same product.
      }
    }

    if (thumbnail) {
      out.push({ ...item, image: thumbnail });
    } else {
      // A broken primary image can fall through to another product photo.
      skipped += 1;
      out.push({ ...item, image: "" });
    }
  }

  return { items: out, attachments, skipped };
}
