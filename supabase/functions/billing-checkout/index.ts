// POST { plan: "pro" | "elite", interval: "month" | "year" } with the person's sign-in token.
// Returns { url } of a Stripe Checkout page for that plan. Someone who already has a live plan is
// sent to the billing portal instead, so nobody ends up paying for two plans.
import { APP_URL, billingRow, cors, currentUser, db, env, json, stripe } from "../_shared/billing.ts";

Deno.serve(async req => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors(req) });
  if (req.method !== "POST") return json(req, { error: "Method not allowed" }, 405);
  try {
    const user = await currentUser(req);
    if (!user) return json(req, { error: "Sign in again, then try once more." }, 401);
    const { plan, interval } = await req.json().catch(() => ({}));
    const key = `STRIPE_PRICE_${String(plan).toUpperCase()}_${String(interval).toUpperCase()}`;
    if (!["pro", "elite"].includes(plan) || !["month", "year"].includes(interval)) return json(req, { error: "Pick a plan." }, 400);
    const price = env(key);

    let row = await billingRow(user.id);
    if (row && ["active", "trialing", "past_due"].includes(row.status) && row.stripe_customer_id) {
      const portal = await stripe("POST", "billing_portal/sessions", { customer: row.stripe_customer_id, return_url: APP_URL() + "/?billing=back" });
      return json(req, { url: portal.url, portal: true });
    }
    // One Stripe customer per account, remembered so the portal and later checkouts find it.
    let customer = row?.stripe_customer_id;
    if (!customer) {
      const c = await stripe("POST", "customers", { email: user.email, metadata: { user_id: user.id } });
      customer = c.id;
      await db("POST", "billing?on_conflict=user_id", [{ user_id: user.id, stripe_customer_id: customer, updated_at: new Date().toISOString() }],
        "resolution=merge-duplicates,return=minimal");
    }
    const session = await stripe("POST", "checkout/sessions", {
      mode: "subscription",
      customer,
      client_reference_id: user.id,
      line_items: [{ price, quantity: 1 }],
      subscription_data: { metadata: { user_id: user.id } },
      allow_promotion_codes: "true",
      automatic_tax: { enabled: Deno.env.get("STRIPE_AUTOMATIC_TAX") === "true" ? "true" : "false" },
      customer_update: Deno.env.get("STRIPE_AUTOMATIC_TAX") === "true" ? { address: "auto" } : undefined,
      // EU rules: access starts straight away, so the buyer agrees to the terms, including giving up the
      // 14-day withdrawal right for a service that has already started (set the terms URL in Stripe).
      consent_collection: { terms_of_service: "required" },
      custom_text: {
        terms_of_service_acceptance: {
          message: "I agree to the [Terms](" + APP_URL() + "/terms) and ask for access to start now. I understand I lose my 14-day right to cancel once it starts; I can still cancel any time to stop future payments.",
        },
      },
      success_url: APP_URL() + "/?billing=success",
      cancel_url: APP_URL() + "/?billing=cancel",
    });
    return json(req, { url: session.url });
  } catch (e) {
    console.error(e);
    return json(req, { error: "Couldn't open checkout. Please try again in a minute." }, 500);
  }
});
