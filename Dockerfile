FROM node:22-alpine
WORKDIR /app
COPY package.json ./
RUN npm install --omit=dev --no-audit --no-fund
COPY server.js ./
ENV HOST=0.0.0.0
ENV PORT=8787
ENV WS_PATH=/ws
EXPOSE 8787
CMD ["node", "server.js"]
