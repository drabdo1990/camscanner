# camscanner

Browser document scanner. Open a photo, let it find the page, fine-tune the corners, get a flat scan. Everything runs locally in your browser; nothing is uploaded.

**Live:** https://drabdo1990.github.io/camscanner/

## Features
- Automatic edge detection (OpenCV.js) with draggable corners, a magnifier, and keyboard control (arrow keys, Shift for bigger steps)
- Live result preview while you adjust
- Looks: color, gray, black & white; rotate left/right
- Multi-page documents: "Add page & scan next", reorder or remove pages, one PDF for all pages (PNG/JPG export the current scan)
- Export PDF, PNG or JPG
- Choose photo, camera capture, drag-and-drop or paste
- Light, dark and system themes; keyboard and screen-reader friendly; respects reduced motion

## Run
    python -m http.server 8766 --bind 127.0.0.1
Open http://127.0.0.1:8766/ (a server is needed because the worker is a separate file). No build step.

## Layout
| File | Role |
|---|---|
| `index.html`, `css/styles.css` | Markup and design tokens (light/dark) |
| `js/app.js` | Wiring: inputs, theme, live preview, export |
| `js/editor.js` | Corner editor: canvas, outline, handles, magnifier |
| `js/scanner.js` | Promise API over the worker |
| `js/worker.js` | OpenCV: detection, perspective warp, filters, rotate (frees every Mat) |
| `js/pdf.js` | Dependency-free single-page PDF writer |
| `opencv.js` | OpenCV.js 4.x (Apache-2.0), bundled for offline use |

Detection approach ported from [mayuce/AndroidDocumentScanner](https://github.com/mayuce/AndroidDocumentScanner) (MIT).

## License
MIT (see LICENSE). `opencv.js` is Apache-2.0.
