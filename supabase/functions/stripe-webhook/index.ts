// Stripe calls this whenever a subscription starts, renews, changes, fails to pay or ends.
// It checks Stripe's signature, then saves the plan and status to the billing table.
// Deploy with JWT verification off (Stripe doesn't send a Supabase token): see supabase/README.md.
import { db, env, priceTable, stripe } from "../_shared/billing.ts";

const enc = new TextEncoder();
const hex = (buf: ArrayBuffer) => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, "0")).join("");

// Stripe-Signature: t=timestamp,v1=hmac(secret, "t.payload"). Reject old or forged calls.
export async function verify(payload: string, header: string, secret: string, now = Date.now() / 1000) {
  const parts = Object.fromEntries(header.split(",").map(p => p.split("=", 2) as [string, string]));
  const sigs = header.split(",").filter(p => p.startsWith("v1=")).map(p => p.slice(3));
  const t = Number(parts.t);
  if (!t || !sigs.length || Math.abs(now - t) > 300) return false;
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const expected = hex(await crypto.subtle.sign("HMAC", key, enc.encode(`${t}.${payload}`)));
  return sigs.some(s => s.length === expected.length && [...s].reduce((d, c, i) => d | (c.charCodeAt(0) ^ expected.charCodeAt(i)), 0) === 0);
}

async function save(sub: Record<string, any>) {
  const item = sub.items?.data?.[0];
  const price = item?.price?.id;
  const known = priceTable()[price];
  // Which account: the id put on the subscription at checkout, else whoever owns this Stripe customer.
  let userId = sub.metadata?.user_id;
  if (!userId) {
    const rows = await db("GET", `billing?stripe_customer_id=eq.${encodeURIComponent(sub.customer)}&select=user_id`);
    userId = rows?.[0]?.user_id;
  }
  if (!userId) { console.warn("No account for subscription", sub.id); return; }
  const periodEnd = item?.current_period_end ?? sub.current_period_end;
  await db("POST", "billing?on_conflict=user_id", [{
    user_id: userId,
    stripe_customer_id: sub.customer,
    stripe_subscription_id: sub.id,
    plan: known?.plan ?? null,
    billing_interval: known?.interval ?? null,
    status: sub.status,
    current_period_end: periodEnd ? new Date(periodEnd * 1000).toISOString() : null,
    cancel_at_period_end: !!sub.cancel_at_period_end,
    updated_at: new Date().toISOString(),
  }], "resolution=merge-duplicates,return=minimal");
}

Deno.serve(async req => {
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });
  const payload = await req.text();
  if (!(await verify(payload, req.headers.get("stripe-signature") || "", env("STRIPE_WEBHOOK_SECRET")))) {
    return new Response("Bad signature", { status: 400 });
  }
  const event = JSON.parse(payload);
  try {
    const obj = event.data?.object || {};
    if (event.type === "checkout.session.completed" && obj.mode === "subscription" && obj.subscription) {
      // Fetch the subscription fresh so we save its real state, not the session's snapshot.
      await save(await stripe("GET", "subscriptions/" + obj.subscription));
    } else if (event.type.startsWith("customer.subscription.")) {
      // Events can arrive out of order: always save the subscription as it is now.
      await save(await stripe("GET", "subscriptions/" + obj.id));
    }
    return new Response(JSON.stringify({ received: true }), { headers: { "Content-Type": "application/json" } });
  } catch (e) {
    console.error(event.type, e);
    return new Response("Error", { status: 500 }); // Stripe retries
  }
});
