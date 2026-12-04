# Post2Push

Post2Push is a lightweight Web Push broker with a browser client. It lets clients
subscribe to channels and receive notifications sent through a JSON API.

## Features

- Channel-based notifications with push secrets and optional subscription secrets.
- Browser registration and service worker, with notification actions, tags and TTL.
- MySQL/MariaDB storage, delivery results, and cleanup of stale or expired clients.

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

Once configured, a push to `release` triggers the GitHub Actions deployment to
cPanel/Passenger. See the [application README](Server/Post2Push/README.md) for
configuration and deployment details.

## API reference

The generated [Swagger UI](http://localhost:60000/post2push/public/api/) and
[OpenAPI JSON](http://localhost:60000/post2push/public/api/openapi.json) are
available on the local instance. On other deployments, use
`/<BASE_ROUTE>/public/api/` and `/<BASE_ROUTE>/public/api/openapi.json`.
