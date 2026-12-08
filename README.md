# MovieDetect backend

GML Prod1

Node.js 24 API service for accounts, title search and feedback, regional viewing options, playback entitlements, and billing. The frontend serves the public UI. This repository contains no user database or credentials.

## Run and deploy

Run npm start. The default port is 4100. Copy .env.example to .env for local development. Without provider credentials the service uses the bundled catalog and test billing.

On Render, create a Node 24 web service using npm start and health check path /api/health. Mount a persistent disk, and set MOVIEDETECT_DATABASE=/var/data/moviedetect.db for that mount. Run one backend instance with SQLite, or migrate to a shared database before adding replicas. Set MOVIEDETECT_BASE_URL to the public frontend HTTPS origin for recovery and Stripe redirects.

Configure the same random MOVIEDETECT_PROXY_TOKEN on the frontend and backend. Health and the Stripe webhook remain reachable without that secret. The webhook validates its own signature. For restricted streaming regions, configure an ingress that overwrites the country header and set MOVIEDETECT_REGION_HEADER=x-moviedetect-region. Paid streams also require provider-side access controls such as short-lived authorized URLs.

## Production providers

| Capability | Configuration or dependency | State |
| --- | --- | --- |
| AI ranking and uploaded dialogue transcription | OpenAI API key OPENAI_API_KEY | Implemented for the bundled catalog. |
| Regional viewing listings | TMDB API Read Access Token MOVIEDETECT_TMDB_TOKEN | Implemented for mapped titles via TMDB/JustWatch. Full catalog ingestion is separate work. |
| Recovery and support email | RESEND_API_KEY, verified MOVIEDETECT_FROM_EMAIL, optional MOVIEDETECT_SUPPORT_EMAIL | Implemented. |
| Hosted checkout and installments | STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET, merchant approvals and approved prices | Implemented. Register /api/billing/webhook for checkout completion and asynchronous payment success. Future installments are paid individually. |
| Movie and live playback | MOVIEDETECT_STREAMS_FILE, licensed HLS/MP4 feeds or official viewing links, territory and replay rights | Manifest and access checks implemented. Licensed sources and protected stream delivery require provider access. |
| Soundtrack recognition | ACRCloud or comparable recognition provider and database | Adapter still needed. Current audio mode transcribes spoken dialogue. |
| Broad screenshot, clip and cast identification | Vision/video recognition, licensed reference media and inference infrastructure | The included local index covers known posters and sample frames. Broad recognition and face matching still need development. |
| Event notification delivery | Push or email provider and scheduler | Library can save reminders. Delivery is not implemented. |

See streams.example.json for the stream manifest shape. Multicurrency display, payment method availability, and licensing eligibility cover separate market decisions.

## Launch checks

- Confirm /api/health and the frontend /healthz endpoint are healthy.
- Verify login, viewing progress, and a restart using persistent storage.
- Complete Stripe test checkout and validate signed payment webhooks before switching to live credentials.
- Verify approved providers, playback rights, actual streams, and checkout in each enabled market.
- Verify recovery email through the configured sender and catalog availability through TMDB.
- Confirm commercial rights to artwork, asset delivery, and all launch content.

The backend Render Blueprint uses the Starter service plan and a 1 GB persistent disk. Review the recurring service and disk costs in Render before provisioning.

### Supabase PostgreSQL

Apply `postgres.sql` once to the target Supabase project. It creates an empty, private
`moviedetect` schema for the existing application-managed accounts and billing.
Use the **Session pooler** connection string from Supabase Connect as the
`DATABASE_URL` secret on the Render backend. Use a URL-encoded database password.
The backend uses verified TLS and switches to PostgreSQL when this variable is set.
SQLite remains the local default when the variable is absent.

Existing Supabase deployments also need `migrations/profile-and-payment-history.sql`.
It adds private profile, email-verification, and payment-date tables for the
backend role. Set the Resend sender and API key to enable verification email.
Live Stripe receipts are available after the backend records a confirmed payment.

Apply `migrations/membership-pause-and-stripe-customer.sql` on Supabase before
deploying the pause and hosted card setup endpoints. Stripe Checkout setup mode
collects card details without an immediate payment. Monthly passes retain their
original 30-day window while paused.

Use `MOVIEDETECT_SUPPORT_EMAIL` and `MOVIEDETECT_SUPPORT_PHONE` for the public support contacts. Supply the phone in international format.

