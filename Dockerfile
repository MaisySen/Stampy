# Stampies production container image for API and background worker.
FROM node:22-slim

ENV NODE_ENV=production \
    PORT=10000

RUN apt-get update \
    && apt-get install -y --no-install-recommends openssl ca-certificates \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund \
    && npm cache clean --force

COPY --chown=node:node server ./server
COPY --chown=node:node web ./web
COPY --chown=node:node src/lib ./src/lib
COPY --chown=node:node assets ./assets

RUN chown -R node:node /app

USER node

EXPOSE 10000

CMD ["node", "--experimental-strip-types", "server/api/start.mjs"]
