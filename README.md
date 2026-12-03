# Post2Push

Post2Push is a lightweight Web Push broker with a browser client. It lets clients
subscribe to channels and receive notifications sent through a JSON API.

## Features

- Channel-based notifications with push secrets and optional subscription secrets.
- Browser registration and service worker, with notification actions, tags and TTL.
- MySQL/MariaDB storage, delivery results, and cleanup of stale or expired clients.
- Bilingual browser inbox with device-local 24-hour history and subscription links.
- Optional OIDC administrator dashboard, title logging, and Prometheus metrics.

## Getting started

With Docker and Docker Compose installed:

```sh
cp .env.example .env
# Edit .env: set the passwords and a VAPID key pair.
# To generate keys with Node.js: npx web-push generate-vapid-keys
docker compose up --build
```

The API is available at `http://localhost:60000/post2push/`. Browser subscriptions
require an HTTPS reverse proxy.

## Releases and containers

Merging `master` into `release` publishes a version tag, a GitHub Release with
generated change notes, and a container to `ghcr.io/<owner>/<repository>`.
The configured release series is **2.0**; patches increase automatically.
Production deployment to cPanel/Passenger runs independently, using private
environment settings.

To use a published image with the bundled database, replace the app's `build`
mapping in `docker-compose.yml` with `image: ghcr.io/<owner>/<repository>:2.0.0`,
using the actual repository name and an available release version. The image
supports Linux amd64 and takes the same environment variables as the source build.
See the [application README](Server/Post2Push/README.md) for configuration,
release setup, deployment, and the publication checklist.

## API reference

The generated [Swagger UI](http://localhost:60000/post2push/public/api/) and
[OpenAPI JSON](http://localhost:60000/post2push/public/api/openapi.json) are
available on the local instance. On other deployments, use
`/<BASE_ROUTE>/public/api/` and `/<BASE_ROUTE>/public/api/openapi.json`.

## License

[MIT](LICENSE).
