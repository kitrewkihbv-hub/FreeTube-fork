# Synthetic DASH media fixtures

The two 30-second files are generated color bars and a sine wave, not YouTube media or user content. They are used only by `_scripts/electron-tv-media-smoke.cjs` with a local HTTPS protocol stub and youtubei.js-generated DASH manifest. The first file has initialization range `0-790` and global SIDX range `791-1010`; the second has initialization range `0-727` and global SIDX range `728-947`.

Generated with FFmpeg 9.0.2 using:

```sh
ffmpeg -f lavfi -i 'testsrc=size=160x90:rate=8' -t 30 -an -c:v libx264 -profile:v baseline -pix_fmt yuv420p -g 16 -b:v 60k -movflags +frag_keyframe+empty_moov+default_base_moof+global_sidx -f mp4 video.mp4
ffmpeg -f lavfi -i 'sine=frequency=440:sample_rate=44100' -t 30 -vn -c:a aac -b:a 24k -frag_duration 2000000 -movflags +frag_keyframe+empty_moov+default_base_moof+global_sidx -f mp4 audio.mp4
```

This synthetic test does not establish live YouTube playback, proof acceptance, account functionality or behavior in the complete watch interface.
