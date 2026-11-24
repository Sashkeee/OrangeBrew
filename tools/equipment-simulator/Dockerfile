FROM node:22-alpine
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY src ./src
RUN mkdir -p /app/.local && chown -R node:node /app/.local
USER node
EXPOSE 4010
CMD ["node", "src/index.js"]
