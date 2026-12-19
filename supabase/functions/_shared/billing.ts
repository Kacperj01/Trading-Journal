// Shared helpers for the billing functions (Supabase Edge Functions, Deno). Payments go through Whop.
// Secrets come from the function's environment (Supabase › Edge Functions › Secrets), never the repo:
//   WHOP_API_KEY, WHOP_WEBHOOK_SECRET, WHOP_PLAN_PRO_MONTH, WHOP_PLAN_PRO_YEAR,
//   WHOP_PLAN_ELITE_MONTH, WHOP_PLAN_ELITE_YEAR, APP_URL (e.g. https://elev8tradingjournal.com)
//   WHOP_ENVIRONMENT=sandbox while testing on sandbox.whop.com (leave it out for real payments).
// SUPABASE_URL, SUPABASE_ANON_KEY and SUPABASE_SERVICE_ROLE_KEY are provided by Supabase automatically.

export const env = (k: string) => {
  const v = Deno.env.get(k);
  if (!v) throw new Error(`Missing secret ${k}`);
  return v;
};

export const APP_URL = () => env("APP_URL").replace(/\/+$/, "");

export function cors(req: Request) {
  const origin = req.headers.get("origin") || "";
  const allowed = [APP_URL(), "http://localhost:8000", "http://127.0.0.1:8000"];
  return {
    "Access-Control-Allow-Origin": allowed.includes(origin) ? origin : APP_URL(),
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

// Whop plan id (plan_...) -> journal plan and billing period, from the four plan secrets.
export function planTable() {
  return {
    [env("WHOP_PLAN_PRO_MONTH")]: { plan: "pro", interval: "month" },
    [env("WHOP_PLAN_PRO_YEAR")]: { plan: "pro", interval: "year" },
    [env("WHOP_PLAN_ELITE_MONTH")]: { plan: "elite", interval: "month" },
    [env("WHOP_PLAN_ELITE_YEAR")]: { plan: "elite", interval: "year" },
  } as Record<string, { plan: string; interval: string }>;
}

export const LIVE = ["active", "trialing", "past_due", "completed"];
