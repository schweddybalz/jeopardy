FROM node:22-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY . .
ENV PORT=8095 DATA_DIR=/app/data
EXPOSE 8095
CMD ["node", "server.js"]
