# Paid plans (Stripe)

Three Edge Functions handle billing. Card details never touch ELEV8: Stripe Checkout and the Stripe billing portal take them.

| Function | Called by | Does |
| --- | --- | --- |
| `billing-checkout` | the app (signed in) | opens Stripe Checkout for Pro or Elite, monthly or yearly. If the person already has a live plan it returns the billing portal instead, so nobody pays twice. |
| `billing-portal` | the app (signed in) | opens Stripe's portal: change plan, update card, invoices, cancel. |
| `stripe-webhook` | Stripe | checks Stripe's signature, then saves the plan and status to `public.billing`. |

Access is decided in the database (`site/billing-setup.sql`): `billing_state()` and `has_access()`. Row-level security stops writes to trades and uploads when an account has no access. Reading and exporting always work.

Who gets in, once paid plans are switched on:

- **Founding members**: accounts created before launch. Free for good.
- **Trial**: 7 days of Elite from sign-up, no card.
- **Paid**: an active or trialing Stripe subscription. A failed payment (`past_due`) keeps access for 3 more days.
- **Comped**: `billing.comped = true`, set by hand.
- Everyone else is read-only.

Until `billing_enabled` is `true`, everyone has full access and the app hides all plan screens, except for the emails in `billing_testers`.

## Set up (test mode first)

All in Stripe **test mode** (toggle top right) until everything works.

1. **Products and prices.** Stripe › Product catalogue: create *ELEV8 Pro* with two recurring prices (EUR 14.99 monthly, EUR 149 yearly) and *ELEV8 Elite* (EUR 29.99 monthly, EUR 299 yearly). Prices include VAT: set "Include tax in price" to Yes. Copy the four price IDs (`price_...`).
2. **Public details.** Settings › Business › Public details: business name ELEV8, support email, and Terms of service URL `https://elev8tradingjournal.com/terms/` (Checkout asks people to accept it).
3. **Customer portal.** Settings › Billing › Customer portal: turn it on. Allow cancelling (at end of period), updating payment methods, invoice history, and switching between the four prices.
4. **Webhook.** Developers › Webhooks › Add endpoint:
   - URL `https://jkxcoebilwcqeeziqhwn.supabase.co/functions/v1/stripe-webhook`
   - Events: `checkout.session.completed`, `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted`
   - Copy its signing secret (`whsec_...`).
5. **Secrets.** Supabase › Edge Functions › Secrets (never in this repo):

   | Name | Value |
   | --- | --- |
   | `STRIPE_SECRET_KEY` | Stripe › Developers › API keys › Secret key (`sk_test_...`) |
   | `STRIPE_WEBHOOK_SECRET` | from step 4 |
   | `STRIPE_PRICE_PRO_MONTH`, `STRIPE_PRICE_PRO_YEAR`, `STRIPE_PRICE_ELITE_MONTH`, `STRIPE_PRICE_ELITE_YEAR` | from step 1 |
   | `APP_URL` | `https://elev8tradingjournal.com` |
   | `STRIPE_AUTOMATIC_TAX` | `true` only once Stripe Tax is set up; leave it out otherwise |

6. **Deploy** (from the repo root, logged in with `npx supabase login`):

   ```
   npx supabase functions deploy billing-checkout billing-portal --project-ref jkxcoebilwcqeeziqhwn
   npx supabase functions deploy stripe-webhook --no-verify-jwt --project-ref jkxcoebilwcqeeziqhwn
   ```

7. **Database.** Supabase › SQL Editor: run `site/billing-setup.sql`. Safe to re-run.
8. **Test.** In the SQL Editor:

   ```sql
   update public.app_config set value = 'you@example.com' where key = 'billing_testers';
   ```

   Sign in as that email: Settings › Plan shows the plans. Pay with card `4242 4242 4242 4242`, any future date, any CVC. Then try `4000 0000 0000 0341` (payment fails on renewal) and cancelling in Manage billing. Stripe › Developers › Webhooks shows each delivery; all should be 200.

## Launch

1. Repeat steps 1–5 in **live mode** (new price IDs, live secret key, new webhook and secret). No redeploy needed: the functions read secrets on each call.
2. `select public.launch_paid_plans();` in the SQL Editor. Everyone signed up before this moment becomes a founding member.
3. Update the homepage pricing from "Launching soon" to live.

`select public.pause_paid_plans();` turns plans off again (everyone gets full access) without losing any billing data.
