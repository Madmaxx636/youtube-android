# YouTube for Android

An Android YouTube client for phones and tablets whose interface follows the official app's, running in a WebView, with the
YouTube side done in JavaScript on the device by [youtubei.js](https://github.com/LuanRT/YouTube.js).

## How it fits together

- `www/` is the app: `index.html` and the interface in `ui/` (`main.js` starts it; `nav.js` pages and tabs; `watch.js` player, mini player and sheets; `engine.js` playback; `screens/` the rest; `styles.css`), plus
  - `backend.js`: the desktop app's main process, ported to run in the page. It looks videos up, searches, reads comments and
    channels, signs in and reports watch history with youtubei.js. Stream addresses come from yt-dlp, which runs on the phone
    (see below) with the same format choices as the desktop app; if yt-dlp is not available, youtubei.js's iOS client is the
    fallback, but YouTube only lets that play for about the first minute.
  - `boot.js`: provides `window.api` (what the desktop app's preload script gave the page) on top of `backend.js` and the native bridge.
  - `lib/youtubei.js`: youtubei.js 18.3.0, the browser build.
- `android/` is the shell (about 22 MB, arm64 only): one activity with a WebView that serves `www/` from the package's assets and does network requests
  for the page (`AndroidBridge.fetch`), so the browser's cross-origin rules do not get in the way. It also handles full screen
  video, the back button, YouTube links and the clipboard.

## The video engine

YouTube hands out full-length stream addresses only to clients that carry a proof-of-origin token, which a plain request from
the app cannot get. yt-dlp deals with that, so the app bundles it through the
[youtubedl-android](https://github.com/yausername/youtubedl-android) library (a Python runtime plus yt-dlp inside the app).
The engine starts when the app starts, checks for a newer yt-dlp once a day, and can be updated by hand in Settings,
Video & audio, Troubleshooting. Its state is shown in Settings, About.

Media requests to YouTube's video servers are answered by the shell in bounded 2 MB pieces (`MainActivity.media`), because
those servers refuse open-ended ranges, which is what a video element asks for.

## Building

Needs JDK 17 or 21 (a full JDK with `javac`) and the Android SDK (platform 35, build-tools 34 or newer).

```bash
cd android
./gradlew assembleDebug        # app/build/outputs/apk/debug/app-debug.apk
```

A release build is signed with a key read from `~/.youtube-android-keystore/keystore.properties` (never committed).

## Not in this version yet

Downloads, SponsorBlock-style extras that need the desktop app's helper programs, the floating mini player window, the
stream cache proxy, background audio with a media notification, and picture-in-picture.
