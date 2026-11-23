# Rendrix version notes

## 0.1.1 (development)

- Native MP4 export can include one local stereo 48 kHz PCM16 WAV from composition frame zero, encoded as AAC and verified before replacing the output.
- Short source audio is padded; long audio is trimmed to the video duration. Invalid input leaves the previous output unchanged.
- The Linux CPU integration test decodes a generated soundtrack and checks that the expected signal and silence appear in their intended windows. This does not establish Windows runtime or GPU hardware parity.

## 0.1.0

Initial CPU-first native TSX-to-H.264 workflow, with optional GPU backends and basic timeline primitives.
