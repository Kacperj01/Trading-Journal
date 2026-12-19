// Whop calls this whenever a membership starts, renews, changes, fails to pay or ends
// (membership.updated, which also covers membership.activated). It checks Whop's signature,
// reads the membership fresh from Whop, and saves it to public.whop_memberships.
// Memberships for anything other than the journal plans (e.g. Premium Discord on its own) are ignored.
// Deploy with JWT verification off (Whop doesn't send a Supabase token): see supabase/README.md.
import { db, env, planTable, whop } from "../_shared/billing.ts";
import { verify } from "../_shared/whop-signature.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function save(m: Record<string, any>) {
  const known = planTable()[m.variant_id];
  if (!known) return; // not a journal plan
  // Whose plan: the account id put on the checkout in the app. Bought straight on Whop instead?
  // Then the buyer's email, matched to a journal account with the same email (now or when they sign up).
  let email: string | null = null;
  if (m.member_id) {
    try { email = (await whop("GET", "members/" + m.member_id))?.email || null; } catch (e) { console.warn("No member email", m.id, e); }
  }
  const uid = UUID.test(m.metadata?.user_id || "") ? m.metadata.user_id : null;
  const row: Record<string, unknown> = {
    membership_id: m.id,
    whop_user_id: m.user_id ?? null,
    email: email ? email.toLowerCase() : null,
    plan: known.plan,
    billing_interval: known.interval,
    status: m.status,
    current_period_end: m.current_period_end ?? m.expires_at ?? null,
    cancel_at_period_end: !!m.cancel_at_period_end,
    manage_url: m.manage_url ?? null,
    updated_at: new Date().toISOString(),
  };
  if (uid) row.user_id = uid; // never wipe a link made earlier
  await db("POST", "whop_memberships?on_conflict=membership_id", [row], "resolution=merge-duplicates,return=minimal");
}

Deno.serve(async req => {
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });
  const payload = await req.text();
  const h = (k: string) => req.headers.get(k) || "";
  if (!(await verify(payload, h("webhook-id"), h("webhook-timestamp"), h("webhook-signature"), env("WHOP_WEBHOOK_SECRET")))) {
    return new Response("Bad signature", { status: 400 });
  }
  const event = JSON.parse(payload);
  try {
    if ((event.type === "membership.updated" || event.type === "membership.activated") && event.data?.id) {
      // Events can arrive out of order: always save the membership as it is now.
      await save(await whop("GET", "memberships/" + event.data.id));
    }
    return new Response(JSON.stringify({ received: true }), { headers: { "Content-Type": "application/json" } });
  } catch (e) {
    console.error(event.type, e);
    return new Response("Error", { status: 500 }); // Whop retries
  }
});
