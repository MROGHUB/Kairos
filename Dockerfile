FROM node:26-alpine
RUN apk add --no-cache su-exec
ENV NODE_ENV=production APPDATA_DIR=/appdata PORT=8090 PUID=1000 PGID=1000
WORKDIR /app
# No runtime dependencies to install.
COPY package.json LICENSE ./
COPY server ./server
COPY public ./public
COPY --chmod=755 docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
RUN mkdir -p /appdata
VOLUME ["/appdata"]
EXPOSE 8090
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8090)+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
ENTRYPOINT ["docker-entrypoint.sh"]
CMD ["node", "server/index.js"]
