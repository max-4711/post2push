# Post2Push

## Application overview

Post2Push is a lightweight Web Push notification broker with a bundled browser
client. Clients register their Web Push delivery details, subscribe to named
channels, and receive notifications when an authorized caller invokes the
channel's push API. MySQL stores channels, clients, and subscriptions.

| Location | Purpose |
| --- | --- |
| `app.ts` | Startup entry point: loads configuration, wires real dependencies, listens |
| `application.ts` | `createApp(dependencies)`: Express app, CORS, route mounting, error handling |
| `routes/` | Base API, channel management/push, clients, and subscriptions |
| `http/` | HTTP errors, async handler wrapper, request validation, rate limiting |
| `database.ts` | Promise-based MySQL pool access (`Database` interface) |
| `push.ts` | Web Push sending, delivery-details validation, payload contract |
| `helpers/tokens.ts` | Cryptographically random tokens and constant-time secret comparison |
| `config/` | Runtime configuration from environment variables |
| `browser/` | Strict TypeScript browser client, service worker, and shared storage/API helpers |
| `public/` | Browser pages, stylesheet, manifest, and assets |
| `scripts/` | Deployment packaging, OpenAPI generation, and configuration/deployment tests |
| `test/` | API and API-documentation tests against a fake database and push sender |
| `Dockerfile` | Container image of the application |
| `../../docker-compose.yml` | Local environment: application plus MariaDB |
| `../../Database/init.sql` | Idempotent schema initialization SQL |

Backend and browser application sources are strict TypeScript; tests and Node
tooling scripts are JavaScript. Compiled output goes into `dist`; browser scripts
are generated in `dist/public`, not edited in `public`.
Contributor guidance and implementation follow-ups are in
[`../../AGENTS.md`](../../AGENTS.md).

`Database/init.sql` only creates missing tables (and the `TestChannel`), so it is
safe to run against an existing installation; it does not migrate existing tables.
Fresh installations store tokens and secrets with a binary (case-sensitive) ASCII
collation and text as `utf8mb4`.

Existing installations are upgraded with the numbered migration scripts in
`Database/` (`0001-…`, `0002-…`, …). Apply those not yet applied in ascending
order; fresh installations created from `init.sql` need none of them.

Before deploying disabled-endpoint handling to an existing installation, run
[`../../Database/0002-migrate-delivery-disabled.sql`](../../Database/0002-migrate-delivery-disabled.sql)
once against its database. Fresh installations already include this column.

Before deploying endpoint-based client deduplication to an existing installation,
back up the database and run
[`../../Database/0003-migrate-client-endpoint.sql`](../../Database/0003-migrate-client-endpoint.sql)
once, immediately before deploying the new version: until it runs, new client
registrations fail. The migration merges clients sharing a push endpoint into the
most recently active one, moving their channel subscriptions to it.

### Push-provider failures and client recovery

Provider HTTP **404 or 410** means the stored push subscription has expired.
The broker disables delivery for that client but keeps its token and channel
subscriptions. Channel pushes and subscription confirmations skip disabled
clients; channel response counts include only delivery-enabled clients.
Disabling delivery and failed pushes do not refresh client activity. The
authenticated purge (`DELETE /`) deletes disabled clients and their subscriptions
after **365 days without activity**; schedule it to perform this cleanup.
Existing cleanup rules for unused channels and clients without subscriptions
still apply and may remove their data earlier.

`PUT /clients/{token}` updates delivery details, re-enables delivery, and records
activity while preserving the token and subscriptions. The browser's
**Re-subscribe** buttons use this API. Clients are unique per push endpoint.
`POST /clients` with a known endpoint and the same keys returns the existing token
and stores the new details (e.g. `expirationTime`) without re-enabling delivery;
a known endpoint with different keys is rejected with **409**. A `PUT` to an
endpoint of another client is also rejected with **409**.

Other provider errors (including 400, 401/403, 413, 429, and 5xx) and network
failures are logged and counted as failed deliveries, but do not disable the
client or refresh its activity. They can indicate invalid payloads, VAPID
configuration, rate limits, or temporary provider problems rather than an expired
subscription. There are no automatic retries; a later channel push attempts
delivery again. Provider acceptance is not proof that a device received a push.

## Browser receiver and subscription helper

