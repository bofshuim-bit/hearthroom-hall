FROM node:24-bookworm-slim

WORKDIR /app
ENV NODE_ENV=production

COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY src ./src
COPY public ./public
COPY README.md ./
COPY docs ./docs
COPY .env.example ./

RUN mkdir -p /app/data && chown -R node:node /app/data
USER node

EXPOSE 8787
ENV HOST=0.0.0.0 PORT=8787 DB_PATH=/app/data/hall.sqlite
CMD ["node", "src/index.js"]
