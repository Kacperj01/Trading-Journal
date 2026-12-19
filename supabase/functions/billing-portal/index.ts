// POST with the person's sign-in token. Returns { url } of their Whop billing page, where they can
// update their card, see payments or cancel.
import { cors, currentUser, json, liveMembership } from "../_shared/billing.ts";

Deno.serve(async req => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors(req) });
  if (req.method !== "POST") return json(req, { error: "Method not allowed" }, 405);
  try {
    const user = await currentUser(req);
    if (!user) return json(req, { error: "Sign in again, then try once more." }, 401);
    const m = await liveMembership(user);
    if (!m?.manage_url) return json(req, { error: "You don't have a plan yet." }, 404);
    return json(req, { url: m.manage_url });
  } catch (e) {
    console.error(e);
    return json(req, { error: "Couldn't open billing. Please try again in a minute." }, 500);
  }
});
