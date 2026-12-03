# GI Tracker roadmap: everything CrispStats has, and more

Goal: GI Tracker does everything [CrispStats](https://crispstats.com) does and keeps what it already does better
for India. That means Razorpay and Dodo built in, net revenue after fees, Indian traffic sources, and payment
matching by phone. It also stays self-hostable, which CrispStats says it never will be.

CrispStats' features, from its features page, docs and pricing (December 2026): Realtime, AI traffic, Live
globe, Visitor journeys, Revenue attribution (15 providers), Funnels and goals, Events, Retention, Web vitals,
Error tracking, Uptime with a status page, Ask AI with an MCP server, Public dashboards and embeddable widgets,
Alerts and weekly/monthly reports, REST API and CSV export, mobile SDKs, and a cookieless privacy model.

## Where GI Tracker stands today

| Area | CrispStats | GI Tracker now | Gap |
|---|---|---|---|
| Overview: visitors and revenue chart, sources, pages, places, devices, filters | ✅ | ✅ | none |
| Multiple websites, subdomains in one site | ✅ | ✅ | none |
| Realtime feed and live globe | ✅ (globe has a day/night line) | ✅ | day/night line (small) |
| Visitor profiles and journeys | ✅ | ✅ | none |
| Funnels and goals | ✅ | ✅ | none |
| AI traffic: assistants as a source, AI crawlers | ✅ own page | ✅ (as a channel, plus a crawler panel) | a dedicated AI page with revenue per assistant (small) |
| Public dashboards | ✅ plus embeddable widgets | ✅ | widgets (small) |
| Revenue attribution | 15 providers | Razorpay, Dodo, server API | more providers (Phase E) |
| Net revenue after fees, currency conversion, phone matching | ❌ | ✅ | GI is ahead |
| Events explorer (custom events with property breakdowns) | ✅ | goals only | Phase A |
| Retention cohorts | ✅ | ❌ | Phase A |
| Scroll depth, time per page, file downloads, 404s, hash routing | ✅ | session time and outbound links only | Phase A |
| Web vitals (LCP, INP, CLS at the 75th percentile) | ✅ | ❌ | Phase B |
| JavaScript error tracking | ✅ | ❌ | Phase B |
| Uptime monitors and a public status page | ✅ | ❌ | Phase B |
| Alerts (spikes, downtime, errors, payments) to email, Slack, Discord, Telegram, webhook | ✅ | ❌ | Phase C |
| Weekly and monthly email reports | ✅ | ❌ | Phase C |
| REST API with keys, CSV export | ✅ | write-only server API | Phase D |
| Ask AI and MCP server | ✅ | ❌ | Phase D |
| Mobile SDKs (iOS, Android, React Native, Flutter), App Store and Play revenue | ✅ | ✅ | none |
| Cookieless mode (daily-rotating hashed id, salts deleted) | ✅ default | ✅ per-site option (the cookie stays the default for multi-day revenue attribution) | none |
| Payment emails hashed and masked | ✅ | ✅ per-site option | none |
| Import history from another tool | Plausible export | ✅ Plausible export and GA4 exploration CSVs | none |
| Teams, seats, roles | ✅ | ✅ owner, admins and viewers (per-site), invited by email | none |
| Plans, trial, usage limits, billing, marketing site, docs | ✅ (a paid SaaS) | ❌ (self-hosted) | Phase H, only if you sell GI Tracker |

## Plan

Each phase ships on its own with tests, the same way as so far (unit tests, end-to-end checks, a Chrome check),
and deploys to Render on push. Estimates are working days for the build, with tests.

### Phase A: measure more ✅ shipped
- Tracker modules, each switchable with a `data-` attribute:
  - scroll depth and time on each page
  - file downloads (auto event "File download") and 404 pages (auto event "404")
  - hash-based routing (`data-hash`), manual pageviews (`data-manual`), `data-exclude` paths
  - Do Not Track (`data-dnt`), keeping chosen query parameters (`data-keep-params`), `data-debug`
- A documented queue stub, so calls made before the script loads aren't lost, and an npm package (`gi-tracker`).
- `gitracker('revenue', 49900, 'INR')` for providers without a webhook. These payments are marked unverified,
  because a browser can send anything.
- Events page: every custom event with counts, unique visitors, revenue, and a breakdown by each property.
- Retention cohorts: weekly or monthly, by first-visit source.
- Engagement columns on the Pages panel (time on page, scroll depth).
- An AI traffic page: visitors and revenue per assistant (ChatGPT, Perplexity, Claude, Gemini, Copilot), next to
  the crawler panel.
- CSV export of every panel.

### Phase B: site health ✅ shipped
- Web vitals: the tracker reports LCP, INP and CLS (using `PerformanceObserver`, no library) from a sample of
  visits. The dashboard shows the 75th percentile with good / needs-improvement / poor shares, by page and device.
- Error tracking: `window.onerror` and unhandled rejections, grouped by message and stack. Each group shows count,
  pages, browsers, first and last seen, and a trend chart. Mark as resolved; it reopens if the error comes back.
- Uptime: HTTP monitors (URL, interval of 1 to 5 minutes, expected status and keyword, timeout) checked from the
  GI Tracker server, with incidents, response-time charts and an uptime % per day. A public status page per site at
  `/status/<site>`, also embeddable.
- Retention for the new tables (vitals and errors 90 days by default), so Postgres stays small.

### Phase C: alerts and reports ✅ shipped
- Alert rules per site:
  - traffic spike or drop against the usual for that hour
  - site down or back up
  - a new error group
  - a payment received, with its source
  - a refund
  - Razorpay or Dodo webhooks failing
- Channels: email, Slack, Discord, Telegram and a signed webhook. Every rule has a "send test" button and a
  cooldown, so one incident sends one message.
- Weekly and monthly email reports: visitors, revenue, top sources and pages, the best campaign, and changes
  against the previous period.
- Email needs a sending service. Recommendation: Resend (simple API, free tier) via `RESEND_API_KEY`. Plain SMTP
  works as an alternative.

### Phase D: API, MCP and Ask AI ✅ shipped
- API keys per site with scopes (read stats, read visitors, write payments), shown once and stored hashed.
- A read REST API, mirroring CrispStats':
  - totals and charts: `/api/v1/stats`, `/timeseries`, `/breakdown/{dimension}`
  - money and outcomes: `/revenue`, `/payments`, `/goals`, `/events`, `/funnels`, `/retention`
  - health: `/vitals`, `/errors`, `/uptime`
  - audience: `/ai-traffic`, `/visitors`

  Each endpoint has the same filters as the dashboard.
- An MCP server at `/api/mcp` (Streamable HTTP, API-key auth). It exposes the same read tools, so Claude, Cursor
  or any MCP client can ask about your numbers.
- Ask AI in the dashboard: a chat box where you ask in plain language. The model answers by calling GI Tracker's
  own read-only stats tools (overview, breakdown, funnels, revenue, retention, compare periods) and replies with
  numbers and a small chart.
  - **Model:** Claude Opus 5.5 (`claude-opus-5-5`), at effort `low` or `medium` for quick answers.
    Claude Sonnet 5.5 (`claude-sonnet-5-5`, about half the price) or Claude Haiku 5.5 (`claude-haiku-5-5`, the
    cheapest) are options if you'd rather trade quality for cost. Your call.
  - **Who runs the tool-calling loop:** Anthropic's Managed Agents can host it (GI Tracker answers the tool calls
    from its own database). Or GI Tracker runs the loop itself with the Anthropic TypeScript SDK's tool runner
    (`betaZodTool` tools, strict schemas). The second keeps everything inside your own deployment, which suits a
    self-hosted product.
  - **Cost control:** the tool definitions and system prompt are fixed and placed first with prompt caching, so
    repeat questions pay mostly cached-input prices. A monthly question limit per site.
  - **Safety:** tools are read-only and limited to the site being viewed. Refusals fall back automatically.
  - Needs `ANTHROPIC_API_KEY` in the Render settings. Ask AI stays hidden without it.

