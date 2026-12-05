FROM node:22-bookworm-slim

WORKDIR /app

# Install dependencies first for Docker layer caching
COPY package*.json ./
RUN if [ -f package-lock.json ]; then npm ci --legacy-peer-deps; else npm install --legacy-peer-deps; fi

# Install Playwright Chromium and required OS libraries
RUN npx playwright install --with-deps chromium

# Copy application source and build the frontend bundle
COPY . .
RUN npm run build

ENV NODE_ENV=production
ENV PORT=3000
ENV DATA_DIR=/app/data

EXPOSE 3000

CMD ["npm", "start"]
