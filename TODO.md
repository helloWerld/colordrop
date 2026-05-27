# ColorDrop — go-live checklist

**Branch:** `dev` (work in progress; many launch-related changes are **not yet committed**).  
**Detailed runbook:** [`src/lib/production-go-live.md`](src/lib/production-go-live.md) · **Env template:** [`.env.example`](.env.example) · **Lulu:** [`docs/lulu-integration.md`](docs/lulu-integration.md) · **Email ops:** [`docs/fulfillment-runbook.md`](docs/fulfillment-runbook.md) (Resend section)

Use this file for **what you still need to do**. Code-complete items are marked `[x]` so you can focus on deploy, dashboards, DNS, and verification.

---

## 0. Ship the codebase first

- [ ] **Commit and merge `dev` → production branch** (main/production): conversion batches, Gemini+FLUX conversion, Lulu webhook fixes, production-env warnings, and related UI/API changes.
- [ ] **Run migrations on production Supabase** (pooler `DATABASE_URL`): all files in `supabase/migrations/`, including **`014_conversion_batches.sql`** if not already applied.
- [ ] **Create storage buckets** on production if missing: `originals`, `outlines`, `covers`, `pdfs` (Dashboard or `npm run storage:create-buckets` with prod credentials).
- [ ] **Deploy** to Vercel (or host) with `NODE_ENV=production` and production env vars set (see sections below).
- [ ] **Smoke build locally** before deploy: `npm run build` · `npm test`

---

## 1. Hosting, domain, and environment variables

Set these in **Vercel → Project → Settings → Environment Variables** (Production). Do not commit secrets.

