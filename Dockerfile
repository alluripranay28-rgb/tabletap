# syntax=docker/dockerfile:1

# =====================================================================
# TableTap — the web app.
#
# Three stages so the image that ships carries neither the build toolchain
# nor the dependency tree: Next's standalone output bundles what the server
# actually imports, which is a fraction of node_modules.
# =====================================================================

FROM node:24-alpine AS deps
WORKDIR /repo
# Only the manifests, so this layer is cached until a dependency changes
# rather than on every source edit.
COPY package.json package-lock.json ./
COPY apps/web/package.json apps/web/
COPY apps/worker/package.json apps/worker/
COPY packages/shared/package.json packages/shared/
RUN npm ci


FROM node:24-alpine AS build
WORKDIR /repo
# npm workspaces hoist: `npm ci` in the deps stage puts every dependency in
# /repo/node_modules and gives no workspace a node_modules of its own, so
# this one COPY is the whole dependency tree. An earlier version of this
# file also copied /repo/apps/web/node_modules, a path npm never creates —
# the build failed on it the first time it was ever run, which is how a
# Dockerfile that is written but not built goes wrong.
COPY --from=deps /repo/node_modules ./node_modules
COPY . .

# Next inlines NEXT_PUBLIC_* at build time, so they have to be present here
# and not only at runtime. None of these is a secret — the anon key is
# designed to ship to browsers and RLS is what protects the data behind it,
# and the VAPID public key is what a browser needs in order to subscribe at
# all.
#
# The VAPID key was missing from this list until the deployment walkthrough:
# push-toggle.tsx reads it, so an image built without it would have shipped
# with the Alerts toggle permanently inert, and nothing would have errored.
# That is the failure mode of every build-time variable, which is why they
# are listed together here rather than discovered one at a time.
ARG NEXT_PUBLIC_SUPABASE_URL
ARG NEXT_PUBLIC_SUPABASE_ANON_KEY
ARG NEXT_PUBLIC_APP_URL
ARG NEXT_PUBLIC_VAPID_PUBLIC_KEY
ENV NEXT_PUBLIC_SUPABASE_URL=$NEXT_PUBLIC_SUPABASE_URL \
    NEXT_PUBLIC_SUPABASE_ANON_KEY=$NEXT_PUBLIC_SUPABASE_ANON_KEY \
    NEXT_PUBLIC_APP_URL=$NEXT_PUBLIC_APP_URL \
    NEXT_PUBLIC_VAPID_PUBLIC_KEY=$NEXT_PUBLIC_VAPID_PUBLIC_KEY

RUN npm run build --workspace @tabletap/web


FROM node:24-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production \
    PORT=3000 \
    HOSTNAME=0.0.0.0

# Not root. The app writes nothing to its own filesystem.
RUN addgroup -g 1001 -S nodejs && adduser -S -u 1001 -G nodejs tabletap

COPY --from=build --chown=tabletap:nodejs /repo/apps/web/.next/standalone ./
COPY --from=build --chown=tabletap:nodejs /repo/apps/web/.next/static ./apps/web/.next/static
COPY --from=build --chown=tabletap:nodejs /repo/apps/web/public ./apps/web/public

USER tabletap
EXPOSE 3000

# Readiness, not liveness: this touches the database, because a web server
# that cannot reach it should not be sent a guest.
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3000/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "apps/web/server.js"]
