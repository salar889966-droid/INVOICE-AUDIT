FROM node:22-alpine
ENV NODE_ENV=production \
    PORT=3000 \
    DB_PATH=/data/carrieraudit.sqlite \
    DATA_DIR=/data
WORKDIR /app
COPY package.json package-lock.json ./
RUN mkdir -p /data /app/tests /app/scripts
COPY mvp ./mvp
COPY server.mjs.gz ./server.mjs.gz
COPY enquiries.mjs ./enquiries.mjs
COPY mvp/portal.html.gz ./mvp/portal.html.gz
COPY mvp/audit-engine.mjs.gz ./mvp/audit-engine.mjs.gz
COPY release ./release
COPY scripts/materialise-pilot-first-run.mjs ./scripts/materialise-pilot-first-run.mjs
COPY scripts/apply-sales-page.mjs ./scripts/apply-sales-page.mjs
RUN node -e "const fs=require('node:fs');const z=require('node:zlib');for(const [src,dst] of [['server.mjs.gz','server.mjs'],['mvp/portal.html.gz','mvp/portal.html'],['mvp/audit-engine.mjs.gz','mvp/audit-engine.mjs']]){fs.writeFileSync(dst,z.gunzipSync(fs.readFileSync(src)));fs.rmSync(src)}" \
    && node scripts/materialise-pilot-first-run.mjs \
    && node scripts/apply-pilot-bootstrap.mjs \
    && node scripts/apply-sales-page.mjs
EXPOSE 3000
CMD ["node","server.mjs"]
