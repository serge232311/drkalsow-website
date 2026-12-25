// Atribución de sesión para los leads (dic-2026), portada de relier-website.
//
// El navegador guarda la PRIMERA entrada de la sesión (la que trae UTM / click
// IDs): si la paciente navega antes de escribir, esos parámetros ya no están
// en la URL del form. El servidor la vuelve a limpiar y calcula la fuente
// detectada con `classifySource` (lib/contact/source.ts).
//
// Consentimiento: este sitio no tiene banner ni CMP (GTM, GA4 y Meta Pixel
// cargan sin condición, igual que en Squarespace), así que no hay una
// categoría de marketing que respetar. Si algún día se agrega, la captura y el
// envío tienen que pasar por ella (ver relier-website, lib/consent).
//
// Dominio de salud: nada de esto se manda a dataLayer, gtag, Meta Pixel,
// Clarity ni a ningún tercero. Solo viaja al endpoint propio del form.
//
// Minimización: landingPage conserva solo utm_* / click IDs (el resto de la
// query puede traer datos personales) y referrer queda en el origin.

export type LeadAttribution = {
  utmSource?: string;
  utmMedium?: string;
  utmCampaign?: string;
  utmTerm?: string;
  utmContent?: string;
  gclid?: string;
  gbraid?: string;
  wbraid?: string;
  fbclid?: string;
  msclkid?: string;
  /** Google Ads: `campaign_id` (Tracking Template de Terra, `{campaignid}`). */
  campaignId?: string;
  /** Google Ads: `gad_campaignid` (lo agrega Google solo con auto-tagging). */
  gadCampaignId?: string;
  /** Google Ads: `ad_id` (Tracking Template, `{creative}`). */
  adId?: string;
  /** Path + solo los parámetros de campaña de la primera página de la sesión. */
  landingPage?: string;
  /** URL original de entrada completa (origin + path + solo parámetros de campaña). */
  landingUrl?: string;
  /** Origin del referrer externo. */
  referrer?: string;
  /** Página del sitio desde la que se envía el form (sin query). */
  page?: string;
};

/** Únicos parámetros de URL que la atribución conserva. */
export const ATTRIBUTION_PARAMS: readonly [string, keyof LeadAttribution][] = [
  ["utm_source", "utmSource"],
  ["utm_medium", "utmMedium"],
  ["utm_campaign", "utmCampaign"],
  ["utm_term", "utmTerm"],
  ["utm_content", "utmContent"],
  ["gclid", "gclid"],
  ["gbraid", "gbraid"],
  ["wbraid", "wbraid"],
  ["fbclid", "fbclid"],
  ["msclkid", "msclkid"],
  ["campaign_id", "campaignId"],
  ["gad_campaignid", "gadCampaignId"],
  ["ad_id", "adId"],
];

const ATTRIBUTION_KEYS = [
  ...ATTRIBUTION_PARAMS.map(([, key]) => key),
  "landingPage",
  "landingUrl",
  "referrer",
  "page",
] as const;

const ALLOWED_QUERY = new Set(ATTRIBUTION_PARAMS.map(([param]) => param));

/** Path + solo los utm_* / click IDs conocidos. "" si no se puede leer. */
export function minimizePath(value: string): string {
  try {
    const url = new URL(value, "https://drkalsow.invalid");
    const kept = new URLSearchParams();
    for (const [k, v] of url.searchParams) {
      if (ALLOWED_QUERY.has(k)) kept.append(k, v);
    }
    const query = kept.toString();
    return url.pathname + (query ? `?${query}` : "");
  } catch {
    return "";
  }
}

/** URL absoluta http(s) con solo los parámetros de campaña. "" si no es válida. */
export function minimizeUrl(value: string): string {
  try {
    const url = new URL(value);
    if (url.protocol !== "http:" && url.protocol !== "https:") return "";
    return url.origin + minimizePath(url.pathname + url.search);
  } catch {
    return "";
  }
}

/** Referrer reducido a origin: el path y la query pueden traer datos personales. */
export function minimizeReferrer(value: string): string {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:" ? url.origin : "";
  } catch {
    return "";
  }
}

/**
 * drkalsow.com y cualquier subdominio (p. ej. la LP en plasticsurgery.) son
 * navegación propia, no una fuente: no cuentan como referrer.
 */
export function isInternalOrigin(origin: string): boolean {
  try {
    const host = new URL(origin).hostname.toLowerCase();
    return host === "drkalsow.com" || host.endsWith(".drkalsow.com");
  } catch {
    return false;
  }
}

/** Una línea: sin saltos ni caracteres de control (el valor va a un mail). */
function oneLine(value: string) {
  return value.replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, " ").replace(/ {2,}/g, " ").trim();
}

