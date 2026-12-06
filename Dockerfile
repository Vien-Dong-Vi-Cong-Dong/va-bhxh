# Chạy được trên mọi nền tảng hỗ trợ container: VPS (Hostinger VPS…), Render, Railway, Fly.io, Google Cloud Run…
FROM node:22-slim
WORKDIR /app
COPY package.json bun.lock ./
RUN npm install -g bun && bun install --frozen-lockfile
COPY . .
RUN bun run build
ENV NODE_ENV=production
ENV PORT=3000
EXPOSE 3000
CMD ["node", "dist-server/server.js"]