Open `/<BASE_ROUTE>/public/subscribe.html` for the receiver, or
`/<BASE_ROUTE>/public/index.html` for the same receiver with additional channel
creation and push tools. The UI selects German or English using the browser's
preferred languages (English is the fallback), and follows its light/dark theme.
No external UI libraries, fonts, or CDN scripts are loaded.

Notifications received by the service worker are saved in IndexedDB on
this device, including their original message and action links. The inbox keeps
each delivery separately, even when the OS replaces notifications with the same
tag. Retention is **24 hours from receipt**, not the sender's timestamp. Expired
entries are removed on receipt, on opening/resuming the receiver, and every 30
seconds while it is visible. Browsers suspend background work, so exact deletion
at a deadline while the app is closed cannot be guaranteed. History is neither
uploaded nor synchronized; clearing site data removes it. Previously received
notifications cannot be imported from the OS.

Use **Clear all** or an entry's remove button to delete history. Entries with a
URL have a clickable title and action links, opening in a new tab/window without
exposing this page as the opener. An OS notification click opens its first URL
action if present, otherwise the receiver; its Close action only dismisses the
OS notification. The inbox provides the same links when a platform opens the app
instead of honoring an OS notification action. Clearing history does not dismiss
OS notifications or cancel subscriptions.

An open inbox refreshes as soon as the service worker saves a received push,
using service-worker messages and, where supported, BroadcastChannel. Action
links appear with the notification without a manual refresh. Returning focus
to the app also refreshes history; browser suspension can delay live updates.

After a successful subscription, the receiver saves the channel name and
subscription secret locally. Channel logos are not stored: the receiver shows the
icon configured for the channel (`GET /channels/{name}`), or the Post2Push logo
if none is configured. Logos saved by older receiver versions are ignored. Like
channel names, configured icon URLs are public, even for channels protected by a
subscription secret. **Re-subscribe to all** (or the
button for one channel) reads the current browser push subscription, updates the
client's delivery details, and requests each channel subscription again. A
missing client is re-registered; a delivery-details conflict resolves through
the existing client-registration API. Existing subscriptions return their tokens;
deleted ones are recreated. Each channel's result is handled separately so a
failed channel does not stop the others. An accepted API request is not proof of
delivery: look for the server's confirmation push in the inbox/OS notifications.
Server-generated confirmation text remains German.

The `SubscriptionsCookie` array stores the client token first, followed by
subscription tokens. Tokens are also kept in local storage; the cookie is
maintained when the list fits its size limit. Cookies
contain no channel names or secrets: existing subscriptions continue working, but
their details must be entered successfully once to enable re-subscription.
**Unsubscribe** first cancels this device's subscription on the server
(`DELETE /subscriptions` with channel name and client token, so it also works for
channels remembered before subscription tokens were associated with channels),
then removes the remembered channel, secret, and subscription token. A
subscription that no longer exists counts as cancelled; if the server cannot be
reached, the channel stays remembered so you can retry.

Remembered secrets and tokens are readable by anyone with access to this
browser's site storage. Do not use this feature on shared/untrusted devices.
Private browsing, storage eviction, clearing site data, or a different browser/
Home Screen app may mean different or missing local state.

Push setup only runs after a Subscribe/Re-subscribe click. Opening the page,
creating a channel, generating a link, and sending a message do not request
notification permission. HTTPS and a Web Push-capable browser are required. On
iPhone/iPad, add the receiver to the Home Screen and launch it there before
subscribing. Actual delivery and platform-specific behavior must be checked on
the intended devices.

### One-click subscription links

The receiver's **Create subscription link** button constructs a link from the
entered channel name and subscription secret without subscribing. You can also construct one yourself:

```text
https://push.example.com/post2push/public/subscribe.html#channel=News&secret=subscription-secret
```

Use `URLSearchParams` (or equivalent URL encoding) for parameter values.
`channel` is required; `secret` is optional. The `icon` parameter of older links
is ignored: invitations show the logo configured for the channel. Only http(s)
logo/action URLs without embedded credentials are used.