Optional support links are configured through `MOVIEDETECT_SUPPORT_WHATSAPP`,
`MOVIEDETECT_SUPPORT_INSTAGRAM`, `MOVIEDETECT_SUPPORT_FACEBOOK`, and
`MOVIEDETECT_SUPPORT_X`. Use the business's official HTTPS links.

### Stripe sandbox

Set `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET` on the backend. Register
`/api/billing/webhook` on its public HTTPS origin for
`checkout.session.completed` and `checkout.session.async_payment_succeeded`.
Use the webhook signing secret from that endpoint. MovieDetect redirects to
hosted Checkout and does not require a publishable key for this integration.
Stripe test-mode orders do not grant real premium playback.

MovieDetect's existing membership products are prepaid passes. Checkout uses
payment mode, and each installment is initiated by the customer. Introducing
auto-renewal would require an opt-in Stripe Billing subscription flow with
recurring Prices, an explicit renewal policy, and separate subscription and
invoice webhook handlers.

Set `MOVIEDETECT_WATCHMODE_KEY` on the backend to enable regional provider links for mapped titles. TMDB/JustWatch listings remain available independently.

For licensed MP4 and HLS assets, add subtitle or caption tracks to the stream
configuration with a language tag, label, and HTTPS WebVTT URL. The media and
caption host must allow the frontend origin via CORS. For HLS feeds, subtitle
tracks can also be carried by the manifest. Embedded YouTube films use the
captions supplied by the publisher. The included Blender Open Movies use the
official full-film embeds and display source and license credits.


### Live event card previews

Set an optional `previewVideoId` on an event in `MOVIEDETECT_STREAMS_FILE` to the
11-character YouTube ID of an official, embeddable promo or preview. The public
event catalog exposes this preview ID. Full event playback uses the separately
configured stream and account access rules.

### Private full-film QA

Run separate frontend and backend instances with `MOVIEDETECT_RESEARCH_QA=1` and the
same randomly generated `MOVIEDETECT_PROXY_TOKEN`. On the frontend only, set a
separate `MOVIEDETECT_QA_PASSWORD` of at least 16 characters. Invite testers over
HTTPS with the username `tester` and share the password privately. Each tester
then creates a MovieDetect account in the QA database. Use a fresh database and
the QA-specific `BACKEND_URL` and `PUBLIC_ORIGIN`. Enable Stripe test credentials
only if testing billing.

Search for “Nina Paley animated Ramayana jazz” and open **Sita Sings the Blues**
from the results. The backend checks the Internet Archive credit, license and
feature-length file at playback time. Only this QA fixture bypasses the existing
15-minute demo limit when both modes are enabled.

### Playback finder sources

The finder checks the configured stream library first, including scheduled live
events and replays. If no stream is configured for a title, it checks approved
YouTube videos for in-app playback and looks up separate free provider listings
through Watchmode and TMDB in parallel.

Set `MOVIEDETECT_YOUTUBE_API_KEY` and `MOVIEDETECT_APPROVED_YOUTUBE` (a JSON
array) to add a publisher-approved source. Each record carries the catalog
`id`, `videoId`, `channelId`, `fullDurationSeconds`, and `countries` (an
explicit array or `null` for worldwide). For an episode add numeric `season`
and `episode` and use `kind=episode` with those values in the playback API.
Approve each specific full upload before adding it. Video metadata is
rechecked every five minutes. The browsing-country parameter is used for external listings. Embedded players
handle their own playback availability.

For on-demand YouTube discovery, set `MOVIEDETECT_YOUTUBE_DISCOVERY_CHANNEL_IDS`
to up to three comma-separated channel IDs whose complete releases MovieDetect
is approved to embed. Results must match the catalog title, year and runtime,
and pass the same public video and embed checks. Unmatched results
are not playable. The Wikimedia Commons connector currently verifies the
approved **Cosmos Laundromat** release and license.

For quality ranking, the stream configuration may contain multiple records for
the same title ID. Set `qualityHeight` to the verified vertical resolution
of each stream in pixels. Account access checks apply before quality
ranking. YouTube's HD flag is an estimate for ranking purposes. The embedded
player selects playback resolution.

### NexStream embeds

