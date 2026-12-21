import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { Player, type PlayerProps } from "../packages/rendrix/src/preview-player";

const render = (props: Partial<PlayerProps>) =>
  renderToStaticMarkup(<Player src="clip.mp4" fps={30} durationInFrames={90} {...props} />);

test("MP4 playback range accepts nullable defaults and inclusive endpoints", () => {
  expect(render({ inFrame: null, outFrame: null, loop: true })).toContain('loop=""');
  expect(render({ inFrame: 10, outFrame: 89, loop: true })).not.toContain('loop=""');
  expect(render({ inFrame: 89 })).toContain("<video");
  expect(render({ durationInFrames: 1 })).toContain("<video");
});

test("MP4 playback range rejects invalid indices and reversed explicit bounds", () => {
  for (const inFrame of [-1, 90, 1.5, NaN, Infinity]) {
    expect(() => render({ inFrame })).toThrow("inFrame");
  }
  for (const outFrame of [0, 90, 1.5, NaN, Infinity]) {
    expect(() => render({ outFrame })).toThrow("outFrame");
  }
  expect(() => render({ inFrame: 3, outFrame: 2 })).toThrow("outFrame");
  expect(() => render({ inFrame: 2, outFrame: 2 })).toThrow("outFrame");
});


test("Player className follows the existing container without adding an element", () => {
  const bare = render({ className: "lesson-preview" });
  expect(bare).toStartWith('<video class="lesson-preview"');
  for (const props of [{ controls: false, clickToPlay: true }, { renderPoster: () => null }]) {
    const html = render({ className: "lesson-preview", ...props });
    expect(html).toStartWith('<div class="lesson-preview"');
    expect(html.match(/class="lesson-preview"/g)).toHaveLength(1);
  }
});


test("renderLoading opts into a wrapper and first-picture preload without changing defaults", () => {
  expect(render({})).toContain('preload="metadata"');
  const output = render({ renderLoading: () => "Opening..." });
  expect(output).toStartWith("<div");
  expect(output).toContain('preload="auto"');
  expect(output.match(/<video/g)).toHaveLength(1);
});

test("MP4 speed selector is opt-in, separate from native controls, and validates choices", () => {
  expect(render({ controls: false })).not.toContain("<select");
  expect(render({ showPlaybackRateControl: true })).not.toContain("<select");
  const output = render({ controls: false, playbackRate: 1.3, showPlaybackRateControl: [0.25, 1, 2] });
  expect(output).toContain('aria-label="Playback speed"');
  expect(output).toContain('value="1.3" disabled="" selected=""');
  for (const options of [[], [1, 1], [0], [2.5], [NaN], [Infinity]]) {
    expect(() => render({ controls: false, showPlaybackRateControl: options })).toThrow("unique rates");
  }
});

test("custom mute content gets initial audio state and does not replace the native bar", () => {
  const renderMuteButton: NonNullable<PlayerProps["renderMuteButton"]> =
    ({ muted, volume }) => <button>{muted ? "muted" : "unmuted"}:{volume}</button>;
  expect(render({ renderMuteButton })).not.toContain("<button");
  expect(render({ controls: false, renderMuteButton, initiallyMuted: true, initialVolume: 0.4 }))
    .toContain("<button>muted:0.4</button>");
  expect(render({ controls: false, renderMuteButton: () => null })).not.toContain("<button");
});


test("authored volume slider is mounted only for custom controls", () => {
  const renderVolumeSlider: NonNullable<PlayerProps["renderVolumeSlider"]> =
    ({volume, isVertical}) => <input aria-label="Preview volume" type="range" defaultValue={volume} data-horizontal={!isVertical} />;
  expect(render({renderVolumeSlider})).not.toContain("Preview volume");
  expect(render({controls: false, renderVolumeSlider, initialVolume: 0.4}))
    .toContain('aria-label="Preview volume"');
  expect(render({controls: false, renderVolumeSlider: () => null})).not.toContain("Preview volume");
});