Opening an invitation shows the channel name/logo and a Subscribe button; it
never subscribes automatically. With a saved client token, a read-only server
check recognizes existing membership (including legacy registrations), shows
**Re-subscribe**, and opens the full receiver. This does not prove delivery is
working: re-subscribing updates delivery details and requests a confirmation.
Status-check failures are shown without blocking the Subscribe button.
**Open inbox** also reveals history without subscribing. Home Screen/standalone
launches always show the full receiver, retaining any invitation for subscription;
the manifest's start URL is the clean receiver URL without channel credentials.
On success the full receiver is shown. The same
parameters are supported on `index.html`. Legacy
`subscribe.html?channel=News&secret=...` links still work, but **prefer the
fragment (`#`) format**: fragments are not sent in HTTP requests/server logs.
If both formats contain a channel, the fragment takes precedence. Recognized
invitation parameters are removed from the visible URL after loading, but this
does not erase copies in browser history, messages, or earlier server logs.
Share these links only with intended subscribers: they contain the subscription
secret, not a push or channel-creation secret.

The helper sends the detected browser name and version as the optional `Name`
field on client registration and update (maximum 50 characters, no user override).
Unknown browsers omit it; privacy-reduced user agents may report a reduced version.
The API already accepts this optional field. Notification permission is requested
directly from a Subscribe/Re-subscribe button action, before asynchronous work;
delivery details are then obtained and registered/updated. Page loading registers
the service worker, fetches channel logos, and, for invitations with a saved
client token, checks membership via `GET /clients/{token}/subscriptions/{channel}`.

## API documentation

### Optional administrator dashboard

Management, server-side notification logging, and Prometheus export are **three independent opt-ins**.
On existing installations (including existing Compose volumes), run
[`Database/0001-migrate-activity.sql`](../../Database/0001-migrate-activity.sql) against the broker database **before enabling any of them**.
It only creates tables and can be re-run. New Compose databases get these tables from `init.sql`.
There is no historical backfill. The existing broker routes and their authentication do not change.

| Runtime setting | What it enables |
| --- | --- |
| `MANAGEMENT_ENABLED=true` | Native OIDC login, dashboard and management API under `/<BASE_ROUTE>/manage/`, and minute-level activity counts. Requires all four `OIDC_*` settings below. |
| `NOTIFICATION_LOG_ENABLED=true` | One database row per completed channel push: completion time, channel, **title**, accepted count and error count. Does not expose a UI by itself. |
| `METRICS_BEARER_TOKEN` | Setting a random bearer token (generate with `openssl rand -hex 32`) enables cumulative counters and `/<BASE_ROUTE>/metrics`. No OIDC session or log access is granted by this token. |

Both boolean flags default to `false`; the exporter is absent when its token is unset. Restart the broker after changing settings.
With management disabled its routes, including login and dashboard assets, return 404. Serve only `public/` as static files;
never expose the deployment directory as a static site.

**Authelia setup.** Register Post2Push as a confidential OIDC client in Authelia, with authorization code flow,
`client_secret_basic` token endpoint authentication, S256 PKCE, scopes `openid` and `groups`, and the exact callback
`https://<APP_URL>/manage/callback` (`APP_URL` already contains `BASE_ROUTE`). Configure:

```ini
OIDC_ISSUER=https://auth.example.com
OIDC_CLIENT_ID=post2push
OIDC_CLIENT_SECRET=<client secret, not the hash stored in Authelia>
OIDC_ADMIN_GROUP=post2push-admins
```

