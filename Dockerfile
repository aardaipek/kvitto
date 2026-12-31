# The app has no dependencies: the image holds Node and the compiled sources.
FROM node:24-slim
WORKDIR /app
COPY package.json ./
COPY dist/src ./dist/src
COPY web ./web
RUN mkdir /data && chown node:node /data && chmod 700 /data
USER node
ENV NODE_ENV=production
CMD ["node", "dist/src/app/main.js"]
