# Changelog

## 0.1.1 (in progress)

- Bug reports: Settings, About has "Share a bug report" (the share sheet shows it before anything is sent), and Settings, General, Advanced has a shortcut to it. The report has the app version, Android version, phone model, processor, WebView version, memory, the video engine's state, whether you are signed in, your settings and the recent warnings, errors and crashes; IP addresses and tokens are removed.
- A log file in the app's storage (`logs/app.log`, about 1 MB at most, kept across restarts) records the page's and backend's warnings and errors, video engine problems, crashes of the app, and when the page's process is killed (the app then reloads itself instead of closing).

## 0.1.0 (in progress)

- First version of the Android app: the desktop interface in a WebView with the YouTube backend ported to run on the device.
- Network requests go through the native shell (gzip decoded there); video requests are answered in bounded 2 MB pieces because YouTube's video servers refuse open-ended ranges.
- The library's own player download (a 2.7 MB script it parses completely) is skipped; only the signature timestamp is taken from it, by pattern.
- Stream addresses come from yt-dlp running on the phone (youtubedl-android 0.18.1), with the desktop app's format choices; it updates itself daily and from Settings. Without it, youtubei.js's iOS client plays only about the first minute (YouTube's proof-of-origin rule), so it is only the fallback.
- Defaults for phones: touch mode always on, resolution 1080p ("highest" would pick 4K).
- Tested in a desktop Chromium with the same pages, a stand-in for the native shell and the desktop's yt-dlp as the engine: home, search, video page, 4K playback, seeking. Everything native (Java shell, the bundled yt-dlp) is untested.
- Not tried on a device yet: nothing here has run on a phone or tablet.
