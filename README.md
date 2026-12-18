# camscanner

Browser document scanner (CamScanner-style). Open a photo, drag the detected corners, crop and straighten. Edge detection and the perspective warp run in a Web Worker using OpenCV.js; everything stays in the browser.

## Run

    python -m http.server 8766 --bind 127.0.0.1

Open http://127.0.0.1:8766/index.html. Click "Try sample" for a built-in test image.

`opencv.js` is the OpenCV.js 4.x build from docs.opencv.org (Apache-2.0), bundled so the app works offline.

Detection approach ported from [mayuce/AndroidDocumentScanner](https://github.com/mayuce/AndroidDocumentScanner) (MIT).

## License

MIT (see LICENSE). `opencv.js` is Apache-2.0.