Set `MOVIEDETECT_NEXSTREAM_API_KEY` on the backend to enable the NexStream
movie and episode player. Use a key issued for the frontend domain. The Finder
uses TMDB IDs for movies. TV episodes use provider-issued NexStream embed URLs
configured as a JSON array in `MOVIEDETECT_NEXSTREAM_TV_EMBEDS`. Each entry
contains `id` (MovieDetect catalog ID), `season`, `episode`, and `url`
(an HTTPS URL on `api.codespecters.com` under `/embed/`). An episode without
a mapping can still resolve to an approved full YouTube upload. Regional
episode offers are discovery data and do not become in-app video sources.
The embedded player receives the domain-locked key. MovieDetect no longer
filters in-app playback sources by viewer country. The selected country
still controls catalog discovery and provider listings.

## Firebase for MovieDetect

This integration targets the existing `moviedetectai` Firebase project. Register a
Web app in Project settings and enable Email/Password, Google, and Phone in
Authentication. Add `moviedetect-web.onrender.com` to Authorized domains. Phone
sign-in also requires a supported billing plan and an SMS region policy for the
countries you serve.

Set `MOVIEDETECT_FIREBASE_WEB_CONFIG` on the Render backend to the registered
app's public SDK config as JSON. Set `MOVIEDETECT_FIREBASE_SERVICE_ACCOUNT` as
a server-only secret or configure `GOOGLE_APPLICATION_CREDENTIALS` with a
secret file. The backend principal needs Firebase Authentication read access
for token revocation checks and Firestore document access.

Before turning on Firebase in an existing PostgreSQL deployment, apply the
Firebase identity-link table and role statements from `postgres.sql`. Confirm
which Firestore database and rules are already deployed before updating them.
The supplied `firestore.rules` is for a dedicated MovieDetect database. If
there are other apps using Firestore, preserve their rules and ensure
`moviedetectViewerPreferences` has no overlapping client grants.

Firebase authenticates users and stores linked viewers' language, market,
and currency. MovieDetect keeps the SQL account ID so watchlists, playback
history, support and Stripe records remain attached to the existing account.
Existing viewers can sign in with their MovieDetect password, reopen
`/signin`, and use Firebase with the same verified email to link the two
accounts. Phone-only sign-in currently creates a separate viewer account.

For local development, run the Auth and Firestore emulators with
`npx -y firebase-tools@latest emulators:start --only auth,firestore --project moviedetectai`.
Use the local host values from `firebase.json` for
`FIREBASE_AUTH_EMULATOR_HOST` and `FIRESTORE_EMULATOR_HOST`.

### Streaming Availability

Set `MOVIEDETECT_STREAMING_AVAILABILITY_KEY` for a Movie of the Night API key,
or `MOVIEDETECT_STREAMING_AVAILABILITY_RAPIDAPI_KEY` for a RapidAPI key. MovieDetect
merges regional offers for mapped movie and TV titles into the existing watch
options. Provider deep links are availability information. The Finder continues
to use verified in-app sources for playback.

Hosted full-length sources may be mapped through `MOVIEDETECT_STREAMS_FILE`
or the same JSON in `MOVIEDETECT_STREAMS_JSON`. Include an `episodes` array for
direct TV sources. Each episode entry uses the same fields as a title, plus
numeric `season` and `episode`. The Finder checks the exact episode, territory,
and access plan before offering the source.

Provider pages tested for full in-app playback can be listed in the stream manifest's
`providerPages` array. Each entry takes `id`, `provider`, an HTTPS `url`,
`embedVerified: true`, optional `countries` and `access`, and numeric `season`
and `episode` for TV. These pages open in the MovieDetect viewing panel.

For existing PostgreSQL databases, apply `migrations/playback-agreement.sql` before setting `MOVIEDETECT_REQUIRE_PLAYBACK_AGREEMENT=1`. SQLite creates the agreement table at startup and enables the agreement gate. Full movie and episode requests and checkout require a verified MovieDetect email. When the agreement gate is enabled, full playback also requires an acceptance record for the current agreement version.

The catalog refresh workflow runs every ten minutes on GitHub Actions. Apply
migrations/catalog-index.sql on PostgreSQL, set MOVIEDETECT_CATALOG_INDEX=1
on the backend, and set the same 32+ character MOVIEDETECT_CATALOG_SYNC_TOKEN
as a Render backend environment secret and a GitHub Actions repository secret.
Use **Run workflow** to start the first batch. The index fills gradually by
release month and media type. TMDb limits each discover partition to 500 pages.
Catalog search uses indexed results as they become available and can fall
back to the existing TMDb search. Scheduled runs can be delayed by GitHub.
