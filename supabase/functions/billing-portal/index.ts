// POST with the person's sign-in token. Returns { url } of Stripe's billing portal, where they can
// change plan, update their card, see invoices or cancel.
import { APP_URL, billingRow, cors, currentUser, json, stripe } from "../_shared/billing.ts";

Deno.serve(async req => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors(req) });
  if (req.method !== "POST") return json(req, { error: "Method not allowed" }, 405);
  try {
    const user = await currentUser(req);
    if (!user) return json(req, { error: "Sign in again, then try once more." }, 401);
    const row = await billingRow(user.id);
    if (!row?.stripe_customer_id) return json(req, { error: "You don't have a plan yet." }, 404);
    const portal = await stripe("POST", "billing_portal/sessions", { customer: row.stripe_customer_id, return_url: APP_URL() + "/?billing=back" });
    return json(req, { url: portal.url });
  } catch (e) {
    console.error(e);
    return json(req, { error: "Couldn't open billing. Please try again in a minute." }, 500);
  }
});
