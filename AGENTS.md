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

## Backend conventions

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
  separate migration script.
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
- A push-provider HTTP 404/410 means the client endpoint is expired: delete that
  client conditionally on both its token and the rejected delivery-details hash.
  The FK cascades removal to all its subscriptions. Do not remove clients for
  other failures, and guard against deleting a client whose endpoint was updated
  while the push request was in flight.

## Modernization status

The project began as a learning project; the backend had `.ts` files but used
`any`, untyped `require`, and non-strict compilation throughout.

### Modernization progress

1. **Done:** build/test baseline; API regression tests with fake dependencies.
2. **Done:** strict TypeScript backend; typed dependencies; validated request
   bodies; app factory with dependency injection; per-query pooled connections.
3. **Done:** push dispatch awaits results; duplicated payload construction
   replaced by one typed `NotificationPayload` (worker contract unchanged).
4. **Open:** runtime dependency upgrades (Express 5, `mysql` -> `mysql2`,
   current `web-push`), reviewed separately.
5. **Open:** browser client and service worker modernization (TypeScript,
   no duplicated fetch/registration code).

### Fixed findings (2026-12-02)

- The push route never updated `last_push_timestamp` (it re-ran the channel
  select), so the purge endpoint deleted actively used channels after a year.
- Push success/error counts were returned before sends settled (always 0 errors).
- The base router acquired a pooled connection for *every* request under the base
  route and later routers overwrote `req.connection` with a second one, leaking
  one connection per non-root API request until the pool (20) was exhausted and
  requests hung. Unknown routes outside the base route crashed in the 404 handler.
- JSON routes rejected `application/json; charset=...`; fields were unchecked
  for type. `MessageIsPersistent: "false"` was treated as persistent.
- Tokens/secrets used `Math.random()`; secret comparison was not constant-time.
- `public/client.js` referenced undefined `clientTokens`.
- Purge errors returned raw database errors to callers.
- Purge deleted subscriptions 3 years after *creation*, regardless of use, and
  client updates with unchanged data did not refresh `modification_timestamp`.
  Purge now uses client activity (see backend conventions).
- Channels with `last_push_timestamp IS NULL` were never purged; cleanup now uses
  the creation timestamp as their one-year age baseline.
- Expired Web Push endpoints (provider HTTP 404/410) now remove their client row
  and cascading subscriptions; temporary failures leave the client intact.

### Open follow-ups

- **SSRF risk:** anyone can register a client whose endpoint the server then
  POSTs to. Endpoints are now restricted to `https:` URLs; consider an allowlist
  of known push-service hosts.
- Channel creation for an existing name now returns 409 instead of 500.
- User-facing notification texts are still German (`Schließen` action, subscription
  confirmation `Es funktioniert, ...`); decide on the UI language before changing them.
- The `mysql` driver cannot authenticate with MySQL 8's default
  `caching_sha2_password`; the Docker environment therefore uses MariaDB. Migrating
  to `mysql2` (step 4) removes this restriction.