Grant that group only to intended administrators; an SSO login by itself is **not** sufficient. Consider requiring MFA on
the Authelia client. Groups are read from the validated ID token or from subject-checked UserInfo when absent from the token
([Authelia claims documentation](https://www.authelia.com/integration/openid-connect/openid-connect-1.0-claims/)).
Use HTTPS, including behind a reverse proxy. Post2Push does not trust identity headers and keeps no user accounts.
Sessions are process-local, expire after one hour, and are lost on restart. Use a single process or sticky sessions for login
and subsequent requests. Group changes take effect on the next login, not retroactively in an existing session.
Signing out invalidates the local session, not the Authelia SSO session. The API uses the same secure HttpOnly cookie as the
dashboard and requires a matching `Origin` on writes.

**Dashboard.** Select the last hour, 24 hours, or seven days. The push count is one per completed, authorized channel push
(including zero subscribers); accepted and error counts are per intended recipient. The acceptance percentage is
`accepted / (accepted + errors)` and is undefined when there were no attempts. These are provider outcomes, **not device
delivery receipts**. Rejected API calls and subscription confirmation messages are not channel pushes. Counts are aggregated
at minute resolution, even when title logging is off. Recording is best effort: a telemetry write failure is reported in
the server log, not as a failed push that a sender might retry.

The dashboard follows the browser's light/dark theme and adapts to smaller screens.
Summary cards and a proportional accepted/error bar show provider outcomes for the
selected window, not a time series. An empty bar and an undefined acceptance rate
mean there were no delivery attempts. The chart uses aggregate counts even when
notification title logging is disabled; no external charting scripts are loaded.
The dashboard header shows the deployed software version from the packaged `package.json`. It is not published
elsewhere; the public API reference only states the API contract version (`v1`).

Channel administrators may reveal a channel's push secret and subscription secret on explicit request (**Show
credentials**; they are not part of the channel list and are hidden again when switching channels), edit the icon or
replace/clear the subscription secret, remove an
individual membership, or delete a channel and all its memberships. The dashboard protects `TestChannel` from deletion.
Removing a membership leaves the client and other channels intact and **does not ban re-subscription**. Replacing a
subscription secret affects future subscriptions, not existing ones. Clearing it opens the channel to new subscribers.

**Privacy and retention.** When logging is on, the dashboard pages through titles for the selected window. No message
body, URL field, tag, client identifier, delivery endpoint or credential field is copied to this log. Titles themselves
may contain sensitive information: warn senders before enabling logging. Disabling logging stops new rows and hides the
log; it does not immediately erase old rows. The existing authenticated `DELETE /<BASE_ROUTE>/` cron job prunes title
logs and minute counts older than seven days **even after disabling the features**. Schedule and monitor this job:
physical deletion occurs on its next successful run, not exactly at the seven-day mark. Set separate retention for
database backups. This server log is independent of the receiver's device-local 24-hour history.

**Prometheus / Grafana.** Use HTTPS and a dedicated scrape credential stored outside the repository. Example Prometheus job:

```yaml
scrape_configs:
  - job_name: post2push
    scheme: https
    metrics_path: /post2push/metrics
    authorization:
      type: Bearer
      credentials_file: /etc/prometheus/secrets/post2push-token
    static_configs:
      - targets: ['push.example.com']
```

`increase(post2push_pushes_total[1h])` shows estimated broker push volume over one hour;
`rate(post2push_channel_deliveries_failed_total[5m])` shows the error rate per second by channel.
`post2push_deliveries_accepted_total` and `post2push_deliveries_failed_total` count recipient outcomes, not pushes.
All three counters have global and `post2push_channel_*` variants. Scrape **one target per broker database**: counters
are shared across processes and persist across restarts. They contain channel names, not titles. Counter rows persist
after channel deletion to avoid false resets; avoid unbounded channel-name churn and restrict access to Grafana as well.

### Generated reference

The API reference is generated during `npm run build` from the `@openapi`
annotations next to the route handlers (`routes/*.ts`) and validated against the
OpenAPI 3.1 schema; an invalid document fails the build. The output is published
with the application:

- `/<BASE_ROUTE>/public/api/`: interactive reference (Swagger UI)
- `/<BASE_ROUTE>/public/api/openapi.json`: OpenAPI document

The reference's `info.version` is the API contract version (`v1`), incremented only for
breaking API changes; it does not reveal the deployed software release.

CI also uploads `openapi.json` as a build artifact for every branch.

## Docker environment

`docker-compose.yml` in the repository root starts the application and a MariaDB
11.4 database initialized with `Database/init.sql`:

```sh
cp .env.example .env    # fill in secrets and VAPID keys (npx web-push generate-vapid-keys)
docker compose up --build
```

The Docker build context is the repository root so the image and packaged
application include the MIT license. To build without Compose, run
`docker build -f Server/Post2Push/Dockerfile .` from the repository root.

The seeded `TestChannel` has public test credentials and no instance-specific
icon URL. Never use it for private notifications.

The API is then available at `http://localhost:60000/post2push/`. The container
configures the public files from `APP_URL`, `BASE_ROUTE`, and `VAPID_PUBLIC_KEY`
at startup. The application serves plain HTTP; browser pages and clients call
`https://APP_URL`, so subscribing from a browser requires a TLS reverse proxy in
front of the container. The application also supports MySQL 8, including its
default `caching_sha2_password` authentication.

## Development container

With Docker and the VS Code Dev Containers extension installed:

1. Copy `.env.example` to `.devcontainer/.env` and set `DATABASE_PASSWORD` to a
   local password. This file is ignored by Git. Optionally set `DATABASE_NAME`
   and `DATABASE_USER`; both default to `post2push`.
2. For a linked Git worktree with an absolute Git path (the default) on Linux,
   WSL, or macOS, set
   `DEVCONTAINER_GIT_DIR` in `.devcontainer/.env` to the absolute path printed by
   `git rev-parse --path-format=absolute --git-common-dir`. This mounts the shared
   Git metadata so Git works in the container. Relative-path worktrees need
   additional mapping; for Windows, use an absolute-path worktree in WSL.
3. Open the repository in VS Code and select **Dev Containers: Reopen in Container**.
   The container uses Node 26, installs dependencies with `npm ci`, and starts
   MariaDB 11.4 with `Database/init.sql`. Its database is not exposed to the host
   and its project-specific volume persists across container rebuilds, separately
   from the regular Docker environment. Database initialization happens only
   when that volume is new; changing credentials later does not update the database.
4. From `Server/Post2Push` in the container, build and test with:

   ```sh
   npm run build
   npm test
   ```

To run the broker, generate development VAPID keys with
`npx web-push generate-vapid-keys` and fill them and `CHANNEL_CREATION_SECRET` in
`.devcontainer/.env`. Then, from `Server/Post2Push`:

```sh
node --env-file=../../.devcontainer/.env scripts/package.mjs
node --env-file=../../.devcontainer/.env dist/app.js
```

Port 60000 is forwarded by the editor. The container supplies the database
connection settings; changing them requires recreating the container. The API is
available over HTTP at `http://localhost:60000/post2push/`; browser subscription
still requires the TLS reverse proxy described above.

## Branching model

- Work happens on feature branches created from `master`; changes reach `master`
  through pull requests.
- `master` is the integration branch. It is not deployed.
- `release` is the production branch: **every push to `release` deploys to
  production.** Release by opening a pull request from `master` to `release`
  and choosing **Create a merge commit**. Do not squash or rebase promotion PRs:
  those methods copy changes into new commits without preserving shared ancestry,
  which can cause conflicts in later releases even without direct commits to
  `release`.

To enforce this, configure an active branch ruleset targeting only `release`
under **Settings -> Rules -> Rulesets**: enable **Require a pull request before
merging** and set **Allowed merge methods** to **Merge** only. Do not require
linear history on `release`, since that prevents merge commits. This leaves
feature PR merge methods into `master` unchanged.

## GitHub CI

`.github/workflows/ci.yml` builds and tests every pushed branch and every pull
request targeting `master` or `release`, using Node 26 LTS, a locked local
TypeScript compiler, and `npm ci`. It also checks that the Docker image builds.
After successful checks on `release`, it creates a deployment artifact containing
`deploy.zip`, with compiled JavaScript, configured public files, and production
dependencies. It then uploads the ZIP over SSH/SCP, extracts it into the existing
cPanel application directory, protects `config` from HTTP access, and requests a
Passenger restart by touching `tmp/restart.txt`.

The ZIP contains **no server credentials**. Do not put private values in GitHub
Actions variables: artifacts from this public repository must be treated as public.

### Release automation

The major and minor numbers in `package.json` select the release series (currently
`2.0.0`). The source patch stays at zero: each new commit released gets the next
patch after the highest existing stable tag in that series, starting at zero.
The first release is **v2.0.0**, then v2.0.1, v2.0.2, and so on. To start 2.1
or 3.0, change the package version to `2.1.0` or `3.0.0` and update the lockfile
with `npm install --package-lock-only`.

After the build, tests, and Docker checks succeed on a push to `release`, CI:

- Reserves a lightweight `vMAJOR.MINOR.PATCH` tag pointing to the exact release commit.
- Publishes `ghcr.io/<owner>/<repository>:MAJOR.MINOR.PATCH` and `:latest`
  (Linux amd64). Package metadata and the management dashboard carry the release version.
- Publishes a GitHub Release listing the pull requests merged into `master` since
  the preceding stable release, with authors and a release-tag comparison link.
  The `master` to `release` promotion PR is excluded. Notes use the master commit
  recorded by each merged promotion PR, including squash/rebase promotions, not
  the current tip of `master`. Commits without a merged master PR are listed
  separately. The first release includes the promoted snapshot's full history.

Image and GitHub Release publication run **independently of production deployment**:
deployment failure or environment approval does not block publication. A published
release is not evidence of a successful deployment. No images or releases are
published for feature branches, `master`, or pull requests.

Runs on `release` are serialized. Re-running a failed run or manually dispatching
on the same release commit reuses its tag/version and leaves an already-published
GitHub Release unchanged. A failure after tag reservation may leave a tag without
a published release: retry that run before releasing another commit. Stale retries
are rejected before image publication to avoid moving `latest` back to an older version.
Do not delete or move release tags; they are the patch counter.

### Before enabling publication and deployment

1. Enable GitHub Actions in the repository's **Settings > Actions > General**.
   If your action allowlist is restricted, allow `actions/checkout`,
   `actions/setup-node`, and `actions/upload-artifact`. Publication uses the
   built-in `GITHUB_TOKEN` with job-scoped `contents: write`, `packages: write`,
   and `pull-requests: read`;
   no personal access token is required. Repository/organization policies and
   tag rules must permit the workflow to create `v*` tags and releases.
   After the first image publication, set its GHCR package visibility to
   **public** in the package settings (packages may initially be private).
2. Create a GitHub environment called **production** under **Settings >
   Environments**. Restrict its deployment branches to `release`; optionally require
   approval before packaging and deployment.
3. Add the following **environment variables** (not secrets) to `production`:

| GitHub variable | Example / meaning |
| --- | --- |
| `APP_URL` | `push.example.com/post2push`: hostname and base path, without `https://` or a trailing slash |
| `BASE_ROUTE` | `post2push`: no leading or trailing slash; must match the path in `APP_URL` |
| `VAPID_PUBLIC_KEY` | URL-safe base64 public VAPID key |
| `DEPLOY_HOST` | `ssh.example.com`: deployment host |
| `DEPLOY_PORT` | SSH port; defaults to `22` if unset |
| `DEPLOY_USER` | `appuser`: SSH login username |
| `DEPLOY_PATH` | `/home/appuser/post2push`: writable application directory, without a trailing slash |

Keep the existing VAPID key pair: changing it can invalidate existing push
subscriptions. Public files, including service-worker scope and manifest ID, are
configured consistently for `BASE_ROUTE`.

4. Add this **environment secret** to `production`:

| GitHub secret | Value |
| --- | --- |
| `DEPLOY_SSH_KEY` | Dedicated, unencrypted SSH private key authorized for the cPanel account |

Authorize the public key through cPanel's SSH Access interface (or the account's
`authorized_keys`). Keep the private key out of the repository.
The account must support SSH, SCP/SFTP, Bash, and `unzip`, and must have write
access to the application directory. No FTP credentials are needed.

