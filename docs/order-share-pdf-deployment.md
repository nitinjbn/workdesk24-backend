# Order share PDF deployment

The Railway service builds the repository Dockerfile, which installs Alpine's Chromium
and fonts. The image sets `PUPPETEER_EXECUTABLE_PATH` to `/usr/bin/chromium-browser`
and disables Puppeteer's browser download. Its build also launches Chromium and checks
that it can generate a PDF.

Deployments must rebuild the image after Dockerfile changes. If Railway service variables
override `PUPPETEER_EXECUTABLE_PATH`, remove the override or set it to the installed path.
Local development without those variables continues to use Puppeteer's managed browser.
