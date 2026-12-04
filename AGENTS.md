# Working on Post2Push

## Documentation

Record durable facts and decisions discovered during work in the appropriate
document: user-facing setup, operation, and behavior in
`Server/Post2Push/README.md`; contributor guidance and implementation follow-ups
here. Update existing entries rather than duplicating information across these
files. Clearly distinguish proposed work from agreed decisions and completed work.

## Development constraints

- Keep the application a simple, lightweight Web Push broker with its browser
  client in this repository. Prefer incremental modernization over a framework
  rewrite or new infrastructure without an explicit decision.
- Preserve existing API routes, case-sensitive JSON field names, authentication
  requirements, response shapes, and database compatibility unless a behavior
  change is explicitly agreed.
- Document every API route in an `@openapi` JSDoc block directly above its
  handler (shared components live in `routes/shared.ts`); the reference is
  generated from these at build time. `test/openapi.test.mjs` fails if a documented
  operation does not exist or an implemented route (other than fixed 405/501
  rejections) is undocumented. Keep annotations accurate when behavior changes.
- The OpenAPI `info.version` is the public API contract version (`apiVersion` in
  `scripts/openapi.mjs`, currently `v1`), not the software release. Increment it
  (`v2`, ...) with any agreed breaking API change. The exact software version is
  only exposed to administrators via `GET /manage/version`.
- Write code comments, documentation, and the API reference in English.
- Preserve existing browser registrations and stored tokens during client
  modernization. The `SubscriptionsCookie` JSON array stores the client token
  first, followed by subscription tokens.
- Follow the runtime, configuration, build, and deployment instructions in the
  application README. Do not edit generated JavaScript or `dist` as source.
- TypeScript annotations do not validate incoming JSON or database JSON. Validate
  external inputs at runtime; do not replace validation with casts or `any`.
- Add focused regression tests for changed broker behavior in `test/`, using the
  injectable `createApp` dependencies (fake `Database` and `PushSender`); tests
  need no MySQL server or push service. Tests import compiled modules from
  `dist`, so build before testing.

## Branching and releases

- Do all work on a feature branch created from `master`; merge into `master` via
  pull request. Never commit directly to `master` or `release`.
- Do not add `Co-authored-by` trailers (or similar attribution headers) to commit
  messages.
- Changes reaching `release` deploy to production immediately. Only update
  `release` from `master` when a release is intended.
- Merge `master` -> `release` promotion PRs with **Create a merge commit**,
  never squash or rebase: both branches are long-lived and must retain shared
  ancestry. Feature PRs into `master` may still use squash or rebase unless they
  carry a history repair; merge history-repair PRs with a merge commit too.
- The release history repair incorporates the rebased v2.0.1/v2.0.2 promotion
  commits without changing application files: all four release-only commits
  were verified as patch-equivalent to commits already on `master`.

## Backend conventions

- Management routes and assets are mounted outside the public directory and
  before public CORS middleware. All management operations except OIDC login
  and callback require the same administrator guard. Agreed decision: channel
  push and subscription secrets are revealed to administrators only by the
  dedicated per-channel `credentials` operation on explicit request. Do not
  add tokens or secrets to other management projections (lists, memberships,
  logs); client and subscription tokens stay unexposed.
- Count channel pushes after dispatch settles. Keep aggregate counts, title-only
  history, and cumulative exporter counters independently gated; never pass
  a whole payload or receiver record into telemetry. A failed telemetry write
  must not invite a sender to retry an already-dispatched push.

- Strict TypeScript (`tsconfig.json`): no `any`, no non-null assertions to
  silence diagnostics; request bodies are `unknown` until validated with the
  helpers in `http/validation.ts`.
- Route handlers are wrapped in `asyncHandler` and report client errors by
  throwing `HttpError`; `http/errors.ts` turns errors into JSON responses and
  never exposes database error details.
- Database access goes through `Database.query`, which uses the pool per query.
  Handlers never hold connections. Multi-statement transactions would need an
  explicit, released connection.
- Compare secrets with `secretsEqual`; generate tokens with `generateToken`.
- Database column lengths (`Database/init.sql`) bound token and input lengths.
  `init.sql` must stay idempotent and non-destructive (`CREATE TABLE IF NOT
  EXISTS`, `INSERT IGNORE`); schema changes for existing installations need a
  separate migration script named `Database/NNNN-migrate-<topic>.sql`, numbered
  with the next four-digit sequence number (scripts are applied in order).
