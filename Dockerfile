FROM node:22-bookworm-slim AS dependencies

ARG NPM_CONFIG_REGISTRY
WORKDIR /app
COPY out/server/package.json ./
RUN npm install --omit=dev --no-audit --no-fund

# Match the native modules' libc and Node ABI without shipping package managers.
FROM debian:bookworm-slim

LABEL org.opencontainers.image.source="https://github.com/JavdexLabs/Javdex" \
      org.opencontainers.image.description="Javdex self-hosted library server" \
      org.opencontainers.image.licenses="GPL-3.0-or-later"

RUN apt-get update \
  && apt-get upgrade -y --no-install-recommends \
  && apt-get install -y --no-install-recommends tini openssl util-linux ca-certificates libstdc++6 \
  && rm -rf /var/lib/apt/lists/* \
  && groupadd --gid 1000 node \
  && useradd --uid 1000 --gid node --create-home --shell /bin/bash node \
  && mkdir -p /data /media /program \
  && chown node:node /data

COPY --from=dependencies /usr/local/bin/node /usr/local/bin/node
COPY --from=dependencies /usr/local/LICENSE /usr/local/LICENSE

WORKDIR /app

COPY --from=dependencies /app/package.json /app/package-lock.json ./
COPY --from=dependencies /app/node_modules ./node_modules
COPY out/server/index.js out/server/webCatalogWorker.js out/server/browser-routes.json ./
COPY out/server/web ./web
COPY out/server/LICENSE out/server/NOTICE ./
COPY out/server/LICENSES ./LICENSES
COPY out/server/docs ./docs
COPY out/server/closure.json ./closure.json

COPY out/server/build-info.json ./build-info.json
COPY out/updater /opt/javdex-manager
RUN node /opt/javdex-manager/package.mjs metadata /app \
  && chmod 755 /app /opt/javdex-manager /program

EXPOSE 8096
VOLUME ["/data", "/media", "/program"]
ENTRYPOINT ["/usr/bin/tini", "--", "node", "/opt/javdex-manager/index.js"]
CMD ["start"]
