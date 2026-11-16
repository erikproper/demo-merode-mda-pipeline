# Multi-stage build for the TypeScript agents.
# Supports linux/amd64 and linux/arm64 (Raspberry Pi 4/5).
#
# Each service in docker-compose.yml sets its own CMD, e.g.:
#   node dist/demo-to-pim-agent.js

# Stage 1: compile TypeScript
FROM node:18-alpine AS builder

WORKDIR /app

COPY package*.json ./
RUN npm ci

COPY . .
RUN npx tsc

# Agents load schemas and test data via fs.readFileSync at runtime.
# After tsc, __dirname resolves to /app/dist - copy assets there too.
# The chmod guards against restrictive file modes on the build host (an exFAT
# mount reports 700), which COPY would otherwise carry into the runtime image
# where the unprivileged node user could not read them.
RUN cp schemas/*.json dist/schemas/ && \
    mkdir -p dist/tests && \
    cp tests/*.json dist/tests/ && \
    chmod -R a+rX dist

# Stage 2: lean runtime image (no devDependencies, no TypeScript toolchain)
FROM node:18-alpine

WORKDIR /app

COPY package*.json ./
RUN npm ci --omit=dev

COPY --from=builder /app/dist ./dist

USER node
