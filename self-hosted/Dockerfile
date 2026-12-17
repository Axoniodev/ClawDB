FROM node:22.22.0-bookworm
WORKDIR /srv
COPY package*.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY prisma prisma
RUN ./node_modules/.bin/prisma generate
COPY . .
RUN node build.cjs && ./node_modules/.bin/tailwindcss -c tailwind.config.cjs --content './*.tsx' -i style.css -o public/style.css --minify
RUN chmod -R a+rX /srv/prisma /srv/public /srv/package.json /srv/server.cjs /srv/portable.cjs
USER node
CMD ["node","server.cjs"]
