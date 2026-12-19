# ELEV8 project notes

## Videos, social posts and marketing
- Every promo video and social post must say ELEV8 is **for education only, not financial advice**, and that it is **not affiliated with any prop firm**. ELEV8 is a Vantage introducing partner, so don't say "not affiliated with any broker" where Vantage is mentioned; disclose the partnership instead.
- No pricing in promos; use "Start now".
- Journal plans: one Journal plan with every feature (EUR 19.99/mo or 199/yr), and Journal + Premium Discord (EUR 62.99/mo). Premium Discord alone is EUR 49.99/mo (launch price, normally 99.99) on Whop. No free plan: every account starts with a 7-day free trial (no card); after it, unpaid accounts are read-only (they can still see and export their trades). Shown in the homepage pricing section and on elev8trading.app. Paid plans are built (Whop; set up in the Whop sandbox first) but switched off ("Launching soon"); until launch, every feature stays free. Accounts made before launch are founding members and stay free for good. Setup and launch steps: `supabase/README.md`; database side: `site/billing-setup.sql`.
- Keep the ELEV8 colours and the Outfit font.

## Repo
- App source: `index.html`. Homepage: `site/home/`. Legal: `site/legal/`. `python3 site/build.py` builds into `docs/`, which GitHub Pages serves. (Ready for Cloudflare Pages if hosting ever moves: output folder `docs`, no build command; `docs/_headers` sets response headers there.)
- Never put API keys or the Supabase service key in the app or the repo.
