FROM node:22-alpine

WORKDIR /app

ENV PUPPETEER_SKIP_DOWNLOAD=true \
    PUPPETEER_EXECUTABLE_PATH=/usr/bin/chromium-browser

RUN apk add --no-cache chromium font-noto

COPY package*.json ./

RUN npm ci

RUN node -e "const puppeteer = require('puppeteer'); (async () => { const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'] }); try { const page = await browser.newPage(); await page.setContent('<p>PDF check</p>'); const pdf = Buffer.from(await page.pdf()); if (pdf.subarray(0, 5).toString() !== '%PDF-') throw new Error('Invalid PDF'); } finally { await browser.close(); } })().catch(error => { console.error(error); process.exitCode = 1; });"

COPY . .

RUN npm run build

EXPOSE 3000

COPY docker-entrypoint.sh /app/docker-entrypoint.sh
RUN chmod +x /app/docker-entrypoint.sh

CMD ["/app/docker-entrypoint.sh"]