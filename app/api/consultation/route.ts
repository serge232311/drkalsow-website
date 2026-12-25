import { NextResponse } from "next/server";
import { siteConfig } from "@/lib/site-config";
import { CONSULT_TYPES, HONEYPOT_FIELD, REFERRAL_SOURCES } from "@/lib/contact/form-options";
import { sanitizeAttribution, type LeadAttribution } from "@/lib/contact/attribution";
import { classifySource } from "@/lib/contact/source";

/**
 * Consultation requests from /call-our-office.
 *
 * Delivery is Resend over plain HTTP, so no dependency and no SDK to keep in
 * step with. Three env vars have to be set for the form to work in production:
 *
 *   RESEND_API_KEY      key from resend.com
 *   CONTACT_TO_EMAIL    inbox that receives the requests (the practice)
 *   CONTACT_FROM_EMAIL  sender on a domain verified in Resend
 *
 * Without them the route answers 503 and the form tells the patient to call,
 * which is the honest failure: a lead is never silently swallowed.
 */

export const runtime = "nodejs";

const MAX = { name: 80, email: 160, phone: 40, message: 4000 } as const;

function clean(value: unknown, max: number) {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

// Values land in an email header/body, so strip anything that could break out.
function header(value: string) {
  return value.replace(/[\r\n]+/g, " ");
}

function escapeHtml(value: string) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** utm_* and click IDs in one line; "—" when the visit carried none. */
function campaign(a: LeadAttribution | undefined) {
  if (!a) return "—";
  const utm = [a.utmSource, a.utmMedium, a.utmCampaign, a.utmTerm, a.utmContent]
    .filter(Boolean)
    .join(" / ");
  const ids = (["gclid", "gbraid", "wbraid", "fbclid", "msclkid", "campaignId", "gadCampaignId", "adId"] as const)
    .filter((k) => a[k])
    .map((k) => `${k} ${a[k]}`);
  // No tags is not "direct" or "organic": the detected source says that.
  return [utm, ...ids].filter(Boolean).join(" · ") || "—";
}

/**
 * Google Ads click data, one fixed row per parameter (Kalsow request, 23 dec
 * 2026: "include these fields in every inquiry notification sent to our
 * Hub"). Every row is always present, "—" when the visit did not carry it, and
 * the labels are the raw parameter names, so the Hub (or whoever parses the
 * email) finds the same keys in every lead. Values are the first tagged entry
 * of the session, kept across navigation (lib/contact/attribution.ts).
 */
function adsRows(a: LeadAttribution | undefined): [string, string][] {
  const v = (x?: string) => x || "—";
  return [
    ["gclid", v(a?.gclid)],
    ["gbraid", v(a?.gbraid)],
    ["wbraid", v(a?.wbraid)],
    ["utm_source", v(a?.utmSource)],
    ["utm_medium", v(a?.utmMedium)],
    ["utm_campaign", v(a?.utmCampaign)],
    ["utm_term", v(a?.utmTerm)],
    ["utm_content", v(a?.utmContent)],
    ["campaign_id", v(a?.campaignId)],
    ["gad_campaignid", v(a?.gadCampaignId)],
    ["ad_id", v(a?.adId)],
    ["landing_url", v(a?.landingUrl)],
  ];
}

export async function POST(request: Request) {
  let payload: Record<string, unknown>;
  try {
    payload = (await request.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "Malformed request." }, { status: 400 });
  }

  // Honeypot. A filled one is not dropped: autofill can reach inputs nobody sees,
  // and a lost patient costs more than a spam email. The request is still
  // delivered, flagged in the subject so the inbox can sort it out.
  const suspect = Boolean(clean(payload[HONEYPOT_FIELD], 200));
  if (suspect) console.warn("[consultation] honeypot filled, delivering flagged");

  const firstName = clean(payload.firstName, MAX.name);
  const lastName = clean(payload.lastName, MAX.name);
  const email = clean(payload.email, MAX.email);
  const phone = clean(payload.phone, MAX.phone);
  const message = clean(payload.message, MAX.message);
  const referralInput = clean(payload.referral, 60);
  const consultInput = clean(payload.consultType, 60);
  // Page the form was on (landing pages set it); only site paths are accepted.
  const sourceInput = clean(payload.source, 160);
  const source = /^\/[a-z0-9\-\/]*$/i.test(sourceInput) ? sourceInput : "/call-our-office";

  const referral = (REFERRAL_SOURCES as readonly string[]).includes(referralInput)
    ? referralInput
    : "";
  const consultType = (CONSULT_TYPES as readonly string[]).includes(consultInput)
    ? consultInput
    : CONSULT_TYPES[2];

  const invalid =
    !firstName ||
    !lastName ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email) ||
    phone.replace(/\D/g, "").length < 7;

  if (invalid) {
    return NextResponse.json({ error: "Please check the form and try again." }, { status: 422 });
  }

  // Lead source. Detected = computed here from the sanitized session
  // attribution, never taken from the client. Declared = the patient's
  // optional `referral` answer, kept apart. The site has no consent banner, so there is no
  // blocked reason to pass. Neither value goes to any third party.
  const attribution = sanitizeAttribution(payload.attribution);
  const detected = classifySource(attribution);
  // Declared = "How did you first hear about us?" (`referral`), optional since
  // Dec 2026 and only asked when detection is uncertain. Whitelisted above.
  const declared = referral || "Not answered";

  const apiKey = process.env.RESEND_API_KEY;
  const to = process.env.CONTACT_TO_EMAIL;
  const from = process.env.CONTACT_FROM_EMAIL;

  if (!apiKey || !to || !from) {
    console.error("[consultation] delivery not configured: set RESEND_API_KEY, CONTACT_TO_EMAIL, CONTACT_FROM_EMAIL");
    return NextResponse.json(
      { error: "Our request form is temporarily unavailable." },
      { status: 503 },
    );
  }

  const name = header(`${firstName} ${lastName}`);
  const rows: [string, string][] = [
    ["Name", name],
    ["Email", email],
    ["Phone", phone],
    ["Consult", consultType],
    ["Page submitted", attribution?.page || source],
    ["Entry page", attribution?.landingPage || "—"],
    ["Campaign", campaign(attribution)],
    ["Referrer", attribution?.referrer || "—"],
  ];
  const sourceRows: [string, string][] = [
    ["Lead source (detected)", detected.label],
    ["Detection evidence", detected.evidence],
    ["Lead source (declared by patient)", declared],
  ];
  const trackingRows = adsRows(attribution);
  const rowsHtml = (list: [string, string][], style = "") =>
    [
      `<table cellpadding='6' style="font-family:Arial,sans-serif;font-size:14px${style}">`,
      ...list.map(
        ([label, value]) =>
          `<tr><td style="color:#666">${label}</td><td><strong>${escapeHtml(value)}</strong></td></tr>`,
      ),
      "</table>",
    ].join("");

  const html = [
    // Lead source first: it is what the team scans for before anything else.
    rowsHtml(sourceRows, ";background:#f4f1f6;border-radius:6px;margin-bottom:12px"),
    `<h2 style="font-family:Georgia,serif">${escapeHtml(consultType)} request</h2>`,
    rowsHtml(rows),
    message ? `<p style="font-family:Arial,sans-serif;font-size:14px;white-space:pre-wrap">${escapeHtml(message)}</p>` : "",
    `<h3 style="font-family:Arial,sans-serif;font-size:13px;letter-spacing:1px;text-transform:uppercase;color:#666;margin:20px 0 4px">Google Ads tracking</h3>`,
    rowsHtml(trackingRows, ";word-break:break-all"),
    `<p style="color:#888;font-size:12px">Sent from ${siteConfig.meta.url}${source}</p>`,
  ].join("");

  // Plain-text part: same data as "key: value" lines, easy to parse.
  const text = [
    ...sourceRows.map(([l, val]) => `${l}: ${val}`),
    "",
    `${consultType} request`,
    ...rows.map(([l, val]) => `${l}: ${val}`),
    ...(message ? ["", message] : []),
    "",
    "GOOGLE ADS TRACKING",
    ...trackingRows.map(([l, val]) => `${l}: ${val}`),
    "",
    `Sent from ${siteConfig.meta.url}${source}`,
  ].join("\n");

  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from,
        to: [to],
        reply_to: email,
        subject: `${suspect ? "[Possible spam] " : ""}${consultType}: ${name}`,
        html,
        text,
      }),
    });

    if (!res.ok) {
      console.error("[consultation] resend responded", res.status, await res.text());
      return NextResponse.json({ error: "We could not send your request." }, { status: 502 });
    }
  } catch (error) {
    console.error("[consultation] delivery failed", error);
    return NextResponse.json({ error: "We could not send your request." }, { status: 502 });
  }

  return NextResponse.json({ ok: true });
}
