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
| `public/` | Browser pages, JavaScript client, service worker, and assets |
| `scripts/` | Deployment packaging, OpenAPI generation, and configuration/deployment tests |
| `test/` | API and API-documentation tests against a fake database and push sender |
| `Dockerfile` | Container image of the application |
| `../../docker-compose.yml` | Local environment: application plus MariaDB |
| `../../Database/init.sql` | Idempotent schema initialization SQL |

Backend application sources are strict TypeScript; browser scripts, tests, and
Node tooling scripts are currently JavaScript. Compiled backend output goes into `dist`.
Contributor guidance and modernization findings are in
[`../../AGENTS.md`](../../AGENTS.md).

`Database/init.sql` only creates missing tables (and the `TestChannel`), so it is
safe to run against an existing installation; it does not migrate existing tables.
Fresh installations store tokens and secrets with a binary (case-sensitive) ASCII
collation and text as `utf8mb4`.

## API documentation

The API reference is generated during `npm run build` from the `@openapi`
annotations next to the route handlers (`routes/*.ts`) and validated against the
OpenAPI 3.1 schema; an invalid document fails the build. The output is published
with the application:

- `/<BASE_ROUTE>/public/api/`: interactive reference (Swagger UI)
- `/<BASE_ROUTE>/public/api/openapi.json`: OpenAPI document

CI also uploads `openapi.json` as a build artifact for every branch.

## Docker environment

`docker-compose.yml` in the repository root starts the application and a MariaDB
11.4 database initialized with `Database/init.sql`:

```sh
cp .env.example .env    # fill in secrets and VAPID keys (npx web-push generate-vapid-keys)
docker compose up --build
```

The API is then available at `http://localhost:60000/post2push/`. The container
configures the public files from `APP_URL`, `BASE_ROUTE`, and `VAPID_PUBLIC_KEY`
at startup. The application serves plain HTTP; browser pages and clients call
`https://APP_URL`, so subscribing from a browser requires a TLS reverse proxy in
front of the container. The database uses MariaDB because the `mysql` driver does
not support MySQL 8's default `caching_sha2_password` authentication.

## Branching model

- Work happens on feature branches created from `master`; changes reach `master`
  through pull requests.
- `master` is the integration branch. It is not deployed.
- `release` is the production branch: **every push to `release` deploys to
  production.** Release by opening a pull request from `master` to `release`.

## GitHub CI

`.github/workflows/ci.yml` builds and tests every pushed branch and every pull
request targeting `master` or `release`, using Node 24 LTS, a locked local
TypeScript compiler, and `npm ci`. It also checks that the Docker image builds.
After successful checks on `release`, it creates a deployment artifact containing
`deploy.zip`, with compiled JavaScript, configured public files, and production
dependencies. It then uploads the ZIP over SSH/SCP, extracts it into the existing
cPanel application directory, protects `config` from HTTP access, and requests a
Passenger restart by touching `tmp/restart.txt`.

The ZIP contains **no server credentials**. Do not put private values in GitHub
Actions variables: artifacts from this public repository must be treated as public.

### Before enabling the workflow

1. Enable GitHub Actions in the repository's **Settings > Actions > General**.
   If your action allowlist is restricted, allow `actions/checkout`,
   `actions/setup-node`, and `actions/upload-artifact`.
2. Create a GitHub environment called **production** under **Settings >
   Environments**. Restrict its deployment branches to `release`; optionally require
   approval before packaging and deployment.
3. Add the following **environment variables** (not secrets) to `production`:

| GitHub variable | Former Azure variable | Example / meaning |
| --- | --- | --- |
| `APP_URL` | `deployment.appUrl` | `push.example.com/post2push`: hostname and base path, without `https://` or a trailing slash |
| `BASE_ROUTE` | `deployment.baseRoute` | `post2push`: no leading or trailing slash; must match the path in `APP_URL` |
| `VAPID_PUBLIC_KEY` | `deployment.vapidPublicKey` | Existing URL-safe base64 public VAPID key |
| `DEPLOY_HOST` | SSH service connection | `studio-4711.com`: verify against the old connection |
| `DEPLOY_PORT` | SSH service connection | SSH port; defaults to `22` if unset |
| `DEPLOY_USER` | SSH service connection | SSH login username; verify it rather than assuming it from the path |
| `DEPLOY_PATH` | Release SSH commands | `/home/irtjakgv/api.studio-4711.com/post2push`: existing writable application directory, without a trailing slash |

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

Select **Node 24.x** and startup file **`app.js`** for this application in cPanel.
Confirm that its application root matches `DEPLOY_PATH`. Configure these runtime
environment variables in cPanel's application settings before deploying:

| Runtime variable | Former Azure variable | Meaning |
| --- | --- | --- |
| `CHANNEL_CREATION_SECRET` | `deployment.channelCreationSecret` | Existing channel-creation secret |
| `VAPID_PRIVATE_KEY` | `deployment.vapidPrivateKey` | Existing private VAPID key |
| `VAPID_PUBLIC_KEY` | `deployment.vapidPublicKey` | Same public key used by CI |
| `VAPID_CONTACT_INFO` | `deployment.vapidContactInfo` | Contact email without the `mailto:` prefix |
| `DATABASE_NAME` | `deployment.databaseName` | MySQL database name |
| `DATABASE_USER` | `deployment.databaseUser` | MySQL username |
| `DATABASE_PASSWORD` | `deployment.databasePassword` | MySQL password |
| `BASE_ROUTE` | `deployment.baseRoute` | Same route used by CI, without leading/trailing slashes |
| `APP_URL` | `deployment.appUrl` | Same hostname/path used by CI, without scheme/trailing slash |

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

Unlike Azure's FTP `clean: true`, deployment does **not** wipe the directory:
hosting configuration, logs, and runtime files are preserved. Files present in
the ZIP are overwritten, but obsolete files are not automatically pruned.
Extraction is in-place, not atomic; there is no automatic rollback. Production
runs are serialized and are not cancelled by a newer push during deployment.

Missing or blank required runtime variables cause startup to fail with the
variable's name, without printing its value. Server-side secrets are no longer
substituted into compiled files.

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

From `Server/Post2Push`, with Node 24 available:

```sh
npm ci
npm run build
npm test
```

The tests cover runtime configuration, public-file packaging, mocked SSH
deployment, the HTTP API against a fake database and push sender, and the
generated API documentation (validity and agreement with the registered routes).
They do not exercise a real database or actual Web Push delivery; use the Docker
environment for that. `npm test` uses compiled configuration modules, so build first.
There is currently no lint script.

For packaging, supply the three public variables above, run `npm run package`,
then `npm ci --omit=dev --ignore-scripts --prefix dist`. The `dist` directory is
the ZIP's root.
