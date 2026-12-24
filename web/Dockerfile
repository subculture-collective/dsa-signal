ARG NODE_IMAGE
ARG NGINX_IMAGE
FROM ${NODE_IMAGE} AS build
WORKDIR /src
ARG VITE_BUILD_MARKER=development
ENV VITE_BUILD_MARKER=$VITE_BUILD_MARKER
ARG VITE_FOUNDATION_BASE_URL=
ENV VITE_FOUNDATION_BASE_URL=$VITE_FOUNDATION_BASE_URL
ARG VITE_MEMBERSHIP_URL=
ENV VITE_MEMBERSHIP_URL=$VITE_MEMBERSHIP_URL
# This deployment's addresses; empty means the local stack.
ARG VITE_CHAT_ORIGIN=
ARG VITE_MATRIX_HOMESERVER=
ARG VITE_MATRIX_AUTH_ORIGIN=
ENV VITE_CHAT_ORIGIN=$VITE_CHAT_ORIGIN \
    VITE_MATRIX_HOMESERVER=$VITE_MATRIX_HOMESERVER \
    VITE_MATRIX_AUTH_ORIGIN=$VITE_MATRIX_AUTH_ORIGIN
# The suite header's settings are read at build time; empty means the default.
ARG VITE_SUITE_ORG_NAME=""
ARG VITE_SUITE_THEME=""
ARG VITE_SUITE_APPS=""
ENV VITE_SUITE_ORG_NAME=$VITE_SUITE_ORG_NAME \
    VITE_SUITE_THEME=$VITE_SUITE_THEME \
    VITE_SUITE_APPS=$VITE_SUITE_APPS
COPY .npmrc package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY patches ./patches
COPY backend/package.json ./backend/package.json
COPY web/package.json ./web/package.json
RUN corepack enable && pnpm install --filter '*web' --frozen-lockfile
COPY web ./web
RUN pnpm --filter '*web' run build

FROM ${NGINX_IMAGE}
ARG BUILD_MARKER
LABEL org.dsa-signal.build-marker=$BUILD_MARKER
COPY web/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /src/web/dist /usr/share/nginx/html
EXPOSE 80
