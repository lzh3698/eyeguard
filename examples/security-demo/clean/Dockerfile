FROM node:24-alpine
USER node
WORKDIR /app
COPY --chown=node:node src ./src
CMD ["node", "src/app.js"]
