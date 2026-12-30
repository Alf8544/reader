// Draws the app icon ("Ocean + highlight") and splash images that @capacitor/assets turns into all Android sizes.
import sharp from 'sharp';
import fs from 'node:fs';

fs.mkdirSync('assets', { recursive: true });
const gradient = `<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#2af598"/><stop offset=".55" stop-color="#009efd"/><stop offset="1" stop-color="#3a2fb8"/></linearGradient></defs><rect width="1024" height="1024" fill="url(#g)"/>`;
const book = (scale) => `
  <g transform="translate(512 512) scale(${scale}) translate(-512 -530)">
    <ellipse cx="512" cy="770" rx="250" ry="26" fill="rgba(0,0,0,.18)"/>
    <path d="M512 340 C 440 300, 340 290, 250 310 L 250 720 C 340 700, 440 710, 512 750 Z" fill="#ffffff"/>
    <path d="M512 340 C 584 300, 684 290, 774 310 L 774 720 C 684 700, 584 710, 512 750 Z" fill="#f2f7ff"/>
    <path d="M512 340 L 512 750" stroke="#3a7bd5" stroke-width="10"/>
    <path d="M300 400 C 360 390, 420 392, 470 410 M300 460 C 360 450, 420 452, 470 470 M300 520 C 360 510, 420 512, 470 530 M554 410 C 604 392, 664 390, 724 400 M554 470 C 604 452, 664 450, 724 460 M554 530 C 604 512, 664 510, 724 520" stroke="#c9d8ee" stroke-width="12" stroke-linecap="round" fill="none"/>
    <rect x="545" y="442" width="190" height="40" rx="10" fill="#ffe14d" opacity=".95" transform="rotate(-4 640 462)"/>
    <path d="M560 456 C 610 440, 668 438, 724 448" stroke="#7a8db0" stroke-width="12" stroke-linecap="round" fill="none"/>
  </g>`;
const svg = (inner, size = 1024) => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">${inner}</svg>`);

await sharp(svg(gradient + book(1))).png().toFile('assets/icon-only.png');
await sharp(svg(book(0.72))).png().toFile('assets/icon-foreground.png');   // Android crops round/squircle shapes: keep the book in the safe middle
await sharp(svg(gradient)).png().toFile('assets/icon-background.png');
const splash = (bg) => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="2732" height="2732"><rect width="2732" height="2732" fill="${bg}"/><g transform="translate(1366 1366) scale(0.55) translate(-512 -512)"><clipPath id="c"><rect width="1024" height="1024" rx="230"/></clipPath><g clip-path="url(#c)">${gradient}${book(1)}</g></g></svg>`);
await sharp(splash('#fbfaf7')).png().toFile('assets/splash.png');
await sharp(splash('#131313')).png().toFile('assets/splash-dark.png');
console.log('icons drawn');
