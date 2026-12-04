// Shared helpers for the billing functions (Supabase Edge Functions, Deno).
// Secrets come from the function's environment (Supabase › Edge Functions › Secrets), never the repo:
//   STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET, STRIPE_PRICE_PRO_MONTH, STRIPE_PRICE_PRO_YEAR,
//   STRIPE_PRICE_ELITE_MONTH, STRIPE_PRICE_ELITE_YEAR, APP_URL (e.g. https://elev8tradingjournal.com)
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

// Stripe's API takes form-encoded bodies with nested keys like line_items[0][price].
function form(obj: Record<string, unknown>, prefix = "", out = new URLSearchParams()) {
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null) continue;
    const key = prefix ? `${prefix}[${k}]` : k;
    if (typeof v === "object") form(v as Record<string, unknown>, key, out);
    else out.append(key, String(v));
  }
  return out;
}

export async function stripe(method: "GET" | "POST", path: string, body?: Record<string, unknown>) {
  const res = await fetch("https://api.stripe.com/v1/" + path, {
    method,
    headers: { Authorization: "Bearer " + env("STRIPE_SECRET_KEY"), "Content-Type": "application/x-www-form-urlencoded" },
    body: body ? form(body) : undefined,
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data?.error?.message || `Stripe error ${res.status}`);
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

export async function billingRow(userId: string) {
  const rows = await db("GET", `billing?user_id=eq.${userId}&select=*`);
  return rows && rows[0] ? rows[0] : null;
}

// price id -> plan and interval, from the four price secrets.
export function priceTable() {
  return {
    [env("STRIPE_PRICE_PRO_MONTH")]: { plan: "pro", interval: "month" },
    [env("STRIPE_PRICE_PRO_YEAR")]: { plan: "pro", interval: "year" },
    [env("STRIPE_PRICE_ELITE_MONTH")]: { plan: "elite", interval: "month" },
    [env("STRIPE_PRICE_ELITE_YEAR")]: { plan: "elite", interval: "year" },
  } as Record<string, { plan: string; interval: string }>;
}
