FROM node:24-alpine@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund && mkdir /data && chown node:node /data
COPY *.js ./
COPY public/ public/
# COPY preserves a private checkout's 0600 files and 0700 directories.
# Keep packaged code root-owned and readable by the unprivileged server.
RUN chmod 0644 package.json package-lock.json ./*.js && chmod -R a+rX,go-w public
ENV NODE_ENV=production VERITAS_DATA=/data/workspace
USER node
HEALTHCHECK --interval=10s --timeout=4s --start-period=5s --retries=3 CMD ["node","-e","fetch('http://127.0.0.1:'+(process.env.PORT||7030)+'/api/personal').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
CMD ["node","server.js","--container"]
