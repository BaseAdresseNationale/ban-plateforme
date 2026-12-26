ARG NODE_VERSION
FROM node:${NODE_VERSION}-alpine AS native
WORKDIR /app
RUN apk add --no-cache python3 make g++
COPY . .
# pnpm deploy peut avoir copié un binaire macOS ou glibc. Recompiler pour musl
# avec les dépendances du lockfile et les en-têtes de l'image cible.
RUN cd node_modules/.pnpm/sqlite3@*/node_modules/sqlite3 \
    && node ../node-gyp/bin/node-gyp.js rebuild --nodedir=/usr/local \
    && node -e "require('./')" \
    && rm -rf build/Release/obj*

FROM node:${NODE_VERSION}-alpine
WORKDIR /app
COPY --from=native /app ./
RUN mkdir -p data
USER node
CMD ["node", "dist/index.js"]