| Variable | Production value / notes |
|----------|-------------------------|
| `NEXT_PUBLIC_APP_URL` | Canonical origin, e.g. `https://colordrop.ai` (no trailing path) |
| `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` | `pk_live_…` |
| `CLERK_SECRET_KEY` | `sk_live_…` |
| `NEXT_PUBLIC_SUPABASE_URL` | Production project URL |
| `SUPABASE_SERVICE_ROLE_KEY` | Production service role |
| `STRIPE_SECRET_KEY` | `sk_live_…` |
| `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY` | `pk_live_…` |
| `STRIPE_WEBHOOK_SECRET` | Live webhook signing secret (`whsec_…`) |
| `STRIPE_USE_SANDBOX` | **Unset** or `false` |
| `LULU_CLIENT_KEY` / `LULU_CLIENT_SECRET` | Production keys from [developers.lulu.com](https://developers.lulu.com/) |
| `LULU_API_BASE_URL` | `https://api.lulu.com` |
| `LULU_USE_SANDBOX` | **Unset** or `false` |
| `LULU_WEBHOOK_SECRET` | **Same as Lulu API client secret** (HMAC key for `Lulu-HMAC-SHA256`) |
| `LULU_CONTACT_EMAIL` | e.g. `orders@colordrop.ai` |
| `GEMINI_API_KEY` | Production key |
| `REPLICATE_API_TOKEN` | Required if `IMAGE_CONVERSION_PROVIDER=auto` (default) |
| `RESEND_API_KEY` | Production Resend key |
| `RESEND_FROM_EMAIL` | Verified sender, e.g. `ColorDrop <orders@colordrop.ai>` |
| `OPS_ALERT_EMAIL` | Monitored inbox, e.g. `hello@colordrop.ai` |
| `NEXT_PUBLIC_SUPPORT_EMAIL` | e.g. `hello@colordrop.ai` |
| `CRON_SECRET` | Long random secret; used by cleanup cron |
| `ADMIN_EMAIL_ALLOWLIST` | Comma-separated admin emails |
| `BOOK_MARKUP_PERCENT` / `SHIPPING_MARKUP_PERCENT` | Confirm pricing (default `50` each); restart after change |

**Outside codebase — DNS & Vercel**

- [ ] Point **colordrop.ai** (and **www** if used) to Vercel per Vercel’s DNS instructions.
- [ ] Set production domain in Vercel project; confirm HTTPS.
- [ ] After deploy, confirm **`GET https://colordrop.ai/api/health`** returns **200** with `"ok": true` and no unexpected `warnings` (restart dev server locally if route 404s after pulling — route exists at `src/app/api/health/route.ts`).

---

## 2. Supabase (production project)

**Outside codebase**

- [ ] Use a **dedicated production** Supabase project (not the dev DB unless intentional).
- [ ] **Backups:** Dashboard → Database → Backups — confirm daily backups; consider PITR on Pro ([`docs/supabase-ops.md`](docs/supabase-ops.md)).
- [ ] **Optional:** Test restore to a staging project before launch.
- [ ] Verify **RLS/policies** and that `SUPABASE_SERVICE_ROLE_KEY` is never exposed client-side ([`docs/supabase-ops.md`](docs/supabase-ops.md) checklist).

**In repo (already implemented)**

- [x] Migrations through `013_pod_package_id_dotted.sql` (dotted Lulu SKUs).
- [ ] Apply **`014_conversion_batches.sql`** on production when you ship batch conversion.

---

## 3. Clerk (authentication)

**Outside codebase**

- [ ] Production Clerk instance with **live** keys (`pk_live_` / `sk_live_`).
- [ ] **Allowed origins / redirect URLs:** `https://colordrop.ai` (and `www` if used).
- [ ] Enable sign-in methods per product: **email**, **Google**, **Facebook** (PRD).
- [ ] Set **`ADMIN_EMAIL_ALLOWLIST`** in production to your admin email(s).

---

## 4. Stripe (live payments & tax)

**Outside codebase**

- [ ] Stripe Dashboard → **Live** mode.
- [ ] Create **live** webhook: `https://colordrop.ai/api/webhooks/stripe`  
  - Subscribe at minimum: **`checkout.session.completed`** (only event handled in `src/app/api/webhooks/stripe/route.ts`).
- [ ] Copy webhook signing secret → **`STRIPE_WEBHOOK_SECRET`** (must match live endpoint, not test CLI secret).
- [ ] **Stripe Tax:** Enable and configure for **US + CA** (required before launch — checkout uses `automatic_tax` when `NODE_ENV=production`).
- [ ] Confirm **Stripe Customer Portal** stays **disabled / not linked** for v1 (PRD).
- [ ] Optional: Enable **Stripe Radar**; monitor disputes after launch ([`TODO.md` decisions in PRD](PRD.md)).

**In repo**

- [x] Checkout, webhooks, fulfillment enqueue, duplicate-checkout guard, failure refunds.
- [x] Production env checks warn on test keys (`sk_test_` / `pk_test_`).

---

## 5. Lulu (print & fulfillment)

**In repo (on `dev` — ship before relying on production)**

- [x] Production/sandbox switching (`LULU_USE_SANDBOX`, credential diagnostics).
- [x] Dotted `pod_package_id` SKUs; cost API; print jobs with signed PDF URLs; fulfillment retries.
- [x] Webhook handler: `Lulu-HMAC-SHA256`, `{ topic, data }` wrapper, `line_item_statuses` tracking ([`src/app/api/webhooks/lulu/route.ts`](src/app/api/webhooks/lulu/route.ts)).
- [x] `/api/health` warns if `LULU_USE_SANDBOX=true` in production.

**Outside codebase — required before taking real book orders**

- [ ] **Lulu production account** at [developers.lulu.com](https://developers.lulu.com/) — separate from sandbox ([developers.sandbox.lulu.com](https://developers.sandbox.lulu.com/)).
- [ ] **Saved payment method** on the **production** Lulu API account (Lulu charges print + shipping per job; see Lulu getting-started guide).
- [ ] Set production **`LULU_CLIENT_KEY`**, **`LULU_CLIENT_SECRET`**, **`LULU_API_BASE_URL=https://api.lulu.com`**.
- [ ] **`LULU_USE_SANDBOX=false`** (or unset) on production; do not leave sandbox keys as the effective mode.
- [ ] Register webhook in **production** Lulu dashboard:  
  - URL: `https://colordrop.ai/api/webhooks/lulu`  
  - Topic: **`PRINT_JOB_STATUS_CHANGED`**  
  - Confirm webhook **`is_active`** after any failed deliveries (Lulu deactivates after 5 failures).
- [ ] Set **`LULU_WEBHOOK_SECRET`** = production **API client secret** (used to verify `Lulu-HMAC-SHA256` on raw body).
- [ ] **Verify webhook end-to-end:** Use Lulu’s webhook test tool or a sandbox→prod test job; confirm order `lulu_status` / tracking updates and shipping email fires on **SHIPPED**.
- [ ] Optional but recommended: **proof print** in production Lulu for one trim/binding you sell; confirm PDFs normalize (see [`docs/lulu-integration.md`](docs/lulu-integration.md) SKU checklist).

---

## 6. Image conversion (Gemini + FLUX)

**Outside codebase**

- [ ] **Google AI Studio:** Production **`GEMINI_API_KEY`**.
- [ ] **Replicate:** Production **`REPLICATE_API_TOKEN`** (required for default `IMAGE_CONVERSION_PROVIDER=auto`).
- [ ] Confirm quotas/billing on both providers for launch traffic.

**In repo**

- [x] Gemini primary, FLUX fallback via Replicate; OpenAI path removed.
- [x] Conversion batches API + UI (requires migration `014` on prod).

---

## 7. Resend & transactional email

**Outside codebase — DNS & Resend dashboard** ([`docs/fulfillment-runbook.md`](docs/fulfillment-runbook.md))

- [ ] Resend: production API key → **`RESEND_API_KEY`**.
- [ ] Add and verify sending domain **`colordrop.ai`** (or subdomain): SPF, DKIM, DMARC at DNS provider.
- [ ] Wait until Resend shows domain **Verified**.
- [ ] Set **`RESEND_FROM_EMAIL`**, **`OPS_ALERT_EMAIL`**, **`LULU_CONTACT_EMAIL`** on production host.

**Manual verification (staging or production with care)**

- [ ] **Order confirmation** after checkout (Stripe webhook → Resend).
- [ ] **Shipping notification** when Lulu marks order shipped (Lulu webhook).
- [ ] **Fulfillment failure / refund** email on terminal failure path.
- [ ] **Ops alert** on reconciliation / critical webhook failures (simulate if needed).
- [ ] Spot-check spam folder and From/Reply expectations.

- [ ] **(Optional, post-v1)** Resend webhooks for bounces/complaints.

---

## 8. Cron (original image cleanup)

**In repo**

- [x] `GET /api/cron/cleanup-originals` requires `Authorization: Bearer <CRON_SECRET>` in production.
- [x] Policy: 180 days after fulfillment ([`docs/retention-policy.md`](docs/retention-policy.md)).

**Outside codebase**

- [ ] Set **`CRON_SECRET`** on production.
- [ ] Schedule **daily** job on Vercel Cron (or external scheduler) — **no `vercel.json` in repo**; configure in Vercel dashboard:
  - `GET https://colordrop.ai/api/cron/cleanup-originals`
  - Header: `Authorization: Bearer <CRON_SECRET>`
- [ ] Confirm first run succeeds (check logs / storage object counts).

---

## 9. Legal, support, and policy alignment

**Outside codebase / business**

- [ ] Confirm **Terms**, **Privacy**, **FAQ** copy matches live policy (no refunds for buyer’s remorse; technical auto-refund path; US/CA shipping only).
- [ ] **Open question — retention:** Stakeholder “~6 months” vs code **180 days** post-fulfillment for originals — align Privacy §4 and [`docs/retention-policy.md`](docs/retention-policy.md) with counsel.
- [ ] **Open question — Lulu defects:** Decide whether manufacturing defects get Lulu reprint vs “no replacements” wording in Terms.
- [ ] **GDPR/DSAR:** Manual process via **hello@colordrop.ai** (no export portal v1).

**In repo**

- [x] Marketing legal pages: `/privacy`, `/terms`, `/cookies`, `/faq`.
- [x] Upload rights checkbox on conversion flow (per PRD).

---

## 10. Go-live verification (production)

Run after deploy and env configuration:

- [ ] **`GET /api/health`** → 200, `"ok": true`, empty or acceptable `warnings`.
- [ ] Sign up / sign in (Clerk) on production domain.
- [ ] Convert an image (Gemini; confirm FLUX if you force a Gemini failure in staging).
- [ ] Create book → checkout with **live** Stripe (small real charge or controlled test) → order row + fulfillment + Lulu job (or intentional sandbox-only staging deploy first).
- [ ] Stripe Dashboard: webhook deliveries succeeding.
- [ ] Lulu Dashboard: print job created; webhook submissions succeeding.
- [ ] Admin (`/admin`): allowlisted email can view orders, economics, conversion logs.
- [ ] Confirm **no** Stripe test-mode or Lulu sandbox banners on production UI.
- [ ] Vercel Analytics receiving traffic (expected via `@vercel/analytics`).

---

## 11. Post-launch monitoring

- [ ] Monitor Stripe + Lulu dashboards for failed webhooks/API errors.
- [ ] Monitor **`OPS_ALERT_EMAIL`** and **hello@colordrop.ai** for fulfillment failures.
- [ ] Review admin **economics** view — validate `BOOK_MARKUP_PERCENT` / `SHIPPING_MARKUP_PERCENT` against real Lulu costs.
- [ ] Keep sandbox keys only on preview/staging; never mix test webhook secrets with live endpoints.

---

## Quick reference: code already done (no action unless deploying)

| Area | Status |
|------|--------|
| Book checkout, Stripe Tax (prod), order snapshot at payment | Done |
| Lulu pricing, print job, retries, signed PDFs | Done |
| Lulu webhook signature + payload shape | Done on `dev` |
| Fulfillment failure → retry → Stripe refund + emails | Done |
| Cron cleanup route + auth | Done |
| `/api/health` + `checkProductionEnv` warnings | Done |
| Admin dashboard (orders, economics, conversions, logs) | Done |
| Gemini + FLUX conversion; batch conversion feature | Done on `dev` (needs migration 014 on prod) |
| US/CA shipping only | Done |

---

*Last updated for `dev` branch go-live planning. Prune or check off items as you complete them.*
