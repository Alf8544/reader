# Pocket Reader

A Kindle-style PDF reader for Android: reflowed text, adjustable size and theme, highlights, and it remembers where you were.

## Install on your phone

1. On your Android phone, open the newest release:
   **https://github.com/Alf8544/reader/releases/latest/download/PocketReader.apk**
2. Open the downloaded file. Android will ask to allow installs from your browser or file manager the first time — allow it.
3. Tap **Install**. New versions install over the old one; your books and highlights stay.

## How it's built

- `src/` — the reader itself (the same page as the Claude artifact), split into `page.html`, `reader.css` and `reader-1.js` + `reader-2.js`.
- `scripts/build-web.mjs` — bundles the PDF engine and fonts into the app so it works offline.
- `scripts/app.js` — Android extras (the Back button steps out of menus and books).
- `.github/workflows/build-apk.yml` — every push to `main` builds a new APK on GitHub and attaches it to a release.
- The signing key is kept in the repository secret **ANDROID_KEYSTORE** (Settings → Secrets and variables → Actions), not in the files, so it stays private even though the repository is public. It must stay the same so new versions install over old ones.
