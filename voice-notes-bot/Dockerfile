FROM node:22-bookworm-slim

# ffmpeg converts the recorded audio before it is sent for transcription.
RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg ca-certificates \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY package.json package-lock.json* ./
RUN npm ci --omit=dev || npm install --omit=dev
COPY src ./src

ENV NODE_ENV=production
CMD ["node", "src/index.js"]
