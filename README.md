# camscanner

Browser document scanner. Open a photo, let it find the page, fine-tune the corners, and get a flat, clean scan, as a single image or a multi-page PDF. Everything runs locally in your browser; nothing is uploaded.

**Live:** https://drabdo1990.github.io/camscanner/

## Features
- **Live camera scanning:** the camera asks for up to 4K video (the capture is cropped from a full frame, so scans are much sharper than from a 1080p preview); the camera view outlines the document as it finds it and captures only that area, automatically once the page is held steady (or with the Capture button). The result is cropped and straightened to the document; the rest of the frame is ignored. A progress bar shows the hold, and "Keep scanning" adds each page and reopens the camera for the next one
- **Automatic edge detection** (OpenCV.js) with draggable corners and a 4x magnifier. Dragging is relative to where you touch (the corner never jumps) and slow drags move the corner only about a third of the finger's distance, so fine placement is easy; drag faster to cover distance. Swiping on the photo scrolls the page (only the corner dots capture touch). If you drag corners so the outline crosses itself it turns red and the preview keeps the last good crop
- **Live preview** of the straightened result while you adjust
- **Looks:** original, color, gray, black & white; rotate left/right. Color, gray and black & white first flatten the lighting (shadows and uneven light disappear, paper turns white, the yellow cast is removed from color scans), then darken the ink; very dim photos are lightly de-noised first
- **Multi-page documents:** add pages, reorder or remove them, export one PDF. Pages are saved on your device (IndexedDB) and restored when you reopen the page
- **Automatic rotation:** a photo or camera scan of a Latin-script text page that is sideways or upside down is turned upright (Rotate left/right still fixes it by hand). It only acts when it is confident; otherwise it leaves the page and, if it can tell the lines run sideways, says so
- **Export:** PDF, PNG or JPG
- **Input:** choose a photo, take one with the camera, or drag-and-drop / paste an image
- **Installable PWA:** install it from the browser (an Install app button appears when supported; on iOS use Share, then Add to Home Screen). Works fully offline once loaded
- **Themes:** light, dark, or system (follows your OS); choice is remembered
- **Accessible:** keyboard-operable corner handles, screen-reader labels, visible focus, reduced-motion support

## How to use
1. Click **Scan with camera** and point it at the page, or choose a photo (or click **Try a sample**). The camera needs permission and a secure page (HTTPS or localhost).
2. Check the outline. Drag a corner, or focus it and use the arrow keys (hold Shift for bigger steps). **Auto-detect** re-runs detection; **Whole photo** selects everything.
3. Pick a look and rotation in the result panel.
4. For more pages, click **Add page & scan next** and repeat. Use the arrows and trash buttons in the page strip to reorder or remove pages, or **Clear all** to start a new document.
5. Download as PDF, PNG or JPG.

The PDF button in the result panel exports every added page plus the scan on screen. PNG and JPG export only the scan on screen.

## Install as an app
- **Chrome / Edge / Android:** use the **Install app** button in the header (it appears when the browser allows it) or the browser's install option.
- **iOS Safari:** Share, then **Add to Home Screen**.

After the first online visit the app and the OpenCV engine are cached, so it opens and scans with no network. Saved pages stay on the device.

## Run locally
No build step and no dependencies to install. Serve the folder over HTTP, because the scanner runs in a separate worker file:

    python -m http.server 8766 --bind 127.0.0.1

Then open http://127.0.0.1:8766/. Opening `index.html` directly from disk will not work. The camera works on `localhost`/`127.0.0.1` and on HTTPS, not on plain HTTP over a network address.

## Deploy
It is a static site: GitHub Pages serves the `main` branch from the repo root, and any static host works. All paths are relative, so it also works from a sub-folder such as `/camscanner/`.

## Project layout
| File | Role |
|---|---|
| `index.html`, `css/styles.css` | Markup and design tokens (light/dark) |
| `js/app.js` | Wiring: inputs, theme, live preview, pages, export |
| `js/camera.js` | Live camera: stream, per-frame detection, outline, steady auto-capture |
| `js/editor.js` | Corner editor: canvas, outline, handles, magnifier |
| `js/scanner.js` | Promise API over the worker |
| `js/worker.js` | OpenCV work: detection (several edge maps, each candidate scored by area and edge support on all four sides), perspective warp, filters, rotate. Frees every `Mat` |
| `js/store.js` | Saves and restores the page list (IndexedDB) |
| `js/pdf.js` | Dependency-free multi-page PDF writer (one JPEG per page) |
| `manifest.webmanifest`, `icons/` | Web app manifest and icons (any + maskable) |
| `sw.js` | Service worker: caches the app and OpenCV for offline use; network first, cache fallback |
| `opencv.js` | OpenCV.js 4.x (Apache-2.0), bundled so the app works offline |

