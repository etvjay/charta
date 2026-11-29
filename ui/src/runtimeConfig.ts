export interface RuntimeConfig {
  apiUrl?: string;
  mainnetApiUrl?: string;
  zkBaseUrl?: string;
}

let current: RuntimeConfig = {};

export const getRuntimeConfig = (): RuntimeConfig => current;
export const resetRuntimeConfig = (): void => {
  current = {};
};

function cleanUrl(v: unknown): string | undefined {
  if (typeof v !== "string") return undefined;
  try {
    const u = new URL(v);
    if (u.protocol !== "https:" && u.protocol !== "http:") return undefined;
    return v.replace(/\/+$/, "");
  } catch {
    return undefined;
  }
}

/** Reads the hosted settings (API URL, proving file location) so a moved API needs no new build. Failure leaves defaults in place. */
export async function loadRuntimeConfig(url: string | undefined = import.meta.env.VITE_CONFIG_URL as string | undefined, fetchFn: typeof fetch = (...a) => fetch(...a)): Promise<void> {
  current = {};
  if (!url) return;
  try {
    const res = await fetchFn(url, { cache: "no-store" });
    if (!res.ok) return;
    const body = (await res.json()) as Record<string, unknown>;
    const next: RuntimeConfig = {};
    const apiUrl = cleanUrl(body.apiUrl);
    const mainnetApiUrl = cleanUrl(body.mainnetApiUrl);
    const zkBaseUrl = cleanUrl(body.zkBaseUrl);
    if (apiUrl) next.apiUrl = apiUrl;
    if (mainnetApiUrl) next.mainnetApiUrl = mainnetApiUrl;
    if (zkBaseUrl) next.zkBaseUrl = zkBaseUrl;
    current = next;
  } catch {
    current = {};
  }
}
