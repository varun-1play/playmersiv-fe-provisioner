FROM node:22-alpine

# The API shells out to `docker` to run certbot and reload nginx, so it needs
# the docker CLI and the host's docker socket mounted in at runtime.
RUN apk add --no-cache docker-cli

WORKDIR /app

COPY package.json ./
RUN npm install --omit=dev

COPY src ./src

ENV NODE_ENV=production
EXPOSE 8080

CMD ["node", "src/index.js"]
