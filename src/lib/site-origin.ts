export const DEFAULT_PUBLIC_SITE_ORIGIN = "https://succulentsphere.vercel.app";

const KNOWN_SITE_HOSTS = new Set([
  "succulentsphere.vercel.app",
  "succulentsphere.com",
  "www.succulentsphere.com",
  "succulentsphereindia.vercel.app",
]);

/** Keeps customer-facing links on one of the store's known domains. */
export function resolvePublicSiteOrigin(value?: string | null) {
  const raw = String(value || "").trim();
  if (!raw) return DEFAULT_PUBLIC_SITE_ORIGIN;
  try {
    const parsed = new URL(raw.startsWith("http") ? raw : `https://${raw}`);
    if (parsed.protocol !== "https:" || !KNOWN_SITE_HOSTS.has(parsed.hostname.toLowerCase())) {
      return DEFAULT_PUBLIC_SITE_ORIGIN;
    }
    return parsed.origin;
  } catch {
    return DEFAULT_PUBLIC_SITE_ORIGIN;
  }
}
