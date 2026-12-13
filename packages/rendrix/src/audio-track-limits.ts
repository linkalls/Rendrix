// Keep the scheduled cue limit aligned with MAX_SCHEDULED_AUDIO_CUES in the worker.
// The separate 64-track guard applies only to simultaneous cues.
export const maxExternalAudioTracks = 2048;
