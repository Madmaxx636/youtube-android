# YouTube for Android

An Android YouTube client for phones and tablets whose interface follows the official app's, running in a WebView, with the
YouTube side done in JavaScript on the device by [youtubei.js](https://github.com/LuanRT/YouTube.js).

> Unofficial. Not affiliated with, endorsed by or sponsored by YouTube or Google. YouTube and YouTube Music are trademarks of Google LLC.

## What it does

- **YouTube:** Home, Shorts, Subscriptions and You; voice search and search filters; channels and their Posts; playlists you
  can edit; comments (read, post, like); live chat (read only); transcripts; volume boost; video downloads that play without a connection; history that syncs with your account, picture-in-picture, full screen, SponsorBlock, captions. Settings has a search box,
  and Settings, Appearance changes the order of the tabs and buttons.
- **Music mode:** one tap on the note in the top bar turns the whole app into a YouTube Music style app (after the 2026 app):
  Home, Search (with Explore) and Library; album, playlist and artist pages; a now-playing screen with lyrics that follow the song, related songs
  and a queue you can reorder, with mood buttons and an autoplay switch; listening history; playback speed; your music library (save albums and playlists, like songs, subscribe to artists, make, edit
  and delete playlists); downloads that play without a connection; a sleep timer; background playback with lock-screen and
  notification controls.
- **Updates itself:** looks for a newer release on GitHub (at most every 12 hours, or Settings, Help and updates, Check for updates),
  checks the download against the release's SHA-256 and hands it to Android's installer, which asks before installing.
- **Check and repair** (Settings): tests the connection, whether YouTube asks this connection to prove it is not a bot,
  the sign-in, the video engine and the settings, and offers a fix for each problem.

## How it fits together

- `www/` is the app: `index.html` and the interface in `ui/` (`main.js` starts it; `nav.js` pages and tabs; `watch.js` player, mini player and sheets; `engine.js` playback; `screens/` the rest; `styles.css`), plus
  - `backend.js`: the desktop app's main process, ported to run in the page. It looks videos up, searches, reads comments and
    channels, signs in and reports watch history with youtubei.js. Signed in, stream addresses come from the sign-in's TV
    player first (much faster); otherwise, or if that fails, from yt-dlp, which runs on the phone
    (see below) with the same format choices as the desktop app; if yt-dlp is not available, youtubei.js's iOS client is the
    fallback, but YouTube only lets that play for about the first minute.
  - `boot.js`: provides `window.api` (what the desktop app's preload script gave the page) on top of `backend.js` and the native bridge.
  - `lib/youtubei.js`: youtubei.js 18.3.0, the browser build.
- `android/` is the shell (about 22 MB, arm64 only): one activity with a WebView that serves `www/` from the package's assets and does network requests
  for the page (`AndroidBridge.fetch`), so the browser's cross-origin rules do not get in the way. It also handles full screen
  video, picture-in-picture, the back button, YouTube links and the clipboard, the music notification (`MusicService`),
  downloads (`Downloads`, served back to the player from `/offline/`) and the app's own updater (`Updater`).
- `tools/rig/` is a test rig: it serves `www/` in a hidden, muted Electron window with a stand-in for the native bridge,
  for looking at the interface on a computer (it cannot play YouTube's streams).

## The video engine

YouTube hands out full-length stream addresses only to clients that carry a proof-of-origin token, which a plain request from
the app cannot get. yt-dlp deals with that, so the app bundles it through the
[youtubedl-android](https://github.com/yausername/youtubedl-android) library (a Python runtime plus yt-dlp inside the app).
The engine starts when the app starts, checks for a newer yt-dlp once a day, and can be updated by hand in Settings,
Help and updates or from Check and repair. Its state is shown in the same place.

Media requests to YouTube's video servers are answered by the shell in bounded 2 MB pieces (`MainActivity.media`), because
those servers refuse open-ended ranges, which is what a video element asks for.

## Building

Needs JDK 17 or 21 (a full JDK with `javac`) and the Android SDK (platform 35, build-tools 34 or newer).

```bash
cd android
./gradlew assembleRelease      # app/build/outputs/apk/release/app-release.apk (what releases ship)
./gradlew assembleDebug        # app/build/outputs/apk/debug/app-debug.apk (for testing: DevTools can attach to it)
```

A release build is signed with a key read from `~/.youtube-android-keystore/keystore.properties` (never committed) if there is one, and otherwise with the debug key, so that it installs over earlier versions.

## Android Auto

Music mode shows up in Android Auto: Home, Recent, Library and Downloads, the play controls, the up-next list and
"play …" by voice. The phone does the playing: if the app is not running, the car starts it in the background, which
takes a few seconds the first time.

Android Auto hides apps that did not come from the Play Store until you allow them, once, on the phone:

1. Open Android Auto's settings (in the phone's Settings, search for "Android Auto").
2. Scroll to Version and tap it until it says developer mode is on.
3. In the menu at the top right, open Developer settings and turn on **Unknown sources**.

## Not in this version yet

Cast, writing in live chat, and a release signing key (APKs are signed with the debug key, so each one installs over the last).

## Licence

GNU General Public License version 3 (`LICENSE`), because the app includes [youtubedl-android](https://github.com/yausername/youtubedl-android), which is GPL-3.0. Each release's source is the tag with the same version number. Releases up to 0.6.3 were labelled MIT; use 0.6.4 or later. The other components and their licences are listed in `THIRD-PARTY-NOTICES.md`.