- Activity timestamps drive the purge endpoint (`DELETE /`), so writes must keep
  them current: `channel.last_push_timestamp` is set on every authorized push;
  `client.modification_timestamp` means *last activity* and is set explicitly on
  client updates and for clients whose push was accepted. Set timestamps
  explicitly: MySQL's `ON UPDATE CURRENT_TIMESTAMP` does not fire when an
  `UPDATE` leaves the row's values unchanged. Browser clients only contact the
  server on user interaction, so accepted pushes are the only activity signal for
  passive subscribers.
- The authorized purge removes channels inactive for 365 days; if a channel has
  never been pushed to, its creation time is the activity baseline. `TestChannel`
  is exempt.
- Client registration and update validate the `DeliveryDetails` keys
  (`hasValidDeliveryKeys`: base64url, `p256dh` a valid P-256 point, `auth` 16
  bytes). Stored registrations are only checked structurally when pushing, so
  older invalid ones count as push errors instead of blocking the push.
- A push-provider HTTP 404/410 disables delivery conditionally on both the client
  token and the rejected delivery-details hash, preserving subscriptions.
  Explicitly assign `modification_timestamp = modification_timestamp` when
  disabling to suppress MySQL's automatic activity update. Skip disabled clients
  for channel and confirmation pushes; client PUT re-enables delivery.
  Other failures do not disable delivery. The purge deletes disabled clients
  after 365 days without activity, with FK-cascaded subscription removal.
- Clients are unique per `endpoint_hash` (SHA-256 of the endpoint). `POST
  /clients` returns an existing token only if the stored keys match (compared
  timing-safely), since endpoints are known to the push service; otherwise 409.
  `delivery_details_hash` remains for conditional disable updates.

## Browser implementation

- Browser sources live in `Server/Post2Push/browser/`, compiled by separate DOM
  and Web Worker TypeScript configurations into `dist/public`. `public/` contains
  static assets only. Build copies these assets before generating API docs;
  packaging configures the compiled scripts and static files together.
- `shared.ts` emits a classic-script namespace used by the page and via
  `importScripts` by `worker.js`, keeping the existing worker URL/scope. It
  validates stored/external data at runtime; history uses IndexedDB transactions
  rather than read/modify/write arrays to avoid losing concurrent deliveries.
- Re-subscription credentials are stored in plaintext on the device only after
  an accepted subscription, with explicit privacy guidance. Cookies cannot
  recover channel names or secrets; never infer them from tokens.
- Remembered channels and invitation links carry no logo; the receiver displays
  the channel's configured icon from `GET /channels/{name}`. Unsubscribing cancels
  on the server via `DELETE /subscriptions` (channel name + client token, which
  also covers older remembered channels without a known subscription token)
  before forgetting the channel locally.
- Retention is based on receipt time, with browser-managed cleanup on push,
  open/resume, and while visible, not an exact background timer.
- UI language follows browser preferences (German/English, English fallback).
  Backend notification payloads and confirmation text remain compatible.

## Release implementation

- `package.json` sets the release major/minor series. The workflow computes the
  patch from stable `vMAJOR.MINOR.PATCH` tags and reuses the tag for a retried commit.
  Do not manually advance the source patch or delete reserved release tags.
- Container and GitHub Release publication are independent of the production
  deployment job. Keep private deployment settings in the `production` environment.
- Release-version changes are applied to package metadata in the runner only;
  the workflow does not commit to `release`. Packaged metadata (and therefore
  the management version display) uses that computed version.
- Release notes resolve promotion PRs to their recorded master head commits and
  list associated merged master PRs in that commit range, excluding promotion PRs.
  Keep this snapshot-based selection; timestamps or the live master tip can
  include unreleased changes or repeat changes from squash/rebase promotions.

## Open follow-ups

- **Verify `TRUST_PROXY` in production:** it is unknown how cPanel/Passenger
  presents client addresses. If the rate-limiting warning about loopback/unknown
  addresses is logged, configure `TRUST_PROXY`; without it, rate limiting is
  inactive for all proxied requests.
- **Proposed, deferred:** store push and subscription secrets hashed
  (requires a migration script for existing installations).
- Push responses reveal whether a channel exists (400 before the secret check,
  401 after); channel names are not secret, so this is accepted for now.
- User-facing notification texts are still German (`Schließen` action, subscription
  confirmation `Es funktioniert, ...`); decide on the UI language before changing them.