**SSH host-key verification is disabled.** An impersonator could receive the
deployment ZIP and make a deployment appear successful without reaching the
real server. Re-enable host-key verification if a stable verified host key or
host CA becomes available.

Missing or malformed settings fail packaging/deployment; the build/test job does
not need deployment variables or secrets. Do not run the workflow until the host's
runtime configuration below is ready: a `release` push or manual run on `release`
will deploy automatically after any environment approval.

### Deployment host configuration

Select **Node 26.x** and startup file **`app.js`** for this application in cPanel.
Confirm that its application root matches `DEPLOY_PATH`. Configure these runtime
environment variables in cPanel's application settings before deploying:

| Runtime variable | Meaning |
| --- | --- |
| `CHANNEL_CREATION_SECRET` | Channel-creation secret |
| `VAPID_PRIVATE_KEY` | Private VAPID key |
| `VAPID_PUBLIC_KEY` | Same public key used by CI |
| `VAPID_CONTACT_INFO` | Contact email without the `mailto:` prefix |
| `DATABASE_NAME` | MySQL database name |
| `DATABASE_USER` | MySQL username |
| `DATABASE_PASSWORD` | MySQL password |
| `BASE_ROUTE` | Same route used by CI, without leading/trailing slashes |
| `APP_URL` | Same hostname/path used by CI, without scheme/trailing slash |

