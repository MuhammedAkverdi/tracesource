FROM node:20-alpine
WORKDIR /opt/trace/server
COPY package.json .
COPY src/ ./src/
RUN chown -R node:node /opt/trace
USER node
CMD ["node", "src/index.js"]
