FROM node:22-bookworm-slim

WORKDIR /app

ENV NODE_ENV=production
ENV PORT=4173
ENV HOST=0.0.0.0

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY apps/brand-studio ./apps/brand-studio
COPY apps/mcp-server ./apps/mcp-server
COPY apps/agent-skills ./apps/agent-skills
COPY packages ./packages

RUN mkdir -p /var/lib/radarmatrix/memory /var/lib/radarmatrix/sources \
  && chown -R node:node /app /var/lib/radarmatrix

USER node

EXPOSE 4173

HEALTHCHECK --interval=30s --timeout=10s --start-period=20s --retries=5 \
  CMD node -e "fetch('http://127.0.0.1:4173/api/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "apps/brand-studio/server.mjs"]
