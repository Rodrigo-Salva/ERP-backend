# Backend de Tendio (NestJS + Prisma). Se construye desde la carpeta backend/.
FROM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json .npmrc ./
RUN npm ci
COPY . .
RUN npm run prisma:generate && npm run build

FROM node:24-alpine
ENV NODE_ENV=production
WORKDIR /app
# pg_dump para los respaldos automáticos (BACKUP_AUTO_HOURS).
RUN apk add --no-cache postgresql17-client
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/dist ./dist
COPY --chown=node:node package.json ./
COPY --chown=node:node prisma ./prisma
COPY --chown=node:node config ./config
COPY --chown=node:node scripts ./scripts
RUN mkdir -p /app/backups && chown node:node /app/backups
USER node
EXPOSE 3000
# Aplica las migraciones pendientes y arranca. HOST=0.0.0.0 se define en docker-compose.
CMD ["sh", "-c", "npx prisma migrate deploy --config config/prisma/prisma.config.ts && node dist/main.js"]
