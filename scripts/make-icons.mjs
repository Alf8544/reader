// Draws the app icon and splash images that @capacitor/assets turns into all Android sizes.
import sharp from 'sharp';
import fs from 'node:fs';

fs.mkdirSync('assets', { recursive: true });
const book = (scale) => `
  <g transform="translate(512 512) scale(${scale}) translate(-512 -512)">
    <path d="M512 330 C 440 290, 340 280, 250 300 L 250 700 C 340 680, 440 690, 512 730 Z" fill="#fff"/>
    <path d="M512 330 C 584 290, 684 280, 774 300 L 774 700 C 684 680, 584 690, 512 730 Z" fill="#f6efe6"/>
    <path d="M512 330 L 512 730" stroke="#c26a2b" stroke-width="10"/>
    <path d="M300 380 C 360 370, 420 372, 470 390 M300 440 C 360 430, 420 432, 470 450 M300 500 C 360 490, 420 492, 470 510 M554 390 C 604 372, 664 370, 724 380 M554 450 C 604 432, 664 430, 724 440 M554 510 C 604 492, 664 490, 724 500" stroke="#d9c3ad" stroke-width="12" stroke-linecap="round" fill="none"/>
  </g>`;
const bg = `<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#d27a36"/><stop offset="1" stop-color="#7a4118"/></linearGradient></defs><rect width="1024" height="1024" fill="url(#g)"/>`;
const svg = inner => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">${inner}</svg>`);

await sharp(svg(bg + book(1))).png().toFile('assets/icon-only.png');
await sharp(svg(book(0.72))).png().toFile('assets/icon-foreground.png');
await sharp(svg(bg)).png().toFile('assets/icon-background.png');
const splash = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="2732" height="2732"><rect width="2732" height="2732" fill="#fbfaf7"/><g transform="translate(1366 1366) scale(0.6) translate(-512 -512)"><rect width="1024" height="1024" rx="220" fill="#c26a2b"/>${book(1)}</g></svg>`);
await sharp(splash).png().toFile('assets/splash.png');
await sharp(splash).png().toFile('assets/splash-dark.png');
console.log('icons drawn');
