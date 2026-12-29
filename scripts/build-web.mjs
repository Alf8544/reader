// Builds the app's web folder (www/) from src/index.html — the same page as the Claude artifact —
// swapping internet resources for copies bundled inside the app so it works offline.
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const out = path.join(root, 'www');
const nm = p => path.join(root, 'node_modules', p);
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(path.join(out, 'lib'), { recursive: true });

// PDF engine
for (const f of ['pdf.min.js', 'pdf.worker.min.js']) fs.copyFileSync(nm('pdfjs-dist/build/' + f), path.join(out, 'lib', f));

// Fonts (Literata for reading, Inter for menus)
let fontCss = '';
for (const [pkg, files] of [['literata', ['400.css', '600.css', '400-italic.css']], ['inter', ['400.css', '500.css', '600.css']]]) {
  const dir = nm('@fontsource/' + pkg);
  fs.cpSync(path.join(dir, 'files'), path.join(out, 'fonts', pkg, 'files'), { recursive: true });
  for (const f of files) {
    let css = fs.readFileSync(path.join(dir, f), 'utf8');
    css = css.replace(/url\(\.\/files\//g, `url(fonts/${pkg}/files/`).replace(/font-family:\s*'[^']*'/g, `font-family: '${pkg === 'literata' ? 'Literata' : 'Inter'}'`);
    fontCss += css + '\n';
  }
}
fs.writeFileSync(path.join(out, 'fonts.css'), fontCss);

// Page
// the reader is kept in parts (GitHub's upload limit); join them back into one page
const rd = f => fs.readFileSync(path.join(root, 'src', f), 'utf8');
let html = rd('page.html').replace('/*READER_CSS*/', () => rd('reader.css')).replace('/*READER_JS*/', () => rd('reader-1.js') + rd('reader-2.js'));
const must = (from, to) => { if (!html.includes(from)) throw new Error('build-web: expected text not found: ' + from.slice(0, 80)); html = html.split(from).join(to); };
html = html.replace(/<link rel="preconnect"[^>]*>\n?/g, '');
html = html.replace(/<link href="https:\/\/fonts\.googleapis\.com[^>]*>/, '<link href="fonts.css" rel="stylesheet">');
must('https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js', 'lib/pdf.min.js');
must("'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js'", "new URL('lib/pdf.worker.min.js', location.href).href");
must('</body>', '<script src="app.js"></script>\n</body>');
if (/https:\/\/(cdnjs|fonts\.g)/.test(html)) throw new Error('build-web: an internet resource is still referenced');
fs.writeFileSync(path.join(out, 'index.html'), html);
fs.copyFileSync(path.join(root, 'scripts', 'app.js'), path.join(out, 'app.js'));
console.log('www/ built');
