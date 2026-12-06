// Rend les SVG de dist/ en PNG (Chromium via Playwright). Usage : node export_png.cjs
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path');
const dist = path.join(__dirname, 'dist');
(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage({ deviceScaleFactor: 1 });
  for (const f of fs.readdirSync(dist).filter(n => n.endsWith('.svg') && !n.includes('themable'))) {
    const svg = fs.readFileSync(path.join(dist, f), 'utf8');
    const avatar = f.includes('avatar');
    const sizes = avatar ? [512, 180, 48, 32, 16] : [1600, 400];
    for (const w of sizes) {
      const vb = svg.match(/viewBox="([\d.\- ]+)"/)[1].split(/\s+/).map(Number);
      const h = Math.round(w * vb[3] / vb[2]);
      await page.setViewportSize({ width: w, height: h });
      await page.setContent(`<style>html,body{margin:0;background:transparent}svg{display:block;width:${w}px;height:${h}px}</style>${svg}`);
      await page.screenshot({ path: path.join(dist, f.replace('.svg', `-${w}.png`)), omitBackground: true });
    }
  }
  await browser.close();
})();
