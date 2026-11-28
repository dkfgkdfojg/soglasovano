FROM node:26-bookworm-slim

ENV NODE_ENV=production \
    PORT=4173 \
    HOST=0.0.0.0 \
    DB_PATH=/app/data/soglasovano.sqlite

WORKDIR /app

COPY package.json ./
COPY db.js maintenance.js server.js ./
COPY public ./public

RUN mkdir -p /app/data && chown -R node:node /app
USER node

EXPOSE 4173
VOLUME ["/app/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||4173)+'/').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "server.js"]
