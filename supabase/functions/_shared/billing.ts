// Shared helpers for the billing functions (Supabase Edge Functions, Deno). Payments go through Whop.
// Secrets come from the function's environment (Supabase › Edge Functions › Secrets), never the repo:
//   WHOP_API_KEY, WHOP_WEBHOOK_SECRET, WHOP_PLAN_JOURNAL_MONTH,
//   WHOP_PLAN_BUNDLE_MONTH (journal + Premium Discord), APP_URL (e.g. https://elev8tradingjournal.com)
//   WHOP_PLAN_MENTORSHIP (optional): the 1-1 Mentorship plan ids, comma-separated, if they ever change.
//   WHOP_ENVIRONMENT=sandbox while testing on sandbox.whop.com (leave it out for real payments).
// SUPABASE_URL, SUPABASE_ANON_KEY and SUPABASE_SERVICE_ROLE_KEY are provided by Supabase automatically.

export const env = (k: string) => {
  const v = Deno.env.get(k);
  if (!v) throw new Error(`Missing secret ${k}`);
  return v;
};

// The journal's address. Falls back to the live site so a missing secret can't break CORS (the app
// would then only see a network error and tell the person they're offline).
export const APP_URL = () => (Deno.env.get("APP_URL") || "https://elev8tradingjournal.com").trim().replace(/\/+$/, "");

export function cors(req: Request) {
  const origin = req.headers.get("origin") || "";
  const app = APP_URL();
  const allowed = [app, app.replace("://", "://www."), "https://elev8tradingjournal.com", "https://www.elev8tradingjournal.com", "http://localhost:8000", "http://127.0.0.1:8000"];
  return {
    "Access-Control-Allow-Origin": allowed.includes(origin) ? origin : app,
    "Access-Control-Allow-Headers": "authorization, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    Vary: "Origin",
  };
}

export const json = (req: Request, body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors(req), "Content-Type": "application/json" } });

const WHOP_API = () => Deno.env.get("WHOP_ENVIRONMENT") === "sandbox" ? "https://sandbox-api.whop.com/api/v1/" : "https://api.whop.com/api/v1/";

// Whop REST API with the account API key. Pinned to one API version so field names can't shift under us.
export async function whop(method: "GET" | "POST", path: string, body?: unknown) {
  const res = await fetch(WHOP_API() + path, {
    method,
    headers: { Authorization: "Bearer " + env("WHOP_API_KEY"), "Content-Type": "application/json", "Api-Version-Date": "2026-12-16-2" },
    body: body == null ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error?.message || data?.message || `Whop error ${res.status}`);
  return data;
}

// Supabase REST with the service key: only the server writes billing rows.
export async function db(method: string, path: string, body?: unknown, prefer?: string) {
  const key = env("SUPABASE_SERVICE_ROLE_KEY");
  const headers: Record<string, string> = { apikey: key, Authorization: "Bearer " + key, "Content-Type": "application/json" };
  if (prefer) headers.Prefer = prefer;
  const res = await fetch(env("SUPABASE_URL") + "/rest/v1/" + path, { method, headers, body: body == null ? undefined : JSON.stringify(body) });
  if (!res.ok) throw new Error(`Database error ${res.status}: ${await res.text()}`);
  return res.status === 204 ? null : res.json().catch(() => null);
}

// The signed-in person making the request, checked with Supabase Auth.
export async function currentUser(req: Request): Promise<{ id: string; email: string } | null> {
  const auth = req.headers.get("authorization") || "";
  if (!/^Bearer\s+\S+/.test(auth)) return null;
  const res = await fetch(env("SUPABASE_URL") + "/auth/v1/user", { headers: { apikey: env("SUPABASE_ANON_KEY"), Authorization: auth } });
  if (!res.ok) return null;
  const u = await res.json();
  return u?.id ? { id: u.id, email: u.email || "" } : null;
}

// This account's journal membership on Whop (bought in the app, or on Whop with the same email), if any.
export async function liveMembership(user: { id: string; email: string }) {
  const rows = await db("POST", "rpc/whop_membership_for", { uid: user.id });
  return rows && rows[0] ? rows[0] : null;
}

// The 1-1 Mentorship on Whop (EUR 749). It includes 12 months of the journal from the day it's bought.
// Plan ids are public (they're in the checkout link), so the current one is the default.
const MENTORSHIP_PLANS = () => (Deno.env.get("WHOP_PLAN_MENTORSHIP") || "plan_Oi7lUREjrKlsE").split(",").map(s => s.trim()).filter(Boolean);
export const MENTORSHIP_MONTHS = 12;

// Whop plan id (plan_...) -> journal plan and billing period. interval is null for the mentorship (paid once).
export function planTable() {
  const t: Record<string, { plan: string; interval: string | null }> = {
    [env("WHOP_PLAN_JOURNAL_MONTH")]: { plan: "journal", interval: "month" },
    [env("WHOP_PLAN_BUNDLE_MONTH")]: { plan: "bundle", interval: "month" },
  };
  for (const id of MENTORSHIP_PLANS()) t[id] = { plan: "mentorship", interval: null };
  return t;
}

export const LIVE = ["active", "trialing", "past_due", "completed"];
