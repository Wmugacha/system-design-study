# syntax=docker/dockerfile:1

# Stage 1: run the unit tests. If any test fails the build stops, so a broken
# simulator, calculation or API cannot be deployed by accident.
FROM node:lts-alpine AS test
WORKDIR /app
COPY package.json ./
COPY public ./public
COPY scripts ./scripts
COPY server ./server
COPY tests ./tests
RUN node --test

# Stage 2: the progress API. Small Node service, no dependencies, runs as the
# unprivileged "node" user and keeps progress in the /data volume.
FROM node:lts-alpine AS api
WORKDIR /app
ENV NODE_ENV=production DATA_DIR=/data API_PORT=3000
COPY --from=test /app/package.json ./package.json
COPY --from=test /app/server ./server
COPY --from=test /app/public/js/core ./public/js/core
RUN mkdir -p /data && chown node:node /data
VOLUME /data
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD wget -q -O /dev/null http://127.0.0.1:3000/api/health || exit 1
CMD ["node", "server/index.mjs"]

# Stage 3: the site itself, static files served by nginx. nginx also checks
# the password (through the API) and forwards /api/ to the API container.
FROM nginx:stable-alpine AS web
COPY nginx/default.conf /etc/nginx/conf.d/default.conf
COPY --from=test /app/public /usr/share/nginx/html
EXPOSE 80
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD wget -q -O /dev/null http://127.0.0.1/healthz || exit 1
