# Post2Push

## GitHub CI

`.github/workflows/ci.yml` builds and tests pull requests and pushes to `master`
using Node 24 LTS, a locked local TypeScript compiler, and `npm ci`.
After successful checks on `master`, it creates a deployment artifact containing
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
   Environments**. Restrict its deployment branches to `master`; optionally require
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
runtime configuration below is ready: a `master` push or manual run on `master`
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

Also set `NODE_ENV=production` and, if needed, `PORT` (otherwise 60000).
MySQL still uses `localhost:3306`, as in the Azure configuration. The existing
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

### Local checks

From `Server/Post2Push`, with Node 24 available:

```sh
npm ci
npm run build
npm test
```

For packaging, supply the three public variables above, run `npm run package`,
then `npm ci --omit=dev --ignore-scripts --prefix dist`. The `dist` directory is
the ZIP's root. The old Azure pipeline files are retained only for reference;
their server-secret substitution steps are no longer compatible with this
runtime configuration.
