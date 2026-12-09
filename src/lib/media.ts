// Static marketing assets are served independently of the Next.js deployment.
// Set NEXT_PUBLIC_MEDIA_BASE_URL in each deployment environment when the
// temporary Hostinger hostname is replaced by the permanent media subdomain.
const LEGACY_MEDIA_HOST = "whitesmoke-cattle-754161.hostingersite.com";
const DEFAULT_MEDIA_BASE_URL = "https://real-darkseagreen-squirrel-92.hostingersite.com";
const configuredMediaBaseUrl = String(process.env.NEXT_PUBLIC_MEDIA_BASE_URL || "").trim();

// A stale deployment variable must not send new image URLs back to the lost site.
export const MEDIA_BASE_URL = (() => {
  const configured = configuredMediaBaseUrl.replace(/\/+$/, "");
  if (!configured) return DEFAULT_MEDIA_BASE_URL;
  try {
    if (new URL(configured).hostname.toLowerCase() === LEGACY_MEDIA_HOST) {
      return DEFAULT_MEDIA_BASE_URL;
    }
  } catch {
    return DEFAULT_MEDIA_BASE_URL;
  }
  return configured;
})();

export function mediaAsset(relativePath: string): string {
  return `${MEDIA_BASE_URL}/${relativePath.replace(/^\/+/, "")}`;
}

/** Public files bundled with this app are served from its own origin. */
export function localMediaAsset(relativePath: string): string {
  return `/${relativePath.replace(/^\/+/, "")}`;
}
