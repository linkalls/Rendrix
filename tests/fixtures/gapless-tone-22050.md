# Synthetic gapless MP3 test tone

No recorded speech or third-party audio. This 2-second 22,050 Hz mono
tone with a 50 ms lead-in was generated with FFmpeg 7.1.6/libmp3lame.
Its Xing/Info metadata decodes to exactly 44,100 samples with FFmpeg
7.1.6 and 9.1. Keep the same input bytes across runners; their encoders
need not write identical priming metadata.

```sh
ffmpeg -f lavfi -i "aevalsrc='0.25*sin(2*PI*620*t)*between(t,0.05,1.48)':s=22050:d=2" -c:a pcm_s16le tone.wav
ffmpeg -i tone.wav -c:a libmp3lame -b:a 48k -write_xing 1 gapless-tone-22050.mp3
```
