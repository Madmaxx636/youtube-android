# Changelog

## 0.9.0

The missing features in Music, and settings that are easier to find.

Settings:

- Settings has a search box. Type what you are after ("dark mode", "captions", "not playing") and the matching settings appear, ready to change.
- The settings pages are reorganized into App, Watching and More, and each option has one home. Check and repair, updating the video engine, updates and the bug report are together under Help and updates; history, backup and restore under Privacy and data; data saver and battery saver on the same page as video quality.
- New switches for things the app already did but that could not be changed: resuming a video where you stopped, remembering the playback speed, and picture-in-picture when you leave the app. Volume boost and audio language are on a new Audio page.
- Reset all settings, which keeps your account, history and subscriptions.
- Pictures ease in instead of popping into place, buttons show when they are pressed, and on a tablet the settings no longer stretch across the whole screen.

Music:

- Lyrics light up line by line as the song plays. Tap a line to jump to it.
- Up next has the Popular, Discover, Deep cuts and mood buttons, and an Autoplay switch.
- Library has a History of what you played on this phone.
- The queue and your place in it are still there after the app is closed.
- Playback speed, from the player's menu. Music no longer picks up the speed you had set for videos.
- New playlists can be private, unlisted or public.
- Fixed: when songs could not be played the app skipped through the whole queue; it now stops after three.

## 0.8.4

- Fixed: the suggested videos were missing from the page under a video (since 0.2.4). They are back, and on a wide screen they sit beside the video again.
- Fixed: tapping a Short before the Shorts tab had ever been opened could show a different Short.
- When YouTube cannot be reached, the home page now says so instead of "Nothing here yet".
- The app no longer holds on to screens you have left. Every video, channel, search, album and playlist page you had opened stayed in memory until the app was closed.
- The interface no longer stalls while video is loading ahead on a slow connection, and parts already saved play without waiting for the network. A server answering with too little could hang a video for good; it is now reported as an error.
- A download that was running when the app was swiped away is picked up by the reopened app instead of being started a second time into the same file.
- The video read-ahead files (up to a few hundred MB) are given back when the app closes, and the downloaded update file is deleted once Android has its copy.
- Releases are now built as release builds instead of debug builds. The app is about 1 MB smaller, and it can no longer be inspected over USB debugging, which gave access to its data, including the sign-in. It is signed with the same key as before, so it installs over the earlier versions.
- Internal: unused code and icons, much of it left over from the desktop app, are removed.

## 0.8.3

- The description shows the date a video was uploaded ("Nov 10, 2014") in place of "12 years ago", both under the title and in the description sheet.
- Fixed: with a resolution limit such as the 1080p that new installs start on, vertical videos such as Shorts were held to a much lower one (1080p gave 480p). The limit now goes by the shorter side.
- Fixed: when YouTube refused the anonymous player, the description, channel name and view count came up empty.
- Fixed: suggested videos showed no view count. YouTube now sends it without the word "views", which the app relied on.

## 0.8.2

- Stream addresses are now tried once before the player gets them. YouTube sometimes hands out an address and then refuses it (HTTP 403), and an address from an old yt-dlp can serve only the first megabyte of the sound and the first few of the picture and then refuse the rest, so a first-bytes check always passes. The check asks for the last two bytes of each file. When yt-dlp's addresses are refused, the app asks another way: the other lookup (also tried the same way), then the plain 360p stream with sound from the tv_simply, android_vr, mweb and web_safari clients in turn, giving up on that search after 40 seconds. The 360p stream is announced on screen and remembered for two minutes only. If nothing works, the message says YouTube refused the addresses and that it often passes after a few minutes.
- A video or song whose sound the player cannot decode ("no supported streams", for example a Dolby track) now asks for another sound format straight away, with the picture unchanged, instead of retrying the same address and then looking the video up again. This also covers Music, which plays sound alone. The format that failed is left out of the next lookup (yt-dlp, the signed-in TV lookup and the other lookup alike), up to four times for a video.
- Look-ahead lookups (the next video, the first videos of a list) check their addresses too, but leave the other ways to the real request instead of spending a phone's time on them.
- The log lines for playback (adb logcat) now name the format picked for the picture and the sound and say why the player refused one; a refused address is a warning in the app's log, naming its format, kind and YouTube client.
- Internal: the check lives in its own file (`www/streamcheck.js`) with tests (`tools/rig/streamcheck.test.mjs`), and the test rig can run a real yt-dlp (`RIG_YTDLP`) so the whole lookup can be tried on a computer.