Optional runtime variables:

| Runtime variable | Default | Meaning |
| --- | --- | --- |
| `PUSH_SERVICE_HOSTS` | `default` | Comma-separated hosts that client push endpoints may use. `default` expands to the push services of current browsers (`fcm.googleapis.com`, `updates.push.services.mozilla.com`, `web.push.apple.com`, `*.notify.windows.com`); add custom services like `default,push.example.com,*.example.org,push.example.net:8443`. `*` disables the restriction. |
| `TRUST_PROXY` | unset | Express [`trust proxy`](https://expressjs.com/en/guide/behind-proxies.html) setting that determines client addresses for rate limiting: a hop count (`1`) or addresses/subnets (`loopback`, `10.0.0.0/8`). Set it when running behind a reverse proxy. |

Also set `NODE_ENV=production` and, if needed, `PORT` (otherwise 60000).
The database is reached at `DATABASE_HOST` (default `localhost`) and
`DATABASE_PORT` (default `3306`). The existing
database/schema and reverse proxy must remain available; CI does not provision
them. Protect host-side environment files and never commit them or upload them as
artifacts. A `.env` file is not loaded automatically.

The restart trigger follows [cPanel's Passenger instructions](https://docs.cpanel.net/knowledge-base/web-services/how-to-install-a-node.js-application/#restart-the-application).
Confirm your host uses Passenger and the standard application-local `tmp`
restart directory. This requests a restart on the next application request; it
does not prove successful startup. After the first deployment, open the app and
check its cPanel logs.

Deployment does **not** wipe the directory:
hosting configuration, logs, and runtime files are preserved. Files present in
the ZIP are overwritten, but obsolete files are not automatically pruned.
Extraction is in-place, not atomic; there is no automatic rollback. Production
runs are serialized and are not cancelled by a newer push during deployment.

Missing or blank required runtime variables cause startup to fail with the
variable's name, without printing its value. Server-side secrets are never
substituted into compiled files.

### Publication checklist

Before making the repository public, review **Git history**, not only the current
files, for credentials and private deployment data. Replacing examples does not
remove earlier commits. Rotate any exposed credentials; do not rewrite shared
history without coordinating it.

Choose branch protections for `master` and `release`, and verify Actions,
production environment settings, GHCR visibility, and tag permissions.
Keep the VAPID key pair and browser URL/scope unchanged for existing installations.
Back up the database, run required migrations before enabling optional features,
configure HTTPS and `TRUST_PROXY`, and schedule the authenticated purge endpoint.

Test registration, a real push, and re-subscription on the intended browsers
(including a Home Screen app on iOS), and check Passenger logs after deployment.
The workflow requests a restart but has no automatic rollback or startup probe.
For public support, define a contact and a private vulnerability-reporting channel
in repository settings.

### Abuse protection

- Clients can only be registered with endpoints of the allowed push services
  (`PUSH_SERVICE_HOSTS`), so the server cannot be used to send requests to
  arbitrary hosts. Existing clients of hosts that are no longer allowed are kept
  but not contacted; pushes count them as errors.
- Requests to push services time out after 30 seconds.
- Per client address (IPv6: per /64 prefix), at most 10 requests per 15 minutes
  may fail authentication (HTTP 401) on the channel, subscription, and purge
  routes, and at most 20 new clients may be registered per hour. Further requests
  to these routes get HTTP 429 with a `Retry-After` header. The counters are kept
  in memory and reset on restart.
- Requests whose client address is loopback (or unknown) are never rate limited,
  because behind a reverse proxy without `TRUST_PROXY` every request would appear
  to come from the proxy. The application then logs a warning once. **Verify
  after deployment** whether this warning appears; if it does, set `TRUST_PROXY`
  so that the forwarded client address is used. Only trust proxies that
  overwrite `X-Forwarded-For`; otherwise clients can choose their address.

### Local checks

From `Server/Post2Push`, with Node 26 available:

```sh
npm ci
npm run build
npm test
```

The tests cover release versioning and mocked GitHub publication, runtime
configuration, public-file packaging, mocked SSH
deployment, the HTTP API against a fake database and push sender, and the
generated API documentation (validity and agreement with the registered routes),
plus the browser UI, registration recovery, service-worker events, safe action
links, and history expiry/deletion using jsdom and fake IndexedDB.
They do not exercise a real database or actual Web Push delivery; use the Docker
environment for that. `npm test` uses compiled configuration modules, so build first.
There is currently no lint script.

For packaging, supply the three public variables above, run `npm run package`,
then `npm ci --omit=dev --ignore-scripts --prefix dist`. The `dist` directory is
the ZIP's root.
