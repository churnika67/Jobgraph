# Build stage: compile TypeScript.
FROM node:22-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN npm run build

# Runtime stage: production dependencies and compiled JavaScript only.
FROM node:22-slim
WORKDIR /app
ENV NODE_ENV=production PORT=4000 MALLOC_ARENA_MAX=2
COPY package.json package-lock.json ./
# The ONNX runtime ships GPU and other-platform builds; this server runs on CPU only.
RUN npm ci --omit=dev \
 && cd node_modules/onnxruntime-node/bin/napi-v3 \
 && rm -rf darwin win32 linux/x64/libonnxruntime_providers_cuda.so linux/x64/libonnxruntime_providers_tensorrt.so
COPY --from=build /app/dist ./dist
COPY migrations ./migrations
COPY data ./data
COPY models ./models
COPY scripts/fetch-model.mjs ./scripts/
RUN node scripts/fetch-model.mjs
USER node
EXPOSE 4000
CMD ["node", "--max-old-space-size=200", "dist/index.js"]
