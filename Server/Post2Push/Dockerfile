# syntax=docker/dockerfile:1

FROM node:24-alpine AS build
WORKDIR /workspace/Server/Post2Push
COPY Server/Post2Push/package.json Server/Post2Push/package-lock.json ./
RUN npm ci --ignore-scripts
COPY Server/Post2Push/ ./
COPY LICENSE /workspace/LICENSE
RUN npm run build

FROM node:24-alpine
ENV NODE_ENV=production \
    PORT=60000
WORKDIR /app
COPY Server/Post2Push/package.json Server/Post2Push/package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
COPY --from=build --chown=node:node /workspace/Server/Post2Push/dist ./dist
COPY LICENSE ./LICENSE
COPY Server/Post2Push/public ./public
COPY Server/Post2Push/scripts/package.mjs ./scripts/package.mjs
USER node
EXPOSE 60000
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
    CMD node -e "fetch('http://127.0.0.1:' + process.env.PORT + '/' + process.env.BASE_ROUTE + '/').then(r => process.exit(r.ok ? 0 : 1), () => process.exit(1))"
# The public files contain deployment-specific URLs and the VAPID public key, so they are configured at startup.
CMD ["sh", "-c", "node scripts/package.mjs && exec node dist/app.js"]