### Phase E: revenue from every provider ✅ shipped (12 providers)
All providers share one internal payment format, so each new one is a webhook adapter plus a settings tab.
Suggested order, India first:
1. **Google Play** (via RevenueCat or the Play Developer API). Gen-Z IITian's Android app sells through Google
   Play billing.
2. **Cashfree, PayU, PhonePe PG**: the other big Indian gateways.
3. **Stripe**: the most common for international SaaS.
4. **Lemon Squeezy, Paddle, Polar, Creem, Gumroad, Whop, Freemius**: merchant-of-record and creator platforms.
5. **Shopify, WooCommerce**: stores.
6. **RevenueCat, Superwall, App Store Connect**: app subscriptions.

Shipped: Stripe, Cashfree, PhonePe, PayU, Lemon Squeezy, Paddle, Polar, Creem, Gumroad, Shopify, WooCommerce and
RevenueCat (which covers Google Play and the App Store). Not yet: Whop, Freemius, Superwall, and direct Google Play /
App Store Server Notifications (they need service-account API calls to read prices; RevenueCat covers both today).

### Phase F: mobile apps ✅ shipped
- SDKs as a single source file each, like CrispStats: Android (Kotlin), iOS (Swift), React Native, Flutter.
- Each SDK sends screen views, events, identify and revenue, with an offline queue and opt-out.
- The id is a random install id, with no advertising id.
- App and website share one site: one visitor across web and app after `identify`.
- Start with Android for the Gen-Z IITian app.

