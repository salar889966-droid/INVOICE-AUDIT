FROM node:22-alpine
ENV NODE_ENV=production \
    PORT=3000 \
    DB_PATH=/data/carrieraudit.sqlite \
    DATA_DIR=/data
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
RUN mkdir -p /data
COPY mvp ./mvp
COPY server.mjs enquiries.mjs estimator.mjs invoices.mjs backup.mjs mail.mjs billing.mjs origin.mjs ./
EXPOSE 3000
CMD ["node","server.mjs"]
