# Self-hosted Clipply API. Build context: the repository root (see docker-compose.yml).
FROM node:24-alpine AS build
WORKDIR /src
# The repo's devEngines requires npm >= 11.19.1; older npm writes a lockfile `npm ci` rejects.
RUN npm install -g npm@11.21.3
COPY . .
# Only the server workspace and its dependencies; no Electron or Android tooling.
RUN ELECTRON_SKIP_BINARY_DOWNLOAD=1 MONGOMS_DISABLE_POSTINSTALL=1 \
    npm ci -w @clipply/server --include-workspace-root --ignore-scripts --no-audit --no-fund \
 && npm run build:node -w @clipply/server

# One bundled file on a plain Node image, run as the unprivileged `node` user.
FROM node:24-alpine
WORKDIR /app
COPY --from=build /src/apps/server/dist/server.mjs /src/apps/server/dist/invite.mjs /src/apps/server/dist/migrate-storage.mjs ./
RUN mkdir -p /data/blobs && chown node:node /data/blobs
USER node
ENV NODE_ENV=production PORT=8787 STORAGE_DIR=/data/blobs
EXPOSE 8787
CMD ["node", "server.mjs"]
