FROM node:24-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY server.js notifications.js http.js ./
COPY public/ ./public/
USER node
CMD ["node", "server.js"]
