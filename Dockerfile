FROM node:20-alpine

WORKDIR /app
ENV NODE_ENV=production \
    PORT=80 \
    TZ=Asia/Seoul \
    DATA_DIR=/app/data

COPY package.json version.json ./
COPY src ./src

RUN mkdir -p /app/data

EXPOSE 80
HEALTHCHECK --interval=30s --timeout=5s --retries=3 --start-period=15s \
  CMD wget -qO- http://127.0.0.1:80/api/healthz || exit 1

CMD ["node", "src/server.js"]
