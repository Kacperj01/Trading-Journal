// POST { plan: "journal" | "bundle", interval: "month" } (both plans are monthly) with the person's sign-in token.
// Returns { url } of a Whop checkout page for that plan, tagged with this account so the webhook
// knows whose plan it is. Someone who already has a live plan gets their Whop billing page instead,
// so nobody ends up paying for two plans.
import { APP_URL, cors, currentUser, env, json, liveMembership, whop } from "../_shared/billing.ts";

Deno.serve(async req => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors(req) });
  if (req.method !== "POST") return json(req, { error: "Method not allowed" }, 405);
  try {
    const user = await currentUser(req);
    if (!user) return json(req, { error: "Sign in again, then try once more." }, 401);
    const { plan, interval } = await req.json().catch(() => ({}));
    if (!(["journal", "bundle"].includes(plan) && interval === "month")) return json(req, { error: "Pick a plan." }, 400);
    const planId = env(`WHOP_PLAN_${String(plan).toUpperCase()}_${String(interval).toUpperCase()}`);

    const live = await liveMembership(user);
    if (live && live.live && live.manage_url) return json(req, { url: live.manage_url, portal: true });

    const checkout = await whop("POST", "checkout_configurations", {
      variant_id: planId, // the plan_... id (Whop calls plans "variants" in this API version)
      metadata: { user_id: user.id },
      redirect_url: APP_URL() + "/?billing=success",
    });
    if (!checkout?.purchase_url) throw new Error("No checkout URL from Whop");
    return json(req, { url: checkout.purchase_url });
  } catch (e) {
    console.error(e);
    // Say why (a missing secret name or Whop's own message; never a key), so setup problems are easy to spot.
    const why = e instanceof Error ? e.message.slice(0, 200) : "";
    return json(req, { error: "Couldn't open checkout" + (why ? ": " + why : ". Please try again in a minute.") }, 500);
  }
});