Shipped in [sdk/](sdk/README.md): all four SDKs, App Store and Play revenue through RevenueCat (Phase E), and the
Play install referrer. Not yet: merging an app visitor and a web visitor into one profile after `identify` (they
share the user id, email and phone, which is what payment matching uses).

### Phase G: privacy options and imports ✅ shipped
- **Cookieless mode** per site: the id is a hash of a daily salt, the site, IP and browser. Salts are deleted 35
  minutes after their day ends, so past days can't be recomputed. Nothing is stored in the browser. Revenue still
  matches within the day, and across days through notes, `identify`, email or phone. The trade-off is shown in
  Settings: payments made on a later day without notes may not be credited to the first visit. The first-party
  cookie stays the default, because it's what makes "saw a reel, paid two weeks later" work.
- Optional hashing and masking of buyer emails and phones (`p***@g***.com`), still matchable by hash.
- Data retention setting per site.
- Imports: a Plausible CSV export, and a Google Analytics 4 export.
- A privacy page and data processing agreement template for your own sites' policies (needed under India's DPDP
  Act).

Shipped: cookieless mode (`data-cookieless` in the script tag, enforced on the server too), masked emails and phones,
retention of 3 months to 5 years, Plausible and GA4 imports (Settings → Import history), and templates in
[docs/privacy-policy.md](docs/privacy-policy.md) and [docs/dpa.md](docs/dpa.md). GA4 is imported from CSV downloads
of Free-form explorations, not by signing in to Google.

### Phase H: sell GI Tracker as a product (3 to 4+ weeks, only if you want to)
- Accounts with sign-up (email + Google), teams with roles (owner, admin, viewer) and invites.
- Plans with event quotas, a 14-day trial, a usage meter, and pausing collection over quota. Billing through
  Razorpay Subscriptions (and Dodo for international), with GST invoices.
- Marketing site, docs, comparison pages, changelog, legal pages, status page for GI Tracker itself.

Shipped (decided 2026-12-03: teams only, for your own sites): the owner invites admins and viewers from Settings →
Team, viewers limited to chosen websites. Not built, on purpose: public sign-up, plans, trial, quotas and billing.
They're only needed to sell GI Tracker, and need prices and a Razorpay test account first.

## Infrastructure notes
- **Background jobs:** uptime checks, alert evaluation, email reports and retention cleanup run inside the app.
  If Render ever runs more than one instance, a Postgres advisory lock keeps each job running once.
- **Database:** Postgres stays fine at this scale. Web vitals and errors add rows, so they get their own
  retention. ClickHouse remains the option for very high traffic.
- **Plan size:** Render 0.5c-512mb is enough through Phase D. Uptime checks and Ask AI are light. Revisit with
  Render's metrics after Phase B.

## Decisions needed before starting
1. **Your own sites, or a product to sell like CrispStats?** This decides whether Phase H (accounts, teams,
   billing) happens and when.
2. **Order:** recommended A → B → C → D, with Google Play revenue and the Android SDK pulled forward if the Gen-Z
   IITian app matters now.
3. **Email service** for alerts and reports: Resend (recommended) or SMTP.
4. **Ask AI:** OK to use the Anthropic API (needs an API key, paid per question)? Which model? Hosted loop
   (Managed Agents) or inside GI Tracker?
5. **Cookieless mode:** keep the first-party cookie as the default (recommended for revenue attribution), with
   cookieless as an option?
