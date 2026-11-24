# Changelog

## 0.1.0 (in progress)

- First version of the Android app: the desktop interface in a WebView with the YouTube backend ported to run on the device.
- Network requests go through the native shell (gzip decoded there); video requests are answered in bounded 2 MB pieces because YouTube's video servers refuse open-ended ranges.
- The library's own player download (a 2.7 MB script it parses completely) is skipped; only the signature timestamp is taken from it, by pattern.
- Known problem: playback without signing in stops after about a minute. YouTube now hands out full-length stream addresses only to clients that carry a proof-of-origin token (or to the signed-in TV client). Needs a decision on how to get streams (see README).