/**
 * Limpieza del lado del servidor: solo strings, una línea, 300 caracteres como
 * máximo, y landingPage / referrer / page minimizados de nuevo (nunca se
 * confía en lo que mandó el navegador).
 */
export function sanitizeAttribution(input: unknown): LeadAttribution | undefined {
  if (!input || typeof input !== "object") return undefined;
  const raw = input as Record<string, unknown>;
  const attr: LeadAttribution = {};
  for (const key of ATTRIBUTION_KEYS) {
    const v = raw[key];
    if (typeof v !== "string" || !v.trim()) continue;
    // Las URLs de entrada llevan gclid + UTMs + IDs: más largas que un campo suelto.
    const max = key === "landingPage" || key === "landingUrl" ? 1500 : 300;
    let clean = oneLine(v).slice(0, max);
    if (key === "page") clean = minimizePath(clean).split("?")[0];
    else if (key === "landingPage") clean = minimizePath(clean);
    else if (key === "landingUrl") clean = minimizeUrl(clean);
    else if (key === "referrer") {
      clean = minimizeReferrer(clean);
      if (isInternalOrigin(clean)) clean = "";
    }
    if (clean) attr[key] = clean;
  }
  return Object.keys(attr).length ? attr : undefined;
}

/* ---------- Navegador ---------- */

const KEY = "drkalsow:attribution";
/**
 * Copia en cookie propia (pedido de Kalsow, 23 dic 2026: conservar gclid /
 * UTMs durante toda la navegación). sessionStorage es por pestaña: una
 * landing abierta en otra pestaña (Cmd+clic) arrancaba sin atribución. La
 * cookie cubre eso y una vuelta posterior dentro de la ventana de 90 días de
 * un gclid. Host-only, Lax, nunca la lee un tercero ni se manda a tags.
 */
const COOKIE = "drk_attr";
const COOKIE_MAX_AGE = 60 * 60 * 24 * 90;

function readCookie(): string | null {
  const hit = document.cookie.split("; ").find((c) => c.startsWith(`${COOKIE}=`));
  if (!hit) return null;
  try {
    return decodeURIComponent(hit.slice(COOKIE.length + 1));
  } catch {
    return null;
  }
}

function writeCookie(value: string) {
  const secure = window.location.protocol === "https:" ? "; Secure" : "";
  document.cookie = `${COOKIE}=${encodeURIComponent(value)}; Max-Age=${COOKIE_MAX_AGE}; Path=/; SameSite=Lax${secure}`;
}

function read(): LeadAttribution | null {
  let raw: string | null = null;
  try {
    raw = sessionStorage.getItem(KEY);
  } catch {
    // storage bloqueado: queda la cookie
  }
  raw = raw || readCookie();
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === "object" ? (parsed as LeadAttribution) : null;
  } catch {
    return null;
  }
}

/**
 * Guarda la entrada de la sesión si todavía no hay una. Idempotente. Solo la
 * reemplaza una visita que vuelve a entrar con UTM / click ID (otro anuncio en
 * la misma sesión): última campaña gana, nunca una página interna.
 */
export function captureAttribution() {
  if (typeof window === "undefined") return;
  const url = new URL(window.location.href);
  const tagged = ATTRIBUTION_PARAMS.some(([param]) => url.searchParams.get(param));
  if (read() && !tagged) return;
  // landingPage siempre se guarda: es la marca de que la captura corrió y
  // separa "direct" de "unknown" en classifySource.
  const data: LeadAttribution = {
    landingPage: minimizePath(url.pathname + url.search),
    landingUrl: minimizeUrl(url.href),
  };
  for (const [param, key] of ATTRIBUTION_PARAMS) {
    const v = url.searchParams.get(param);
    if (v) data[key] = v;
  }
  const referrer = document.referrer ? minimizeReferrer(document.referrer) : "";
  if (referrer && referrer !== window.location.origin && !isInternalOrigin(referrer)) {
    data.referrer = referrer;
  }
  const json = JSON.stringify(data);
  try {
    sessionStorage.setItem(KEY, json);
  } catch {
    // Modo privado / storage bloqueado: queda la cookie.
  }
  try {
    writeCookie(json);
  } catch {
    // Cookies bloqueadas: queda sessionStorage (o nada, y el servidor dice "unknown").
  }
}

/**
 * Atribución para adjuntar al envío. Siempre lleva `page` (dato operativo, sin
 * query). Si el storage está bloqueado, `captureAttribution` no pudo guardar y
 * el servidor lo verá como "unknown".
 */
export function currentAttribution(): LeadAttribution {
  const page = window.location.pathname;
  captureAttribution();
  return { ...(read() ?? {}), page };
}
