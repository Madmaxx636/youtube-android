# YouTube for Android

An Android version of the YouTube Desktop app, for phones and tablets. It is the same interface (touch mode on), running in a
WebView, with the YouTube side done in JavaScript on the device by [youtubei.js](https://github.com/LuanRT/YouTube.js).

## How it fits together

- `www/` is the app: the desktop app's pages (`index.html`, `app.js`, `styles.css`, ...), plus
  - `backend.js`: the desktop app's main process, ported to run in the page. It looks videos up, searches, reads comments and
    channels, signs in and reports watch history. Streams come from youtubei.js (the iOS client hands out the addresses for
    every size; the Android client is the fallback) and play straight from YouTube.
  - `boot.js`: provides `window.api` (what the desktop app's preload script gave the page) on top of `backend.js` and the native bridge.
  - `lib/youtubei.js`: youtubei.js 18.3.0, the browser build.
- `android/` is the shell: one activity with a WebView that serves `www/` from the package's assets and does network requests
  for the page (`AndroidBridge.fetch`), so the browser's cross-origin rules do not get in the way. It also handles full screen
  video, the back button, YouTube links and the clipboard.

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