## 0.8.1

- The sound pick now skips Dolby tracks (AC-3 and E-AC-3) and prefers stereo AAC or Opus, in the yt-dlp lookup and in the signed-in TV lookup. For videos with surround sound YouTube offers those at the highest bitrate, and picking by bitrate chose them; on the desktop app that left videos without any sound. It has not been seen failing on the phone, but a player that cannot decode Dolby would fail the same way. A sound format set in Settings still wins.
- Fixed: a playlist's header read "182 videos videos".
- Fixed: tapping a Short to pause or play it could log an error when the video would not start.
- The in-app updater is safer on Android 8 to 12: the install result is accepted only with a secret that belongs to that update, so another app cannot send a forged one (the updater's own check, Android Lint, flagged it as an error). Android 13 and newer already refused those.
- The video engine only accepts the yt-dlp options the app really uses (and a YouTube watch address), instead of refusing a list of dangerous ones.
- Covers for downloads and Android Auto, and the video files saved for offline use, are only fetched from YouTube's own servers; the check now reads an address the same way the connection does, so an address written to look like one of them cannot pass.
- The play, pause and next buttons on the notification pass their command to the page the same way every other line is passed.

## 0.8.0

- Android Auto: music mode appears in the car, with Home, Recent, Library and Downloads, playback controls, the up-next list and "play …" by voice. It starts from the car even when the app is not open. Android Auto hides apps from outside the Play Store until you allow them: in its settings, tap Version until developer mode turns on, then open Developer settings and turn on Unknown sources.
- Music pauses when headphones are unplugged or the car disconnects, instead of carrying on through the phone speaker.
- Download videos to watch without a connection, in 1080p, 720p or 360p. They are kept inside the app; find them under You, Downloads.
- Live streams have their chat (read only).
- Channel pages have a Posts tab with pictures, polls, videos and each post's comments.
- Your playlists: rename and delete them, remove videos from them, and make new ones from the Playlists page or the Save menu.
- Search filters (in the menu on the results page): type, upload date, duration, features and sort order.
- Transcripts: open a video's description and choose Show transcript. Tap a line to jump to it.
- Volume boost, up to +12 dB, in the player's settings. It is off unless you turn it on.
- Voice search, using your phone's speech recognition.
- The Shorts tab follows YouTube's own "up next" list instead of search results.
- Fixed: movies did not appear in search results.

## 0.7.1

- Fixed: the "Under 4 minutes" search filter did not filter anything. It now works, and is called "Under 3 minutes" to match the length YouTube offers.
- Fixed: Shorts could play long videos, some of them hours long: as the first video in the Shorts tab, and as the rest of the feed when YouTube sent no list of its own.

## 0.7.0

Features adapted from how SmartTube does them:

- Video menu: Not interested and Don't recommend channel (YouTube is told when it offers that for the video; either way it is hidden on this phone), Play without history, Mark as watched, and Remove from watch history on the History page. Blocked channels drop out of Home, Search, suggestions and Subscriptions; undo in Settings, Content and extras, Blocked channels.
- DeArrow (off unless you turn it on): crowd-written titles and thumbnails instead of clickbait.
- Dislike counts under videos, estimated by Return YouTube Dislike.
- Speed and captions are remembered for each channel.
- Back up your settings and blocked channels as text, and restore them (Settings, Content and extras). The sign-in is never included.
- Sturdier playback: a video that will not start (or fails twice) is looked up a different way, a failure in the last few seconds counts as the end instead of restarting, repeated retries wait longer, and the app waits when YouTube's servers ask it to.

## 0.6.4

- Licensing: the app is now released under the GNU GPL version 3 (it was labelled MIT, which did not fit the GPL-licensed youtubedl-android library it includes). Third-party licences and notices are in `THIRD-PARTY-NOTICES.md` and inside the APK. Nothing about how the app works changes.

## 0.6.3

- Updated the build: Android Gradle Plugin 9.5.3 (was 9.2.1), Gradle 9.9.3 (was 9.6.0) and AndroidX WebKit 1.18.0 (was 1.12.1). yt-dlp's library and youtubei.js were already the newest.
- Removed unused music-mode styles left over from the first layout.

## 0.6.2

- Music mode Library and "Save to playlist" now include all your own playlists. YouTube Music's library page leaves out playlists you just made (and many made on YouTube), so a new playlist never showed up; your own playlists now come from your account's list, newest first.

- Music mode: songs on some album pages showed "N/A" instead of the artist.
- Songs get their small "downloaded" mark as soon as the download finishes (and lose it when it is removed), without reopening the page.
- Check and repair: the text at the top was partly hidden under the header.

- Music mode: the Podcasts chip on Home (and in Moods & genres) opened an empty page; it now opens the Podcasts page.
- Library, Songs lists all your liked songs: 90 at a time with a Show more button (it stopped at the first 90).

## 0.6.1

- Sharper artwork in music mode: songs that come from music videos used a small wide video picture (400×225) stretched into the big square artwork. The now-playing artwork and the album, playlist and artist headers now use the full-size picture (falling back step by step if it is missing), lists use 640×480, and album covers are asked for at the size they are shown. Checked on a phone: no blurry pictures left on Home, Search, Library, album, artist or now playing.
- Songs from music videos now show the artist (it was blank under the title on the player).

## 0.6.0

- Music mode redone after the current YouTube Music app:
  - Home, Search and Library along the bottom. Search opens with your recent searches, New releases, Charts, Moods & genres and Podcasts tiles, and the Explore shelves below (Explore is folded into Search, as in the app).
  - Album and playlist pages lead with large artwork over a blurred copy of it, the title, description and artist, then Download, Save to library and Share buttons and a big Play button (and Shuffle on playlists). Artist pages open on a full-width photo with Subscribe, Radio and Play, and Top songs with Play all.
  - The now-playing screen follows the 2026 layout: artwork, title and artist, the controls above the seek bar, then Like/Dislike, Save, Lyrics, Download and Share chips, with "Up next" at the bottom. Swipe the artwork or the mini player sideways to skip, down to close.
  - The queue shows where it is playing from, can be saved as a playlist, and its songs can be dragged into a new order (or long-pressed to remove).
  - Search results lead with a Top result card.
- Your library from music mode: save and remove albums and playlists (bookmark), like songs, subscribe to artists, save songs (or a whole album, playlist or queue) to a playlist, make new playlists, remove songs from your own playlists and delete them. Library has Playlists, Songs, Albums, Artists and Downloads chips, Recent activity or A–Z order, and a grid or list view.
- Downloads: download a song, or a whole album or playlist, from its menu or its Download button. Songs are saved on the phone with their cover and play without a connection (seeking works too). Library, Downloads lists them with Play and Shuffle and the space they use.
- Song menus now offer Start radio, Play next, Add to queue, Like, Save to playlist, Download, Go to album, Go to artist and Share; album and playlist menus add Shuffle play, Save to library and Download.
- Sleep timer (5 minutes to 1 hour, or the end of the song) in the now-playing menu and the account menu.
- Making, editing and deleting playlists now really works: YouTube refuses to make or delete playlists for the TV sign-in the app uses ("Precondition check failed"), so those go through the embedded TV client with the same sign-in, and removing a song from a private playlist uses YouTube's remove-by-video action. "Save to playlist" lists only your own playlists.
- Tested on a phone with a real account (all changes undone afterwards): making a playlist, adding and removing a song, deleting it; saving an album to the library and removing it; subscribing to an artist and unsubscribing.
- Tested on a phone: the new screens, downloading songs (progress shows on the Download button), playing them from the phone with seeking, and dragging songs in the queue.

## 0.5.0

- Built-in updater: the app looks for a newer release on GitHub when it starts (at most every 12 hours) and from Settings, About, Check for updates. With your OK it downloads the APK, checks it against the SHA-256 published with the release, and hands it to Android's installer, which asks you before installing. The first time, Android asks you to allow this app to install updates. Turn the automatic check off in Settings, About.
- Check and repair (Settings): tests the internet connection, whether YouTube asks this connection to prove it is not a bot (common with VPNs), the sign-in, the app version, the video engine and the settings, explains each problem in plain words and offers a fix (sign in, start the session again, install the update, update the video engine, reset broken settings, clear caches), plus "Share the report".

## 0.4.2

- Channel results no longer show "N/A" as the description when a channel has none.
- Fixes a crash in music mode: with the screen off, when a song ended and the next began, Android refused to let the music service update its notification and closed the app (so the music stopped). The service now stays in the foreground while music mode is on, and a refused notification update can no longer take the app down. Tested on a phone: four song changes in a row with the screen off, app still running.

## 0.4.1

- Comments are more reliable: a dropped connection is retried, "Show more" keeps its place when it fails, an empty answer from YouTube is asked a second way, and videos with comments turned off say so instead of showing an error.
- Tapping a channel (its picture or name) on the video screen, or opening a playlist or search from it, now shrinks the player to its bar and shows the page. Before, the page opened hidden behind the full-size player.

## 0.4.0

- You can now rearrange the bottom tabs, the buttons at the top, the buttons under a video and the category chips on Home: Settings, Customize layout, then the arrows beside each item. The change shows at once, and "Reset to the usual order" puts everything back.
- In a video, the page now stops above the phone's three system buttons instead of running underneath them (full screen is unchanged).

- Music mode's Library is now your real YouTube Music library when you are signed in: Liked music (all of it, 90 songs at a time with a Show more button), your playlists, the albums you saved, and your artists. Before, it showed your ordinary video playlists.

## 0.3.0

- Music mode: a music-note button in the top bar turns the whole app into a YouTube Music style app until you switch back with the Video button (it remembers your choice). Home with category chips and "Listen again", Explore, Library (your playlists and liked songs when signed in), search grouped into Songs, Videos, Albums, Artists and Playlists, album, playlist and artist pages with Play and Shuffle, a mini player and a now-playing screen (seek bar, shuffle, repeat, like), an Up next queue that keeps filling from YouTube Music's radio, lyrics, and related songs. It plays audio only.
- Music keeps playing with the screen off, and a notification with the cover, title and previous / play / next buttons appears (also on the lock screen). Android 13 and newer asks for notification permission the first time.
- This build has not been tested on a phone for audio yet; if a song does not play or the notification misbehaves, please say so.

## 0.2.10

- Fixes 0.2.8 and 0.2.9, which could not start: the thumbnail change in 0.2.8 accidentally removed the helper functions that build the video cards (duration badge, progress bar, the "channel · views · age" line), so the page's scripts failed to load and the app stayed blank. They are back, and the same thumbnails (sddefault, 640x480) are used. **If you installed 0.2.8 or 0.2.9, install this over it.**

## 0.2.9

- Thumbnails, for real this time: YouTube's 1280x720 pictures (hq720, maxresdefault) are a stale frame for many videos and a grey placeholder for others. Cards now use "sddefault" (640x480), the same picture as the normal one one step larger, which exists for every video, and the normal one when it is missing.

## 0.2.8

- Thumbnails (fix for 0.2.7): the 1280x720 "hq720" picture is a grey placeholder for many older videos and a frame YouTube picked for others. Cards now ask for the uploader's own full-size thumbnail (maxresdefault) and fall back to the normal original when a video has none or YouTube answers with its small placeholder.

## 0.2.7

- Sharper thumbnails: lists carry 480x360 pictures (with black bars) or 320x180 ones, which looked soft stretched across a phone; cards, rows and History now load the 1280x720 version of the same picture and fall back to the original when a video has no large one. Not used in Data saver or Battery saver. The signed small pictures that search results and playlist covers carry (360x202 and the like) are replaced by the plain 1280x720 address too.

## 0.2.6

- Search: a long press on a recent search now offers to remove it (like the official app); there was no way to delete one.
- The mini player sat in the middle of the screen over the search list while the keyboard was open; it now rests just above the keyboard.
- Checked on the phone: the comments sheet (Top and Newest, replies, loading more as you scroll).

## 0.2.5

- The read-ahead follows Data saver (20 seconds ahead) and Battery saver (60 seconds), so closing a video early does not waste minutes of downloaded video; normally it stays at 180 seconds.
- Tested on a phone with Wi-Fi switched off for about 50 seconds mid-video: playback never stalled, the disk buffer ran down from 181 to 95 seconds, and WebView's own buffer grew from 18 to 30 seconds from it.

- Bigger buffer: WebView holds about 40 seconds at most (17 to 26 while playing), so a slow patch on the network could still reach the player. The app's media proxy now keeps what it fetches in a file in the cache folder and reads ahead of the player by about three minutes (up to 160 MB), so the player never waits on the network; the seek bar draws that range too. Cached pieces also answer a jump back at once. Files are removed at start-up and when newer videos push them out (at most 4 addresses, 300 MB each), and the read-ahead stops when nothing has been read for two minutes. Steady playback dropped 0 of 899 frames with it running; the first piece after a jump is smaller (512 KB) to start sooner.

- Quality: the "Quality" choice in the player menu said "for current video" but saved the choice as the default for every video, so picking 2160p once made every later video play in heavy 4K VP9 (7% of frames dropped on a Moto G Power, visible stutter). It now applies to this video only (the default is changed in Settings), and the 2160p and "Highest available" entries say they can be heavy on a phone. At 1080p the same phone drops about 3 frames in 1,500 and keeps 17 to 26 seconds buffered.

- Audit fixes: the page can no longer pass yt-dlp options that run programs or read and write files (checked case-insensitively, with a fixed locale so a Turkish-language phone cannot slip one past), the unused permissions (wake lock, notifications, foreground service) are gone, and the display-cutout setting moved to a resource folder for Android 8.1 and newer (lint reported it as an error for Android 8.0). Lint now reports no errors.

- Subscriptions are sorted newest first. YouTube's TV subscriptions feed is a ranked mix, so a stream from 4 days ago could sit above a video from 50 minutes ago; the feed is now ordered by how long ago each video was published (each page as it loads).

## 0.2.4

- Playlists: the watch page shows a "playlist" box (title, "3 / 56", what plays next) that opens the whole list with the current video marked; tap any video to jump to it. The Previous button now goes to the previous video in the playlist (it only restarted the video before). "Play all" and "Shuffle" keep the playlist's name.
- The comment count no longer shows "N/A" when YouTube gives none.

## 0.2.3

- Shorts: when YouTube's "what comes next" list is empty (it was, on a real phone) the Shorts tab showed one video and swiping went nowhere. The feed is now built from Shorts search results instead (21 videos, more as you swipe).
- Offline: lists said "Nothing here yet" without a connection; they now say "You are offline" with Try again, and reload by themselves a moment after the connection returns.

## 0.2.2

- Channel pictures: the home feed signed in (the TV lists) names no channel at all, so cards showed a coloured letter and tapping the channel did nothing. The channel and its picture are now looked up from the video (three at a time) and remembered; the same lookup fills pictures other lists leave out.
- Checked on a tablet-sized screen (1200x1920 at 213 dpi): navigation rail and two-column grid; and the quality picker (720p and 2160p) on the phone.
- Signed in, videos are now looked up with your sign-in first (a fraction of a second, 1080p with sound) and the video engine (yt-dlp, about 12 seconds on a phone) is only the fallback. The setting is now called "Look videos up with my sign-in" and can be turned off.
- Tested signed in, on a phone: Subscriptions, You, History, playlists and Liked videos load, and the sign-in stream lookup (used when yt-dlp is refused) returned a 1080p picture with sound in about 0.35 seconds and played through the media proxy. It now logs when it is used and why it failed.
- Captions work: the web answer often leaves the caption list out, so the list is now also asked of the app clients (the Captions menu said "not available" for videos that have them).
- A video with no description no longer breaks the details page (this was the real cause of "Cannot read properties of undefined (reading 'match')" when going on to the next video), and an error after the details arrived no longer covers a working player. The card's title and channel are kept when the details lack them.
- Channels that hide their subscriber count no longer show "N/A", and videos opened without a thumbnail (from a link) get YouTube's standard one in History.

## 0.2.1

- The channel page's tab bar now moves up under the status bar when the top bar slides away (it left a gap with content showing through).
- Video details are asked for again (up to twice) when the library trips on one, which showed "Cannot read properties of undefined" in the player now and then.
- A video that cannot load no longer shows the big play button over the Retry button; the "Video engine" row in About lines up with the others.

## 0.2.0

The whole interface is new: it now follows the official YouTube app for Android, on phones and on tablets. The YouTube side (backend, video engine, sign-in) is unchanged; the desktop app's pages are gone.

- Playback fixed on a real phone (found testing on a Moto G Power): the player kept asking for the same piece of the file and said "Reconnecting…". WebView applies the player's byte range to the proxy's answer itself, so the proxy now answers with a stream that stands for the whole file (skipping moves a position, nothing is downloaded) and fetches the 2 MB pieces behind it. Seeking and the end-of-file index some videos need now work.
- Playback starts once the picture and the sound are both found and ready, like the official app (a quicker lookup was tried: it gave a picture in 10 seconds but no sound, because YouTube refuses those sound addresses without a token).

- Faster start-up of a video on the phone: yt-dlp's slowest step (solving YouTube's script challenge, about 25 seconds in its own interpreter) now runs in the WebView's engine through a small yt-dlp plugin and a local server in the app (3 to 4 seconds). A lookup went from about 31 seconds to about 12. If the WebView path fails, yt-dlp falls back to its own engine.
- Videos are also looked up ahead of time: the first two videos of the home page and of search results, and the next video while one plays, one at a time and never while the video you asked for is being looked up. A prepared video opens in under a second. This follows the existing "Prepare the next video" setting and stays off in data-saver and power-saver modes.

