FROM node:20-alpine
WORKDIR /app
COPY . .
RUN npm install --omit=dev
ENV PORT=8090
EXPOSE 8090
CMD ["node", "server.js"]
