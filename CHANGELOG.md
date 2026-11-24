# Changelog

## 0.1.0 (in progress)

- First version of the Android app: the desktop interface in a WebView with the YouTube backend ported to run on the device.
- Network requests go through the native shell (gzip decoded there); video requests are answered in bounded 2 MB pieces because YouTube's video servers refuse open-ended ranges.
- The library's own player download (a 2.7 MB script it parses completely) is skipped; only the signature timestamp is taken from it, by pattern.
- Stream addresses come from yt-dlp running on the phone (youtubedl-android 0.18.1), with the desktop app's format choices; it updates itself daily and from Settings. Without it, youtubei.js's iOS client plays only about the first minute (YouTube's proof-of-origin rule), so it is only the fallback.
- Not tried on a device yet: nothing here has run on a phone or tablet.