- Picture-in-picture now really starts when you leave the app while a video plays (the shell was asking the page too late); the page tells the shell ahead of time, and Android 12 and later also start it with the swipe-home gesture.
- Fixes: the Shorts status bar icons were invisible (dark on black), the grey oval WebView poster no longer flashes while a video loads, comments with no replies no longer show "0 replies", and the next Shorts are looked up ahead of time.

- The bottom bar is solid instead of see-through, and fills the area behind the system navigation bar.
- The log shows how long the stream lookup took (about 30 to 40 seconds with yt-dlp on this phone).

- Phone: the top bar (logo, Cast, notifications, search) and the chip row slide away as you scroll down and come back as you scroll up; edge-to-edge video cards; the bottom bar (Home, Shorts, Create, Subscriptions, You, with your picture when signed in); pull down to refresh; a Shorts shelf in feeds.
- Search: recent searches and suggestions, then results with filter chips (All, Videos, Channels, Playlists, Live, Today, Under 4 minutes) that keep loading as you scroll.
- Watch page: the player on top with the official controls (minimise, autoplay switch, Cast, captions, settings, previous/play/next, a red seek bar with a preview picture while you drag, double-tap to skip 10 seconds), the title (tap for the description and chapters), the Subscribe button, Like/Dislike, Share, Download, Save and Clip, a comments card that opens the comments, and suggested videos with the "All / From channel / Related" chips. Drag the player down to shrink it into the mini player above the bottom bar; tap it to open again. Turning the phone sideways goes full screen, and leaving the app while a video plays starts picture-in-picture. At the end of a video an "Up next" countdown plays the next one.
- Shorts tab: full-screen vertical videos, swipe for the next, with the like, comments, share and more buttons on the right.
- Subscriptions (channel strip and feed), You (history and playlists shelves, Watch later, Liked videos, Settings), history, playlists, channel pages (Home, Videos, Shorts, Live, Playlists, About), Explore and notifications (new uploads from your subscriptions).
- Tablets (smallest side 600 dp or more): a navigation rail instead of the bottom bar, a wide search box, video grids, sheets as centred cards, and on the watch page the player and details on the left with the suggested videos in a column on the right.
- Settings laid out like the official app's: General (appearance: device, dark or light), Autoplay, Video quality preferences, Captions, Data saving, History & privacy, SponsorBlock, About (version, video engine, bug report).
- The shell draws behind the system bars and tells the page their size, colours the status and navigation bars to match the page (light or dark icons), hides them in full screen, turns the phone to landscape or portrait for full screen, keeps the screen on while playing, and supports picture-in-picture.
- Backend: home, search and Shorts come as typed pages with "more" tokens (`m:home`, `m:search`, `m:more`, `m:shorts`), so feeds keep loading.

- Sign-in lookup, ported from the desktop app: when yt-dlp fails (or is turned away) and you are signed in, the app asks YouTube as an older TV app with your account's login, as SmartTube does, and unscrambles the stream addresses itself. The function from YouTube's player script runs in a sandboxed frame (`solver.html`: no access to the app, no network). Settings, General, "Use my sign-in when lookups fail" switches it off. Not ported: the BotGuard token identities (they need a page under youtube.com's name), so the stricter cases the desktop app also handles still fail here. Tested without an account only: the sandboxed frame, the player script download (about 0.7 s) and the request setup; the lookup itself was not run against a real login.

What is not real yet: Cast, voice search, Create (Short, upload, live), Download and Clip show a short message instead of working; the YouTube wordmark is drawn as text (the font is Roboto where the phone has it); notifications are the latest uploads from your subscriptions, not YouTube's own list. Videos that yt-dlp cannot get a full-length address for (YouTube's proof-of-origin rule) still stop playing; the desktop app's signed-in fallback is not in the Android app. Nothing here has run on a real phone or tablet yet: it was checked in a desktop browser engine at phone (412 x 915), tablet (1280 x 800, 800 x 1280) and landscape phone sizes, with screenshots, and the Java shell was compiled but not run.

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