## Limits
- Pages are saved in this browser's IndexedDB on this device only (never uploaded). Clearing site data or using a private window loses them; the whole list is rewritten on each change, so very long documents get slow.
- Photos are downscaled to 4000px on the longest side. Each exported PDF page is a JPEG (quality 0.92).
- Auto-capture waits for the corners to stay within about 1.2% of the frame diagonal for 0.9 s, seen at least 4 times, moving slowly, with the document in focus (its sharpness has stopped rising; it captures anyway after 2.5 s). Hand tremor is fine, panning or moving closer restarts the hold, and a missed detection or two does not. On slow phones detection drops to a smaller image. Turn auto-capture off to capture manually. Phones that support it get a short vibration on capture.
- Detection looks for a single, mostly rectangular page. If it misses, set the corners by hand.
- Detection is tuned on synthetic scenes only (see Tests); real photos may behave differently.
- Offline caching is by the service worker. When you ship a change, bump `CACHE` in `sw.js` only if you add or remove files (edited files refresh on their own).
- **Shared origin:** on `github.io/<user>` every project shares one Cache Storage. `sw.js` only deletes caches starting with `camscanner-`. Another project's service worker that deletes every cache it does not recognise will also delete this app's offline cache; the app then re-downloads what it needs (about 11 MB for OpenCV) on the next online visit.
- The lighting flattening assumes mostly paper. Large mid-tone photos or colored blocks on a page can wash out; use Original for those. Faint pencil or very pale ink can drop out in black & white.
- Automatic rotation needs roughly 400+ letters of Latin text. Arabic and other joined-up scripts, short notes, forms and mostly-digit pages are not turned (it may still say the page looks sideways). It measures the line axis with character-sized blobs, so a page that is mostly photo or barcode is skipped.
- Needs a modern browser with Web Workers and `createImageBitmap`.

## Tests
`tests/camera.html` simulates a phone camera feeding the real app (hand sway, panning, autofocus hunting, moving closer, a slow device, shaking) and checks that auto-capture waits for each and fires soon after the camera settles, and that with Keep scanning a page left in view is saved once (the next one is taken after it leaves). Currently 7 / 7; the hand-sway row captures in about 1.2 s (16 of 16 runs, limit 3 s). `?only=N&rep=R` repeats one row R times to measure how often it passes. It uses a synthetic feed, not a real camera.

`tests/orient.html` rotates text pages (four Latin fonts, a barcode label, a table, Arabic) by 0/90/180/270 degrees, flat and also as tilted photos on a desk with corners from the real detector, and checks the turn the app reports: it must be right or unsure, never wrong. Currently 21 / 24 flat and 10 / 12 photo-like right, the rest unsure (tables, monospace and some serif text), 0 wrong (Arabic is informational and comes out unsure). Unsure means the page is left as it is.

`tests/filters.html` runs the looks on five synthetic phone-style photos of a text page (even light with a yellow cast, strong gradient, hard shadow, dim and noisy, corner shadow) against a known ink mask and checks paper whiteness and evenness, ink darkness, and for black & white how much ink is kept versus how much paper turns black. Currently 20 / 20 (the unprocessed original passes only its own trivial check). It is synthetic, not real photos.

`tests/detect.html` is a detection benchmark: 14 synthetic scenes at two sizes (low contrast, white on white, clutter, shadows, noise, blur, rotation and perspective, small and large pages, a skewed box flap next to a small page) with known corners. A case passes when every corner is within 3% of the image diagonal. Serve the repo and open `/tests/detect.html`; the page reports `passed / total` and draws any failures. Currently 28 / 28.

## Credits and license
Detection approach ported from [mayuce/AndroidDocumentScanner](https://github.com/mayuce/AndroidDocumentScanner) (MIT).

MIT (see `LICENSE`). `opencv.js` is Apache-2.0.
