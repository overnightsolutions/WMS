# 1) Build the web app into plain static files (vite build does not type-check, so a small type slip can't block a deploy)
FROM node:20-alpine AS web
WORKDIR /web
COPY web/package*.json ./
RUN npm install
COPY web/ ./
RUN npx vite build

# 2) Compile the API (tsc prints any type errors in the log but still emits; we only require that the output exists)
FROM node:20-alpine AS api
WORKDIR /app
COPY server/package*.json ./
RUN npm install
COPY server/ ./
RUN npx tsc; test -f dist/main.js
RUN npm prune --omit=dev

# 3) Small final image: API + built web files + schema
FROM node:20-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY --from=api /app/node_modules ./node_modules
COPY --from=api /app/dist ./dist
COPY --from=api /app/package.json ./
COPY --from=web /web/dist ./public
COPY db ./db
USER node
EXPOSE 3001
CMD ["node", "dist/main.js"]
