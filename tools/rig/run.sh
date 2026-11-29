#!/bin/sh
# starts the rig hidden; screenshots at http://127.0.0.1:9446/shot, DevTools protocol on 9445
cd "$(dirname "$0")" && exec npx electron harness.cjs --remote-debugging-port=9445 --mute-audio --no-sandbox --ozone-platform=headless --disable-gpu
