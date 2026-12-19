# Paid plans (Whop)

Three Edge Functions handle billing. Card details never touch ELEV8: Whop's checkout and billing pages take them.

| Function | Called by | Does |
| --- | --- | --- |
| `billing-checkout` | the app (signed in) | opens a Whop checkout for the Journal plan (monthly) or Journal + Premium Discord (monthly), tagged with the account. If the person already has a live plan it returns their Whop billing page instead, so nobody pays twice. |
| `billing-portal` | the app (signed in) | opens the person's Whop billing page: update card, payments, cancel. |
| `whop-webhook` | Whop | checks Whop's signature, reads the membership from Whop and saves it to `public.whop_memberships`. Memberships for other products (like Premium Discord on its own) are ignored. |

Access is decided in the database (`site/billing-setup.sql`): `billing_state()` and `has_access()`. Row-level security stops writes to trades and uploads when an account has no access. Reading and exporting always work.

- **Founding members**: accounts created before launch. Free for good.
- **Trial**: 7 days of everything from sign-up, no card.
- **Paid**: a Whop membership on one of the two journal plans that is active, trialing, past due (3 days' grace) or a completed one-time purchase. Bought in the app, it's linked to that account. Bought straight on the Whop store, it's linked by email to a confirmed journal account with the same email, even if they sign up later.
- **Comped**: `billing.comped = true`, set by hand.

Until `billing_enabled` is `true`, everyone has full access and the app hides all plan screens, except for the emails in `billing_testers`.

## Set up (Whop sandbox first)

Test on **sandbox.whop.com** (a separate Whop with fake money) before using your real Whop.

1. **Products and plans.** Whop dashboard › Products › Create product:
   - *ELEV8 Journal*: one recurring price, EUR 19.99 monthly. No apps needed.
   - *ELEV8 Journal + Premium Discord*: one recurring price, EUR 62.99 monthly. Add the Discord app with the Premium role, like the Premium product, so buyers get Discord access too.

   Copy each plan's id (`plan_...`, in the pricing option's menu or its checkout link).
2. **API key.** Dashboard › Developer › Account API Keys › Create. Give it permission to read memberships and members (including member emails) and to create checkout configurations.
3. **Webhook.** Dashboard › Developer › Create webhook:
   - URL `https://jkxcoebilwcqeeziqhwn.supabase.co/functions/v1/whop-webhook`
   - Event: `membership.updated` (it also covers `membership.activated`)
   - Copy its secret (`ws_...`) from the Secret column.
4. **Secrets.** Supabase › Edge Functions › Secrets (never in this repo):

   | Name | Value |
   | --- | --- |
   | `WHOP_API_KEY` | from step 2 |
   | `WHOP_WEBHOOK_SECRET` | from step 3, the whole `ws_...` value |
   | `WHOP_PLAN_JOURNAL_MONTH`, `WHOP_PLAN_BUNDLE_MONTH` | from step 1 |
   | `APP_URL` | `https://elev8tradingjournal.com` |
   | `WHOP_ENVIRONMENT` | `sandbox` while testing; delete it for real payments |
   | `WHOP_PLAN_MENTORSHIP` | optional: the 1-1 Mentorship plan id(s), comma-separated. Defaults to the current one. A mentorship purchase unlocks the journal for 12 months. |

5. **Deploy.** Easiest: GitHub › Actions › **Deploy billing** › Run workflow. It deploys the three functions and runs `site/billing-setup.sql` (so step 6 is done too), using the `SUPABASE_ACCESS_TOKEN` repo secret. Or by hand, from the repo root, logged in with `npx supabase login`:

   ```
   npx supabase functions deploy billing-checkout billing-portal --project-ref jkxcoebilwcqeeziqhwn
   npx supabase functions deploy whop-webhook --no-verify-jwt --project-ref jkxcoebilwcqeeziqhwn
   ```

   If an older `stripe-webhook` function is deployed, delete it in Supabase › Edge Functions.
6. **Database.** Supabase › SQL Editor: run `site/billing-setup.sql`. Safe to re-run.
7. **Test.** In the SQL Editor:

   ```sql
   update public.app_config set value = 'you@example.com' where key = 'billing_testers';
   ```

   Sign in as that email: Settings › Plan shows the plans. Pick one, pay with a sandbox test card (see Whop's sandbox guide), and you land back in the journal on your new plan. Then cancel from Manage billing. Whop › Developer › Webhooks shows each delivery; all should be 200.

## Launch

1. Repeat steps 1–4 on your real Whop (new plan ids, API key, webhook and secret) and delete `WHOP_ENVIRONMENT`. No redeploy needed: the functions read secrets on each call.
2. `select public.launch_paid_plans();` in the SQL Editor. Everyone signed up before this moment becomes a founding member.
3. Update the homepage pricing from "Launching soon" to live.

`select public.pause_paid_plans();` turns plans off again (everyone gets full access) without losing any billing data.
