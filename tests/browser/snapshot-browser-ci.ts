import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { withMp4Review, withPreviewServer } from "rendrix/player";
import { renderStill } from "rendrix/render";
import { declaredSvgDimensions } from "../../packages/rendrix/src/remotion-svg-dimensions";

async function until<T>(check: () => Promise<T | null>, message: string): Promise<T> {
  const end = Date.now() + 8_000;
  do {
    const result = await check();
    if (result !== null) return result;
    await Bun.sleep(30);
  } while (Date.now() < end);
  throw new Error(message);
}

type Cdp = (method: string, params?: object) => Promise<Record<string, unknown>>;
type Evaluate = <T>(expression: string, userGesture?: boolean) => Promise<T>;

async function inChrome(profile: string, check: (cdp: Cdp, evaluate: Evaluate) => Promise<void>) {
  const chrome = Bun.spawn([process.env.CHROME_BIN ?? "google-chrome", "--headless",
    "--disable-dev-shm-usage", "--no-first-run", "--autoplay-policy=no-user-gesture-required",
    "--user-data-dir=" + profile, "--remote-debugging-port=0", "about:blank"],
    { stdout: "ignore", stderr: "inherit" });
  let socket: WebSocket | undefined;
  try {
    const port = await until(async () => {
      const file = Bun.file(join(profile, "DevToolsActivePort"));
      return await file.exists() ? (await file.text()).match(/^\d+/)?.[0] ?? null : null;
    }, "Chrome did not open its local DevTools port");
    const response = await fetch("http://127.0.0.1:" + port + "/json/list", { signal: AbortSignal.timeout(3000) });
    const pages = await response.json() as { type: string; webSocketDebuggerUrl?: string }[];
    const debugUrl = pages.find(page => page.type === "page")?.webSocketDebuggerUrl;
    assert(debugUrl, "Chrome did not expose a test page");
    socket = new WebSocket(debugUrl);
    const connected = Promise.withResolvers<void>();
    socket.addEventListener("open", () => connected.resolve(), { once: true });
    socket.addEventListener("error", () => connected.reject(new Error("Could not open Chrome DevTools")), { once: true });
    await Promise.race([connected.promise, Bun.sleep(4000).then(() => { throw new Error("Chrome WebSocket timed out"); })]);

    let id = 0;
    const cdp = (method: string, params: object = {}) => {
      const commandId = ++id;
      const ws = socket!;
      return new Promise<Record<string, unknown>>((resolve, reject) => {
        const timeout = setTimeout(() => {
          ws.removeEventListener("message", message);
          reject(new Error("Chrome DevTools timed out: " + method));
        }, 4000);
        function message(event: MessageEvent) {
          const data = JSON.parse(String(event.data));
          if (data.id !== commandId) return;
          ws.removeEventListener("message", message);
          clearTimeout(timeout);
          if (data.error) reject(new Error(JSON.stringify(data.error)));
          else resolve(data.result);
        }
        ws.addEventListener("message", message);
        ws.send(JSON.stringify({ id: commandId, method, params }));
      });
    };

    async function evaluate<T>(expression: string, userGesture = false): Promise<T> {
      const result = await cdp("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true, userGesture });
      assert.equal(result.exceptionDetails, undefined, JSON.stringify(result.exceptionDetails));
      return (result.result as { value: T }).value;
    }

    await check(cdp, evaluate);
  } finally {
    socket?.close();
    chrome.kill();
    await chrome.exited;
  }
}

// Match the pinned adapter's detached image measurement, not containing-block layout.
async function checkSvgSizing(evaluate: Evaluate) {
  const controls = [
    'viewBox="0 0 24 24"',
    'viewBox="0 0 40 20"',
    'viewBox="0 0 16 9"',
    'viewBox="-10 -20 20 40" width="100%" height="100%"',
    'viewBox="0 0 50 25" width="84px"',
    'viewBox="0 0 9 3" width="100%" height="20px"',
  ].map(attrs => '<svg xmlns="http://www.w3.org/2000/svg" ' + attrs + '><path d="M0 0H8V8H0Z"/></svg>');
  const expected = controls.map(svg => declaredSvgDimensions(svg));
  const measured = await evaluate<{ width: number; height: number }[]>(`Promise.all(${JSON.stringify(controls)}.map(async (svg) => {
    const image = new Image();
    image.src = "data:image/svg+xml," + encodeURIComponent(svg);
    await image.decode();
    return {width:image.width,height:image.height};
  }))`);
  assert.deepEqual(measured, expected, "Standalone SVG detached image dimensions differ from Chrome");
  console.log(`SVG sizes: ${measured.length} standalone fixtures match Chrome`);
}

async function checkSnapshot(url: string, profile: string) {
  await inChrome(profile, async (cdp, evaluate) => {
    await checkSvgSizing(evaluate);
    await cdp("Page.navigate", { url });
    await until(async () => await evaluate(
      "Boolean(document.querySelector('#jump input:not(:disabled)') && document.querySelector('video').readyState >= 2)",
    ) ? true : null, "The native A/V preview did not load");
    const key = async (key: string, code: number) => {
      for (const type of ["keyDown", "keyUp"]) {
        await cdp("Input.dispatchKeyEvent", { type, key, windowsVirtualKeyCode: code });
      }
    };
    async function assertFrame(frame: number, rgbIndex: number) {
      await until(async () => {
        const sample = await evaluate<{ valid: boolean; rgb?: number[] }>(`(() => {
          const video = document.querySelector("video");
          if (video.seeking || !video.paused || video.readyState < 2 ||
            !document.querySelector("#frame-position").textContent.startsWith("Source frame ${frame} (")) {
            return {valid: false};
          }
          const canvas = document.createElement("canvas");
          canvas.width = canvas.height = 1;
          const ctx = canvas.getContext("2d");
          ctx.drawImage(video, 0, 0, 1, 1);
          return {valid: true, rgb: Array.from(ctx.getImageData(0, 0, 1, 1).data).slice(0, 3)};
        })()`);
        return sample.valid && sample.rgb!.every((value, channel) => channel === rgbIndex ? value >= 235 : value < 20)
          ? true : null;
      }, "Did not paint the expected source frame and RGB color: " + frame + "/" + rgbIndex);
    }

    assert.deepEqual(await evaluate(`(() => {
      const video = document.querySelector("video");
      return [document.querySelector("#loop-range").checked, video.loop, video.paused];
    })()`), [true, true, true], "Loop is enabled at launch but does not start playback");
    await assertFrame(10, 1);
    async function assertCaption(expected: string, times: [number, number]) {
      await until(async () => {
        const cue = await evaluate<{ text: string; times: [number, number] } | null>(`(() => {
          const track = document.querySelector("video track");
          const active = track?.track.activeCues;
          if (track?.readyState !== 2 || track.track.mode !== "showing" || active?.length !== 1) return null;
          return { text: active[0].getCueAsHTML().textContent, times: [active[0].startTime, active[0].endTime] };
        })()`);
        return cue?.text === expected && cue.times[0] === times[0] && cue.times[1] === times[1] ? true : null;
      }, "Expected the browser's active caption to match the clipped media clock: " + expected);
    }
    await assertCaption("推古朝 <確認> & メモ", [0.2, 0.5]);
    async function assertChapter(title: string, previousDisabled: boolean, nextDisabled: boolean) {
      await until(async () => await evaluate(`(() => [
        document.querySelector("#current-chapter")?.textContent,
        document.querySelector("#previous-chapter")?.disabled,
        document.querySelector("#next-chapter")?.disabled
      ])()`).then((result: unknown) => JSON.stringify(result) ===
        JSON.stringify(["Current chapter: " + title, previousDisabled, nextDisabled])) ? true : null,
      "Wrong active chapter or boundary buttons: " + title);
    }
    await assertChapter("飛鳥", true, false);
    await evaluate('document.querySelector("#next-chapter").click()');
    await assertFrame(15, 2);
    await assertChapter("東山 <資料> & 確認", false, true);
    await evaluate('document.querySelector("#previous-chapter").click()');
    await assertFrame(8, 0);
    await assertChapter("飛鳥", true, false);
    assert.deepEqual(await evaluate(`(() => {
      const select = document.querySelector("#chapter-jump select");
      return Array.from(select.options, option => [option.value, option.text, option.childElementCount]);
    })()`), [["8", "飛鳥", 0], ["15", "東山 <資料> & 確認", 0]]);
    await evaluate(`(() => {
      const video = document.querySelector("video");
      window.chapterVideo = [video, video.currentSrc, video.duration];
      const select = document.querySelector("#chapter-jump select");
      select.value = "15";
      select.form.requestSubmit();
    })()`);
    await assertFrame(15, 2);
    await assertCaption("終わり", [0.7, 0.9]);
    assert.deepEqual(await evaluate(`(() => {
      const video = document.querySelector("video");
      return [video === window.chapterVideo[0], video.currentSrc === window.chapterVideo[1],
        video.duration === window.chapterVideo[2], video.paused, video.loop];
    })()`), [true, true, true, true, true], "Chapter selection must not rebuild or restart playback");
    await evaluate("document.querySelector('#snapshot').focus()");
    await key("Home", 36);
    await assertFrame(8, 0);
    await assertChapter("飛鳥", true, false);
    assert.equal(await evaluate('document.querySelector("#chapter-jump select").value'), "15",
      "Live chapter changes must not overwrite the chosen jump target");
    await assertCaption("範囲に入る", [0, 0.15]);
    await key("ArrowLeft", 37);
    await assertFrame(8, 0);
    await key("ArrowRight", 39);
    await assertFrame(9, 0);
    await key("ArrowRight", 39);
    await assertFrame(10, 1);
    await key("End", 35);
    await assertFrame(16, 2);
    await key("ArrowRight", 39);
    await assertFrame(16, 2);

    // Clicking a control works without focusing the keyboard shortcut region.
    await evaluate("document.querySelector('#previous-frame').click()");
    await assertFrame(15, 2);
    await evaluate("document.querySelector('#previous-frame').click()");
    await assertFrame(14, 1);
    await evaluate("document.querySelector('#next-frame').click()");
    await assertFrame(15, 2);

    await evaluate("document.querySelector('#jump input').focus()");
    await key("Home", 36);
    await assertFrame(15, 2);
    await evaluate("document.querySelector('#snapshot').focus()");
    await key("Home", 36);
    await assertFrame(8, 0);
    await evaluate(`(() => {
      const speed = document.querySelector("#speed");
      speed.value = "1.5";
      speed.dispatchEvent(new Event("change"));
    })()`);
    await key(" ", 32);
    assert.equal(await evaluate("document.querySelector('video').paused"), false);
    await key(" ", 32);
    assert.equal(await evaluate("document.querySelector('video').paused"), true);
    await key(" ", 32);
    assert.equal(await evaluate("document.querySelector('video').paused"), false);
    await key("ArrowRight", 39);
    assert.equal(await evaluate("document.querySelector('video').paused"), true);
    assert.equal(await evaluate("document.querySelector('video').playbackRate"), 1.5);
    await evaluate(`(() => {
      const video = document.querySelector("video");
      // Start near the end, not at the first frame. Count only native wraps to
      // the start of this already-trimmed MP4, never a preview reconstruction.
      window.previewLoop = { video, src: video.currentSrc, wraps: 0, ended: 0 };
      video.addEventListener("seeked", () => {
        if (!video.paused && video.currentTime < 0.12) window.previewLoop.wraps++;
      });
      video.addEventListener("ended", () => { window.previewLoop.ended++; });
      video.currentTime = 0.75;
    })()`);
    await until(async () => await evaluate("!document.querySelector('video').seeking") ? true : null,
      "Could not seek near the loop boundary");
    await evaluate("document.querySelector('video').play()", true);
    await until(async () => await evaluate("window.previewLoop.wraps >= 2") ? true : null,
      "The native audio/video range did not wrap twice");
    assert.deepEqual(await evaluate(`(() => {
      const { video, src, ended } = window.previewLoop;
      return [video === document.querySelector("video"), video.currentSrc === src, video.paused, ended];
    })()`), [true, true, false, 0], "Loop must reuse the same media and not emit an end");
    await evaluate('document.querySelector("#loop-range").click()');
    await until(async () => await evaluate("window.previewLoop.ended === 1") ? true : null,
      "Turning loop off did not let the range finish normally");
    assert.equal(await evaluate("document.querySelector('video').loop"), false);
    await assertFrame(16, 2);
    await evaluate('document.querySelector("#loop-out").click(); document.querySelector("#snapshot").focus()');
    await key("Home", 36);
    await assertFrame(8, 0);
    await evaluate('document.querySelector("#loop-in").click()');
    assert.deepEqual(await evaluate(`[document.querySelector("#loop-first").value,
      document.querySelector("#loop-last").value]`), ["8", "16"]);

    // Keep whole-snapshot loop on to check that the selection temporarily
    // replaces it and clearing the selection restores the preference.
    await evaluate('document.querySelector("#loop-range").click()');
    const repeat = (first: number, last: number) => evaluate(`(() => {
      document.querySelector("#loop-first").value = ${JSON.stringify(String(first))};
      document.querySelector("#loop-last").value = ${JSON.stringify(String(last))};
      document.querySelector("#loop-selection").requestSubmit();
    })()`, true);
    await repeat(12, 11);
    await repeat(10, 11);
    assert.deepEqual(await evaluate(`(() => {
      const video = document.querySelector("video");
      return [video.paused, video.loop, document.querySelector("#loop-clear").disabled];
    })()`), [true, true, true], "Reversed and sub-quarter-second bounds must not start playback");
    await evaluate(`(() => {
      const video = document.querySelector("video");
      window.selectionWraps = 0;
      video.addEventListener("seeked", () => {
        if (!video.paused && Math.abs(video.currentTime - 0.2) < 0.002) window.selectionWraps++;
      });
    })()`);
    await repeat(10, 12);
    await until(async () => await evaluate("window.selectionWraps >= 3") ? true : null,
      "The edited A/B selection did not wrap twice on the native snapshot");
    assert.deepEqual(await evaluate(`(() => {
      const video = document.querySelector("video");
      return [video === window.chapterVideo[0], video.currentSrc === window.chapterVideo[1],
        video.playbackRate, video.paused, video.loop, document.querySelector("#loop-range").disabled,
        document.querySelector("#loop-status").textContent];
    })()`), [true, true, 1.5, false, false, true, "Repeating source frames 10–12."]);
    await evaluate('document.querySelector("#snapshot").focus()');
    await key(" ", 32);
    const wraps = await evaluate<number>("window.selectionWraps");
    await Bun.sleep(400);
    assert.equal(await evaluate("window.selectionWraps"), wraps, "A paused selection must not seek");
    await key(" ", 32);
    await until(async () => await evaluate("window.selectionWraps > " + wraps) ? true : null,
      "Resuming did not reactivate the selection");
    await key(" ", 32);
    await evaluate('document.querySelector("#loop-clear").click()');
    assert.deepEqual(await evaluate(`(() => {
      const video = document.querySelector("video");
      return [video.paused, video.loop, document.querySelector("#loop-range").disabled];
    })()`), [true, true, false], "Clear must preserve pause and restore whole-range looping");
    // Native scrubbing and chapter jumps both cancel A/B rather than
    // dragging the playhead back to an unwanted old selection.
    await repeat(10, 12);
    await evaluate(`(() => {
      const video = document.querySelector("video");
      video.pause();
      video.currentTime = 0.75;
    })()`);
    await assertFrame(15, 2);
    assert.equal(await evaluate('document.querySelector("#loop-clear").disabled'), true);
    await repeat(13, 16);
    await evaluate(`(() => {
      const select = document.querySelector("#chapter-jump select");
      const video = document.querySelector("video");
      video.pause();
      select.value = "8";
      select.form.requestSubmit();
    })()`);
    await assertFrame(8, 0);
    assert.equal(await evaluate('document.querySelector("#loop-clear").disabled'), true);
    await assertCaption("範囲に入る", [0, 0.15]);
    assert.deepEqual(await evaluate(`(() => {
      const track = document.querySelector("video track").track;
      const n = track.cues.length;
      track.mode = "hidden";
      return [n, track.mode];
    })()`), [3, "hidden"], "Visible captions use native track controls, not text burned into the MP4");
    await evaluate(`(() => {
      document.querySelector("video track").track.mode = "disabled";
      document.querySelector("#caption-search").open = true;
    })()`);
    await until(async () => await evaluate(
      "Boolean(document.querySelector('#caption-search input:not(:disabled)'))",
    ) ? true : null, "Caption search did not load, including with captions disabled");
    const filter = (value: string) => evaluate(`(() => {
      const input = document.querySelector("#caption-search input");
      input.value = ${JSON.stringify(value)};
      input.dispatchEvent(new Event("input"));
      return Array.from(document.querySelectorAll("#caption-results [data-caption-jump]"), button => [button.textContent, button.childElementCount]);
    })()`);
    assert.deepEqual(await filter("範囲の外"), [], "Captions outside the preview are not indexed");
    assert.deepEqual(await filter("推古朝 ＜確認＞"), [["0.200s · 推古朝 <確認> & メモ", 0]]);
    await evaluate('document.querySelector("#caption-results [data-caption-jump]").click()');
    await assertFrame(10, 1);
    assert.deepEqual(await evaluate(`(() => {
      const video = document.querySelector("video");
      return [video.currentTime, video.paused, video.currentSrc === window.chapterVideo[1],
        document.querySelector("video track").track.mode];
    })()`), [0.2, true, true, "disabled"], "Caption jump reuses the MP4 and does not turn subtitles back on");
    await evaluate(`(() => {
      const video = document.querySelector("video");
      video.currentTime = 0.437;
      Object.defineProperty(navigator, "clipboard", {
        configurable: true, value: { writeText: async value => { window.copiedPreviewTime = value; } },
      });
    })()`);
    await assertFrame(12, 1);
    await evaluate('document.querySelector("#copy-preview-time").click()');
    await until(async () => await evaluate('window.copiedPreviewTime === "0.437"') ? true : null,
      "Copy must use the packed MP4 seconds, not the source frame time");
    assert.equal(await evaluate('document.querySelector("#preview-time-value").value'), "0.437");
    assert.equal(await evaluate('document.querySelector("video").paused'), true);
    await evaluate(`(() => {
      Object.defineProperty(navigator, "clipboard", {
        configurable: true, value: { writeText: async () => { throw new DOMException("Denied", "NotAllowedError"); } },
      });
      document.querySelector("#copy-preview-time").click();
    })()`);
    await until(async () => await evaluate('document.querySelector("#preview-time-status").textContent.includes("manually")')
      ? true : null, "Clipboard denial must leave a selectable time");
    assert.deepEqual(await evaluate(`(() => {
      const input = document.querySelector("#preview-time-value");
      return [input.value, input.hidden, input.selectionStart, input.selectionEnd];
    })()`), ["0.437", false, 0, 5]);
  });
}

async function checkMp4Review(url: string, profile: string, query = "推古朝 ＜確認＞", expected = "推古朝 <確認>",
  chapter?: { startMs: number; title: string }, initialTime = 0) {
  await inChrome(profile, async (cdp, evaluate) => {
    await cdp("Page.navigate", { url });
    await until(async () => await evaluate("document.querySelector('video')?.readyState >= 2") ? true : null,
      "The existing MP4 did not decode in Chrome");
    await until(async () => await evaluate(`(() => {
      const video = document.querySelector("video");
      return video.paused && !video.seeking && Math.abs(video.currentTime - ${initialTime}) < .001;
    })()`) ? true : null, "Saved MP4 did not start paused at the requested offset");
    assert.equal(await evaluate('document.querySelector("#frame-position")'), null);
    assert.equal(await evaluate('document.querySelector("#speed").value'), "1");
    await evaluate('document.querySelector("video").playbackRate = 1.1');
    await until(async () => await evaluate('document.querySelector("#speed option[data-native]:checked")?.value === "1.1"')
      ? true : null, "A native rate change was not reflected in the saved-MP4 speed control");
    assert.deepEqual(await evaluate(`(() => {
      const speed = document.querySelector("#speed"), video = document.querySelector("video");
      speed.value = "0.5";
      speed.dispatchEvent(new Event("change"));
      return [video.playbackRate, video.paused, video.seeking, Math.round(video.currentTime * 1000) / 1000];
    })()`), [.5, true, false, initialTime]);
    await until(async () => await evaluate('document.querySelector("#speed option[data-native]") === null')
      ? true : null, "The custom rate option remained after selecting a preset");
    await evaluate(`(() => {
      document.querySelector("video track").track.mode = "disabled";
      document.querySelector("#caption-search").open = true;
      Object.defineProperty(navigator, "clipboard", {
        configurable: true, value: { writeText: async value => { window.reviewCopied = value; } },
      });
    })()`);
    await until(async () => await evaluate("Boolean(document.querySelector('#caption-search input:not(:disabled)'))")
      ? true : null, "Existing MP4 captions did not load");
    const trackFlag = await evaluate('Boolean(document.querySelector("#mp4-wav-track"))') ? " --audio-stream-index 0" : "";
    if (!chapter) assert.equal(await evaluate('document.querySelector("#mp4-use-chapter")'), null);
    if (chapter) {
      assert.deepEqual(await evaluate(`(() => {
        const select = document.querySelector("#chapter-jump select"), option = select.options[1];
        return [select.disabled, option.value, option.textContent, option.childElementCount];
      })()`), [false, String(chapter.startMs), chapter.title, 0]);
      for (const index of [0, 1]) {
        const end: number = index === 0 ? chapter.startMs / 1000 : await evaluate<number>(
          'Math.floor(document.querySelector("video").duration * 1000) / 1000');
        assert.deepEqual(await evaluate(`(() => {
          const video = document.querySelector("video"), picker = document.querySelector("#chapter-jump select");
          picker.selectedIndex = ${index};
          picker.dispatchEvent(new Event("change"));
          document.querySelector("#mp4-use-chapter").click();
          return [document.querySelector("#mp4-loop-start").value, document.querySelector("#mp4-loop-end").value,
            Math.round(video.currentTime * 1000) / 1000, video.paused, video.seeking, video.playbackRate];
        })()`), [index === 0 ? "0.000" : (chapter.startMs / 1000).toFixed(3), end.toFixed(3), initialTime, true, false, .5]);
        await evaluate('document.querySelector("#mp4-copy-retake").click()');
        const flags = "--at " + (index === 0 ? "0.000" : (chapter.startMs / 1000).toFixed(3)) + " --until " + end.toFixed(3) + trackFlag;
        await until(async () => await evaluate("window.reviewCopied === " + JSON.stringify(flags))
          ? true : null, "Chapter retake times were not copied");
      }
      await evaluate(`(() => {
        const select = document.querySelector("#chapter-jump select");
        select.selectedIndex = 1;
        select.form.requestSubmit();
      })()`);
      await until(async () => await evaluate(`(() => {
        const video = document.querySelector("video");
        return !video.seeking && video.paused && Math.abs(video.currentTime - ${chapter.startMs / 1000}) < .001;
      })()`) ? true : null, "Chapter jump did not preserve pause or the saved clock");
      await until(async () => await evaluate('document.querySelector("#current-chapter")?.textContent === ' +
        JSON.stringify("Current chapter: " + chapter.title)) ? true : null, "Saved chapter label did not follow the jump");
      assert.equal(await evaluate('document.querySelector("#next-chapter").disabled'), true);
      await evaluate('document.querySelector("#previous-chapter").click()');
      await until(async () => await evaluate(
        'document.querySelector("video").paused && !document.querySelector("video").seeking && ' +
        'document.querySelector("video").currentTime < .001 && ' +
        'document.querySelector("#current-chapter").textContent === "Current chapter: 導入"'
      ) ? true : null, "Previous chapter did not rewind the saved file without playing");
      assert.equal(await evaluate('document.querySelector("#previous-chapter").disabled'), true);
      await evaluate('document.querySelector("#next-chapter").click()');
      await until(async () => await evaluate(
        'document.querySelector("video").paused && !document.querySelector("video").seeking && ' +
        'document.querySelector("#current-chapter").textContent === ' + JSON.stringify("Current chapter: " + chapter.title)
      ) ? true : null, "Next chapter did not return to the saved chapter");
      await evaluate('document.querySelector("#copy-preview-time").click()');
      await until(async () => await evaluate('window.reviewCopied === ' + JSON.stringify((chapter.startMs / 1000).toFixed(3)))
        ? true : null, "Chapter position was not copied");
      await evaluate('document.querySelector("video").currentTime = ' + ((chapter.startMs - .25) / 1000));
      await until(async () => await evaluate(
        '!document.querySelector("video").seeking && ' +
        'document.querySelector("#current-chapter").textContent === "Current chapter: 導入"'
      ) ? true : null, "A seek just before the chapter incorrectly advanced the label");
      await evaluate(`(async () => {
        const video = document.querySelector("video"), select = document.querySelector("#chapter-jump select");
        await video.play();
        select.selectedIndex = 0;
        select.form.requestSubmit();
      })()`, true);
      await until(async () => await evaluate(`(() => {
        const video = document.querySelector("video");
        return !video.seeking && !video.paused && video.playbackRate === .5 && video.currentTime < .35;
      })()`) ? true : null, "Chapter jump interrupted active playback");
      await evaluate('document.querySelector("video").pause()');
    }
    assert.deepEqual(await evaluate(`(() => {
      const input = document.querySelector("#caption-search input");
      input.value = ${JSON.stringify(query)};
      input.dispatchEvent(new Event("input"));
      const row = document.querySelector("#caption-results [data-caption-jump]");
      row.click();
      return [row.textContent,row.childElementCount];
    })()`), ["0.437s · " + expected, 0]);
    await until(async () => await evaluate(`(() => {
      const video = document.querySelector("video");
      return !video.seeking && video.paused && Math.abs(video.currentTime - .437) < .001;
    })()`) ? true : null, "Caption did not seek on the original MP4 clock");
    await evaluate('document.querySelector("video track").track.mode = "showing"');
    await until(async () => await evaluate(`(() => {
      const cue = document.querySelector("video track").track.activeCues?.[0];
      return cue?.getCueAsHTML().textContent === ${JSON.stringify(expected)};
    })()`) ? true : null, "The selected subtitle did not show at the search result");
    await evaluate('document.querySelector("#copy-preview-time").click()');
    await until(async () => await evaluate('window.reviewCopied === "0.437"') ? true : null,
      "Existing MP4 time was not copied");
    assert.deepEqual(await evaluate(`(() => {
      const video = document.querySelector("video");
      const a = document.querySelector("#mp4-loop-start"), b = document.querySelector("#mp4-loop-end");
      const button = document.querySelector("#caption-results [data-caption-range]");
      button.click();
      const copy = document.querySelector("#mp4-copy-retake");
      copy.click();
      return [a.value, b.value, copy.disabled, video.paused, Math.round(video.currentTime * 1000)];
    })()`), ["0.437", "0.690", true, true, 437]);
    await until(async () => await evaluate('window.reviewCopied === ' + JSON.stringify("--at 0.437 --until 0.690" + trackFlag)) ? true : null,
      "Caption selection should copy the exact replace-audio flags");
    await evaluate(`(() => {
      const b = document.querySelector("#mp4-loop-end");
      b.value = "0.450";
      b.dispatchEvent(new Event("input"));
      navigator.clipboard.writeText = async () => { throw new Error("clipboard denied"); };
      document.querySelector("#mp4-copy-retake").click();
    })()`);
    await until(async () => await evaluate(`(() => {
      const field = document.querySelector("#mp4-retake-value");
      return !field.hidden && document.activeElement === field && field.value === ${JSON.stringify("--at 0.437 --until 0.450" + trackFlag)} &&
        field.selectionStart === 0 && field.selectionEnd === field.value.length;
    })()`) ? true : null, "Clipboard denial should leave short valid time flags selected for manual copying");
    const downloads = profile + "-retake";
    await mkdir(downloads, { recursive: true });
    await cdp("Page.setDownloadBehavior", { behavior: "allow", downloadPath: downloads });
    if (!chapter) {
      const captured = await evaluate<{ width: number; height: number; rgb: number[] }>(`(() => {
        const v = document.querySelector("video");
        const button = document.querySelector("#mp4-download-still");
        if (button.disabled || !v.paused || v.seeking) throw new Error("Paused still was not ready");
        const canvas = document.createElement("canvas");
        canvas.width = v.videoWidth;
        canvas.height = v.videoHeight;
        const c = canvas.getContext("2d", { alpha: false });
        c.drawImage(v, 0, 0);
        const rgba = c.getImageData(0, 0, canvas.width, canvas.height).data;
        const rgb = Array.from(rgba).filter((_, i) => i % 4 !== 3);
        button.click();
        if (!v.paused || v.seeking || Math.round(v.currentTime * 1000) !== 437 || v.playbackRate !== .5) {
          throw new Error("Saving the still altered playback");
        }
        return { width: canvas.width, height: canvas.height, rgb };
      })()`, true);
      assert.deepEqual([captured.width, captured.height], [64, 64]);
      const png = join(downloads, "rendrix-review-0.437s.png");
      const pngBytes = await until(async () =>
        (await readdir(downloads)).includes("rendrix-review-0.437s.png") ? await readFile(png) : null,
        "The paused picture was not downloaded");
      assert.equal(pngBytes.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
      const decoded = Bun.spawnSync([process.env.RENDRIX_FFMPEG ?? "ffmpeg", "-v", "error", "-i", png,
        "-frames:v", "1", "-threads", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], { stderr: "pipe" });
      assert.equal(decoded.exitCode, 0, decoded.stderr.toString());
      assert.equal(decoded.stdout.compare(Buffer.from(captured.rgb)), 0, "Downloaded PNG differs from paused media pixels");
      assert.equal(await evaluate('document.querySelector("#mp4-download-still-status").textContent'), "Still from 0.437 s ready.");
      await evaluate('document.querySelector("video").play().then(() => null)', true);
      await until(async () => await evaluate('document.querySelector("#mp4-download-still").disabled') ? true : null,
        "Still must be disabled during playback");
      await evaluate(`(() => { const v = document.querySelector("video"); v.pause(); v.currentTime = .437; })()`);
      await until(async () => await evaluate(`(() => {
        const v = document.querySelector("video");
        return v.paused && !v.seeking && !document.querySelector("#mp4-download-still").disabled;
      })()`) ? true : null, "Still did not re-enable after the seek settled");
      console.log("PASS: saved MP4 review downloads a pixel-verified PNG without seeking or including overlay text");
    }
    assert.deepEqual(await evaluate(`(() => {
      const video = document.querySelector("video");
      const visible = document.querySelector("#caption-visible");
      visible.checked = false;
      visible.dispatchEvent(new Event("change"));
      const copy = document.querySelector("#mp4-download-retake-captions");
      const enabled = !copy.disabled;
      copy.click();
      return [enabled, video.paused, Math.round(video.currentTime * 1000), video.playbackRate, video.querySelector("track").track.mode];
    })()`, true), [true, true, 437, .5, "hidden"], "Downloading must not seek or restart playback");
    let downloaded: string;
    try {
      downloaded = await until(async () => (await readdir(downloads)).includes("retake.srt")
        ? await readFile(join(downloads, "retake.srt"), "utf8") : null, "The selected subtitle section was not downloaded");
    } catch (error) {
      const outcome = await evaluate('document.querySelector("#mp4-retake-caption-status").textContent');
      throw new Error(String(error) + ". Page: " + outcome + ". Files: " + (await readdir(downloads)).join(", "), { cause: error });
    }
    assert.equal(downloaded, "1\n00:00:00,000 --> 00:00:00,013\n" + expected + "\n\n");
    if (!chapter) {
      assert.equal(await evaluate(`(() => {
        const track = document.querySelector("#mp4-wav-track");
        const field = document.querySelector("#mp4-retake-value");
        track.value = "1";
        track.dispatchEvent(new Event("change"));
        const cleared = field.hidden && field.value === "" &&
          document.querySelector("#mp4-retake-status").textContent === "";
        navigator.clipboard.writeText = async value => { window.reviewCopied = value; };
        document.querySelector("#mp4-copy-retake").click();
        return cleared;
      })()`), true, "Changing audio tracks must clear previously shown retake flags");
      await until(async () => await evaluate('window.reviewCopied === "--at 0.437 --until 0.450 --audio-stream-index 1"')
        ? true : null, "The Japanese WAV track index should also be selected for replacement");
      assert.deepEqual(await evaluate(`(() => {
        const video = document.querySelector("video");
        const button = document.querySelector("#mp4-download-retake-audio");
        const track = document.querySelector("#mp4-wav-track");
        if (track.options[1].textContent !== "Track 2 · jpn") throw new Error("Missing Japanese audio track");
        track.value = "1";
        const enabled = !button.disabled;
        button.click();
        return [enabled, video.paused, Math.round(video.currentTime * 1000), video.playbackRate];
      })()`, true), [true, true, 437, .5]);
      const wav = join(downloads, "retake.wav");
      try {
        await until(async () => (await readdir(downloads)).includes("retake.wav") ? true : null,
          "The selected audio section was not downloaded");
      } catch (error) {
        const outcome = await evaluate('document.querySelector("#mp4-retake-audio-status").textContent');
        throw new Error(String(error) + ". Page: " + outcome, { cause: error });
      }
      const audio = Bun.spawnSync([process.env.RENDRIX_FFPROBE ?? "ffprobe", "-v", "error",
        "-show_entries", "stream=codec_name,sample_rate,duration_ts", "-of", "json", wav]);
      assert.equal(audio.exitCode, 0);
      assert.deepEqual(JSON.parse(audio.stdout.toString()).streams,
        [{ codec_name: "pcm_s24le", sample_rate: "44100", duration_ts: 573 }]);
    }
    await evaluate('document.querySelector("#caption-visible").click()');
    console.log("PASS: saved MP4 loaded a cue range and copied exact replace-audio flags, with a selectable fallback");
    if (chapter) {
      // Use an overlapping point where Chrome has an active cue in both languages.
      assert.deepEqual(await evaluate(`(() => {
        const video = document.querySelector("video");
        window.reviewMedia = video;
        const picker = document.querySelector("#caption-track-select");
        if (!picker) throw new Error("Missing subtitle track selector");
        const options = Array.from(picker.options, option => option.textContent);
        const initial = picker.value;
        picker.value = "0";
        picker.dispatchEvent(new Event("change"));
        return [initial, options, video.paused, video.seeking, Math.round(video.currentTime * 1000), video.playbackRate];
      })()`), ["1", ["eng (#0) · English <full>", "jpn (#1) · 日本語 & 補足 (forced)"], true, false, 437, .5]);
      await until(async () => await evaluate(`(() => {
        const track = document.querySelector("video track").track;
        return track.mode === "showing" && track.activeCues?.[0]?.text === "English subtitle" &&
          document.querySelector("#caption-search input").disabled === false &&
          document.querySelector("#caption-search-status").textContent === "No matching captions.";
      })()`) ? true : null, "Changing to English should replace display and update the same search");
      assert.deepEqual(await evaluate(`(() => {
        const input = document.querySelector("#caption-search input");
        input.value = "english";
        input.dispatchEvent(new Event("input"));
        return [...document.querySelectorAll("#caption-results [data-caption-jump]")].map(row => row.textContent);
      })()`), ["0.101s · English subtitle"]);
      // Rapidly reverse the selection while an earlier request is still settling.
      await evaluate(`(() => {
        const picker = document.querySelector("#caption-track-select");
        for (const value of ["1", "0", "1"]) {
          picker.value = value;
          picker.dispatchEvent(new Event("change"));
        }
        const input = document.querySelector("#caption-search input");
        input.value = "飛鳥文化";
        input.dispatchEvent(new Event("input"));
      })()`);
      await until(async () => await evaluate(`(() => {
        const video = document.querySelector("video");
        const tracks = video.querySelectorAll("track"), results = document.querySelectorAll("#caption-results [data-caption-jump]");
        return video === window.reviewMedia && video.paused && !video.seeking && Math.abs(video.currentTime - .437) < .001 &&
          video.playbackRate === .5 && tracks.length === 1 && tracks[0].track.activeCues?.[0]?.text === "推古朝と飛鳥文化" &&
          results.length === 1 && results[0].textContent === "0.437s · 推古朝と飛鳥文化";
      })()`) ? true : null, "Rapid subtitle changes should not reset the media or restore stale cues");
      console.log("PASS: existing MP4 switched English/Japanese overlays and search at the same paused media time");
    }
    if (!chapter) {
      assert.deepEqual(await evaluate(`(() => {
        const video = document.querySelector("video"), first = document.querySelector("#mp4-loop-start"),
          last = document.querySelector("#mp4-loop-end");
        document.querySelector("#mp4-mark-end").click();
        first.value = "0.300";
        first.form.requestSubmit();
        return [last.value, video.paused, document.querySelector("#mp4-loop-status").textContent];
      })()`), ["0.437", true, "Choose a start and end inside the video, at least 0.25 seconds apart."]);
      await evaluate(`(() => {
        const video = document.querySelector("video");
        window.reviewMedia = video;
        video.currentTime = .101;
      })()`);
      await until(async () => await evaluate('!window.reviewMedia.seeking') ? true : null, "Seek to the repeat start did not finish");
      assert.equal(await evaluate(`(() => {
        const video = window.reviewMedia, first = document.querySelector("#mp4-loop-start");
        document.querySelector("#mp4-mark-start").click();
        window.reviewWraps = 0;
        video.addEventListener("seeked", () => {
          if (!video.paused && Math.abs(video.currentTime - .101) < .002) window.reviewWraps++;
        });
        first.form.requestSubmit();
        return first.value;
      })()`, true), "0.101");
      await until(async () => await evaluate(`window.reviewWraps >= 3 &&
        window.reviewMedia.playbackRate === .5 && !window.reviewMedia.paused && !window.reviewMedia.ended &&
        window.reviewMedia === document.querySelector("video") &&
        document.querySelector("#mp4-loop-status").textContent === "Repeating 0.101–0.437 s."`) ? true : null,
        "The saved MP4 did not naturally repeat twice from the marked boundary");
      await evaluate(`(() => {
        const video = window.reviewMedia;
        video.pause();
        video.currentTime = .700;
      })()`);
      await until(async () => await evaluate(`!window.reviewMedia.seeking &&
        Math.abs(window.reviewMedia.currentTime - .7) < .002 &&
        document.querySelector("#mp4-loop-clear").disabled`) ? true : null,
        "A native seek outside the repeated section did not clear it");
      await evaluate(`(() => {
        const form = document.querySelector("#mp4-loop");
        form.requestSubmit();
        document.querySelector("#mp4-loop-clear").click();
      })()`, true);
      await until(async () => await evaluate(`window.reviewMedia.currentTime > .50 && !window.reviewMedia.paused &&
        document.querySelector("#mp4-loop-clear").disabled`) ? true : null,
        "Stop repeating should allow ordinary playback beyond the end of the section");
      await evaluate('window.reviewMedia.pause()');
      console.log("PASS: existing MP4 repeated 0.101–0.437 s at half speed, then exited by scrubbing or Stop");
      await evaluate('window.reviewMedia.currentTime = .437');
      await until(async () => await evaluate('!window.reviewMedia.seeking && Math.abs(window.reviewMedia.currentTime - .437) < .001')
        ? true : null, "Seek before bookmarking did not finish");
      assert.deepEqual(await evaluate(`(() => {
        document.querySelector("#bookmark-time").click();
        return [new URL(location.href).searchParams.get("time"), window.reviewMedia.paused, window.reviewMedia.seeking];
      })()`), ["0.437", true, false]);
      await cdp("Page.reload");
      await until(async () => await evaluate(`(() => {
        const video = document.querySelector("video");
        return window.reviewMedia === undefined && video?.readyState >= 2 && video.paused && !video.seeking &&
          Math.abs(video.currentTime - .437) < .001;
      })()`) ? true : null, "Reload did not restore the saved-MP4 bookmark without playing");
      assert.deepEqual(await evaluate(`(() => {
        const video = document.querySelector("video");
        const set = (id, value) => {
          const field = document.getElementById(id);
          field.value = value; field.dispatchEvent(new Event("input"));
        };
        set("mp4-loop-start", "0.101");
        set("mp4-loop-end", "0.203"); // Even section marks shorter than the repeat minimum can be saved.
        document.querySelector("#mp4-bookmark-range").click();
        const params = new URL(location.href).searchParams;
        return [params.get("range-start"), params.get("range-end"), params.get("time"), video.paused, video.seeking];
      })()`), ["0.101", "0.203", null, true, false]);
      await cdp("Page.reload");
      await until(async () => await evaluate(`(() => {
        const video = document.querySelector("video");
        return video?.readyState >= 2 && video.paused && !video.seeking && Math.abs(video.currentTime - .101) < .001 &&
          document.querySelector("#mp4-loop-start").value === "0.101" &&
          document.querySelector("#mp4-loop-end").value === "0.203" &&
          !document.querySelector("#mp4-copy-retake").disabled &&
          document.querySelector("#mp4-loop-clear").disabled;
      })()`) ? true : null, "Reload did not restore the marked section without playing");
      assert.deepEqual(await evaluate(`(() => {
        document.querySelector("#bookmark-time").click();
        const params = new URL(location.href).searchParams;
        return [params.get("range-start"), params.get("range-end"), params.get("time")];
      })()`), [null, null, "0.101"]);
      const invalid = new URL(url);
      invalid.searchParams.set("range-start", "0.101");
      invalid.searchParams.set("range-end", "999");
      invalid.searchParams.set("time", "999");
      await cdp("Page.navigate", {url: invalid.href});
      await until(async () => await evaluate(`(() => {
        const video = document.querySelector("video");
        return video?.readyState >= 2 && video.paused && !video.seeking && video.currentTime === 0;
      })()`) ? true : null, "An out-of-bounds saved-MP4 bookmark should be ignored");
    }
  });
}


async function checkInitialReviewChapter(input: string, profile: string, startMs: number) {
  const bin = "packages/rendrix/src/cli.ts";
  const env = { ...process.env, RENDRIX_ENGINE: join(profile, "nonexistent-engine") };
  for (const [args, detail] of [
    [["--chapter", "3"], "has no chapter 3"],
    [["--chapter", "0"], "one-based integer"],
    [["--chapter", "2", "--start-time", "0.1"], "not both"],
  ] as const) {
    const proc = Bun.spawnSync([process.execPath, bin, "review-mp4", input, ...args], {env, timeout: 5000});
    assert.notEqual(proc.exitCode, 0);
    assert.match(proc.stderr.toString(), new RegExp(detail));
    assert.equal(proc.stdout.toString(), "");
  }
  const proc = Bun.spawn([process.execPath, bin, "review-mp4", input, "--chapter", "2"],
    {env, stdout: "pipe", stderr: "inherit"});
  try {
    const reader = proc.stdout.getReader(), decoder = new TextDecoder();
    let line = "";
    while (!line.includes("\n")) {
      const { done, value } = await reader.read();
      if (done) throw new Error("Chapter review exited before printing its URL");
      line += decoder.decode(value, { stream: true });
    }
    reader.releaseLock();
    const url = new URL(line.trim());
    assert.equal(url.searchParams.get("chapter"), "2");
    await inChrome(profile, async (cdp, evaluate) => {
      await cdp("Page.navigate", { url: url.href });
      await until(async () => await evaluate(`(() => {
        const video = document.querySelector("video");
        const picker = document.querySelector("#chapter-jump select");
        const start = Number(document.querySelector("#mp4-loop-start")?.value);
        const end = Number(document.querySelector("#mp4-loop-end")?.value);
        return video?.readyState >= 2 && !video.seeking && video.paused &&
          Math.abs(video.currentTime - ${startMs / 1000}) < 0.002 && picker?.selectedIndex === 1 &&
          start === ${startMs / 1000} && end === Math.floor(video.duration * 1000) / 1000 &&
          !document.querySelector("#mp4-copy-retake").disabled;
      })()`) ? true : null, "Review did not open paused with the second chapter's exact range");
      // An explicit bookmark time takes precedence over a chapter deep link.
      url.searchParams.set("time", "0.437");
      await cdp("Page.navigate", { url: url.href });
      await until(async () => await evaluate(`(() => {
        const video = document.querySelector("video");
        return video?.readyState >= 2 && !video.seeking && video.paused &&
          Math.abs(video.currentTime - .437) < 0.002 && document.querySelector("#mp4-loop-start")?.value === "";
      })()`) ? true : null, "Bookmark time did not take precedence");
    });
  } finally {
    if (proc.exitCode === null && proc.signalCode === null) proc.kill("SIGTERM");
    await proc.exited;
  }
  assert.equal(proc.exitCode, 0);
}

async function checkSilentPng(url: string, profile: string, downloads: string, expected: Buffer[]) {
  await mkdir(downloads);
  const gates = new Map([9, 10].map(frame => [frame, Promise.withResolvers<void>()]));
  const requested: number[] = [];
  // Hold real frame responses at the HTTP boundary, not by replacing browser
  // fetch. The page, modules and frame bytes still come from the native server.
  const proxy = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const path = new URL(request.url).pathname;
      if (path === "/" || path === "/metadata" || path === "/client.js") return fetch(new URL("." + path, url));
      const match = /^\/frame\/(9|10)$/.exec(path);
      if (!match) return new Response(null, { status: 404 });
      const frame = Number(match[1]);
      requested.push(frame);
      await gates.get(frame)!.promise;
      return fetch(new URL("." + path, url));
    },
  });
  try {
    await inChrome(profile, async (cdp, evaluate) => {
      await cdp("Page.setDownloadBehavior", { behavior: "allow", downloadPath: downloads });
      await cdp("Page.navigate", { url: proxy.url.href });
      try {
        await until(async () => requested.includes(9) ? true : null, "No initial frame request");
      } catch (error) {
        const detail = await evaluate<string>('document.querySelector("#preview")?.textContent ?? document.title');
        throw new Error(`${String(error)}. Preview: ${detail}`, { cause: error });
      }
      assert.equal(await evaluate('document.querySelector("#save-preview-png")?.disabled'), true,
        "Save was not disabled while the initial frame was loading");

      async function waitDisplayed(number: number) {
        await until(async () => await evaluate(
          `document.querySelector('[data-role=frame]')?.textContent?.startsWith("Displayed frame: ${number} of") &&
            !document.querySelector("#save-preview-png").disabled`,
        ) ? true : null, "Preview did not show frame " + number);
      }
      async function clickAndCheck(number: number, source: Buffer) {
        await evaluate('document.querySelector("#save-preview-png").click()', true);
        const file = join(downloads, `frame-${number}.png`);
        const data = await until(async () => await Bun.file(file).exists() ? readFile(file) : null,
          "Browser did not download the displayed PNG: " + number);
        assert.deepEqual(data, source, "Download bytes differ from the native PNG");
      }

      assert.equal(await evaluate('document.querySelector("input[type=checkbox]")?.checked'), true,
        "Silent preview did not initialize its loop from launch settings");
      gates.get(9)!.resolve();
      await waitDisplayed(10);
      await evaluate(`(() => {
        const input = document.querySelector("form input");
        input.value = "11";
        input.form.requestSubmit();
      })()`);
      await until(async () => requested.includes(10) ? true : null,
        "Preview did not request the next frame");
      await clickAndCheck(10, expected[0]!);
      gates.get(10)!.resolve();
      await waitDisplayed(11);
      await clickAndCheck(11, expected[1]!);
      assert.deepEqual(requested, [9, 10], "Saving triggered another frame request");
    });
  } finally {
    for (const gate of gates.values()) gate.resolve();
    await proxy.stop(true);
  }
}

async function checkSilentCuts(url: URL, profile: string, downloads: string, expected: Buffer) {
  await mkdir(downloads);
  await inChrome(profile, async (cdp, evaluate) => {
    await cdp("Page.setDownloadBehavior", { behavior: "allow", downloadPath: downloads });
    const start = new URL(url);
    start.searchParams.set("frame", "7"); // Discarded source frame falls back to the configured frame.
    await cdp("Page.navigate", { url: start.href });
    const waitDisplayed = (frame: number) => until(async () => await evaluate(
      `document.querySelector('[data-role="frame"]')?.textContent === "Displayed frame: ${frame} of 20"`,
    ) ? true : null, "Silent cuts did not display source frame " + frame);
    await waitDisplayed(5);
    const exportRange = () => evaluate('document.querySelector("#preview-export-frames")?.value');
    const action = (label: string) => evaluate(`Array.from(document.querySelectorAll("button"))
      .find(button => button.textContent === ${JSON.stringify(label)}).click()`);
    assert.equal(await exportRange(), "--frames 1-4,12-14");
    await action("Set In");
    assert.equal(await exportRange(), "--frames 4-4,12-14");
    await evaluate(`document.querySelector('section').dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }))`);
    await waitDisplayed(13);
    assert.equal(await evaluate(`(() => {
      const input = document.querySelector("form input");
      input.value = "9";
      input.form.requestSubmit();
      return input.validationMessage;
    })()`), "That source frame is not in a kept range.");
    await waitDisplayed(13);
    await action("Set Out");
    assert.equal(await exportRange(), "--frames 4-4,12-12");
    await action("Clear Range");
    assert.equal(await exportRange(), "--frames 1-4,12-14");
    await evaluate(`(() => {
      const input = document.querySelector("form input");
      input.value = "15";
      input.dispatchEvent(new Event("input"));
      input.form.requestSubmit();
    })()`);
    await waitDisplayed(15);
    await evaluate('document.querySelector("#save-preview-png").click()', true);
    const file = join(downloads, "frame-15.png");
    assert.deepEqual(await until(async () => await Bun.file(file).exists() ? readFile(file) : null,
      "The kept PNG was not downloaded under its source frame number"), expected);
  });
}

async function checkSnapshotSubtitles(url: string, profile: string) {
  await inChrome(profile, async (cdp, evaluate) => {
    await cdp("Page.navigate", { url });
    await until(async () => await evaluate(`(() => {
      const video = document.querySelector("video"), picker = document.querySelector("#caption-track-select");
      // Source frame 13 maps to packed frame 4; the player seeks to its 10-fps midpoint.
      return video?.readyState >= 2 && picker?.value === "1" && !video.seeking && Math.abs(video.currentTime - .45) < .01;
    })()`) ? true : null, "Multi-track native snapshot did not open on its selected source frame");
    await evaluate(`(() => {
      const video = document.querySelector("video");
      window.snapshotMedia = { video, src: video.currentSrc, time: video.currentTime };
      video.playbackRate = .75;
      document.querySelector("#caption-search").open = true;
    })()`);
    const check = async (index: number, label: string) => until(async () => await evaluate(`(() => {
      const {video, src, time} = window.snapshotMedia;
      const track = video.querySelector("track")?.track, result = document.querySelector("#caption-results [data-caption-jump]");
      const vtt = document.querySelector("#preview-caption-download");
      return video === document.querySelector("video") && video.currentSrc === src && Math.abs(video.currentTime - time) < .001 &&
        video.paused && video.playbackRate === .75 && video.querySelectorAll("track").length === 1 &&
        track?.activeCues?.[0]?.text === ${JSON.stringify(label)} && result?.textContent.includes(${JSON.stringify(label)}) &&
        vtt.href.endsWith("/subtitle/${index}.vtt");
    })()`) ? true : null, "Subtitle display, search and download should switch together on the same MP4");
    await check(1, "日本語");
    // First chapter crosses the removed frames 4–11. Last chapter is one
    // kept frame: valid for export, but not long enough for A/B playback.
    for (const [chapter, bounds, flags, tooShort] of [
      ["1", ["1", "12"], "--frames 1-3,12-12", false],
      ["13", ["13", "15"], "--frames 13-15", false],
      ["16", ["16", "16"], "--frames 16-16", true],
    ] as const) {
      assert.deepEqual(await evaluate(`(() => {
        const select = document.querySelector("#chapter-jump select");
        select.value = ${JSON.stringify(chapter)};
        document.querySelector("#snapshot-use-chapter").click();
        return [document.querySelector("#loop-first").value, document.querySelector("#loop-last").value,
          document.querySelector("#snapshot-export-frames").value,
          document.querySelector("#loop-status").textContent.includes("Too short"),
          document.querySelector("#snapshot-copy-frames").disabled];
      })()`), [...bounds, flags, tooShort, false]);
      await check(1, "日本語");
    }

    await evaluate('document.querySelector("#caption-results [data-caption-range]").click()');
    assert.equal(await evaluate('document.querySelector("#snapshot-export-frames").value'), "--frames 12-15");
    await check(1, "日本語");
    await evaluate(`(() => {
      const picker = document.querySelector("#caption-track-select");
      for (const value of ["0", "1", "0"]) {
        picker.value = value;
        picker.dispatchEvent(new Event("change"));
      }
    })()`);
    await check(0, "English");
    await evaluate('document.querySelector("#caption-visible").click()');
    await evaluate(`(() => {
      const picker = document.querySelector("#caption-track-select");
      picker.value = "1";
      picker.dispatchEvent(new Event("change"));
    })()`);
    await check(1, "日本語");
    assert.equal(await evaluate('document.querySelector("video track").track.mode'), "hidden");
    assert.equal(await evaluate('document.querySelector("#caption-visible").checked'), false);
    // Restoring from the native text track menu must also update the page control.
    await evaluate('document.querySelector("video track").track.mode = "showing"');
    await until(async () => await evaluate('document.querySelector("#caption-visible").checked') ? true : null,
      "Native subtitle visibility was not reflected in the review checkbox");
    await evaluate(`(() => {
      const picker = document.querySelector("#caption-track-select");
      picker.value = "0";
      picker.dispatchEvent(new Event("change"));
    })()`);
    await check(0, "English");
    const rangeState = () => evaluate(`[
      document.querySelector("#snapshot-export-frames").value,
      document.querySelector("#snapshot-copy-frames").disabled
    ]`);
    const bounds = (a: string, b: string) => evaluate(`(() => {
      const values = ${JSON.stringify([a,b])};
      for (const [i,id] of ["#loop-first", "#loop-last"].entries()) {
        const input = document.querySelector(id);
        input.value = values[i];
        input.dispatchEvent(new Event("input"));
      }
    })()`);
    await evaluate('document.querySelector("#caption-results [data-caption-range]").click()');
    assert.deepEqual(await rangeState(), ["--frames 12-14", false]);
    await check(0, "English");
    await bounds("", "");
    assert.deepEqual(await rangeState(), ["--frames 1-3,12-16", false]);
    await evaluate('document.querySelector("#loop-out").click()');
    assert.deepEqual(await rangeState(), ["--frames 1-3,12-13", false]);
    await bounds("2", "13");
    assert.deepEqual(await rangeState(), ["--frames 2-3,12-13", false]);
    await evaluate(`(() => {
      Object.defineProperty(navigator, "clipboard", {
        configurable: true, value: { writeText: async value => { window.copiedFrameRange = value; } }
      });
      document.querySelector("#snapshot-copy-frames").click();
    })()`);
    assert.equal(await evaluate("window.copiedFrameRange"), "--frames 2-3,12-13");
    await bounds("7", "13");
    assert.deepEqual(await rangeState(), ["", true]);
    await bounds("13", "2");
    assert.deepEqual(await rangeState(), ["", true]);
    await bounds("12", "12");
    assert.deepEqual(await rangeState(), ["--frames 12-12", false]);
    await evaluate(`(() => {
      navigator.clipboard.writeText = async () => { throw new Error("clipboard denied"); };
      document.querySelector("#snapshot-copy-frames").click();
    })()`);
    await until(async () => await evaluate(`(() => {
      const field = document.querySelector("#snapshot-export-frames");
      return document.activeElement === field && field.selectionStart === 0 && field.selectionEnd === field.value.length;
    })()`) ? true : null, "Export range should be manually selectable when clipboard permission is denied");
    await check(0, "English");
    const atFrame = (frame: number, seconds: number) => until(async () => await evaluate(`(() => {
      const video = document.querySelector("video");
      return video?.readyState >= 2 && !video.seeking && video.paused &&
        Math.abs(video.currentTime - ${seconds}) < .01 &&
        document.querySelector("#frame-position")?.textContent.startsWith("Source frame ${frame} ");
    })()`) ? true : null, "Native snapshot did not show source frame " + frame);
    await evaluate(`(() => {
      const input = document.querySelector("#jump input");
      input.value = "15";
      input.form.requestSubmit();
    })()`);
    await atFrame(15, .65);
    await evaluate('window.bookmarkMedia = document.querySelector("video"); document.querySelector("#bookmark-frame").click()');
    const bookmarked = await evaluate("location.href") as string;
    assert.equal(new URL(bookmarked).searchParams.get("frame"), "15");
    assert.equal(await evaluate('window.bookmarkMedia === document.querySelector("video")'), true);
    await atFrame(15, .65);
    await cdp("Page.reload");
    await until(async () => await evaluate('typeof window.bookmarkMedia') === "undefined" ? true : null,
      "The bookmarked preview document did not reload");
    await atFrame(15, .65);
    await bounds("7", "13");
    assert.equal(await evaluate('document.querySelector("#snapshot-bookmark-range").disabled'), true);
    await bounds("2", "13");
    await evaluate('document.querySelector("#snapshot-bookmark-range").click()');
    const selection = new URL(await evaluate("location.href") as string);
    assert.equal(selection.searchParams.get("frame-in"), "2");
    assert.equal(selection.searchParams.get("frame-out"), "13");
    assert.equal(selection.searchParams.has("frame"), false);
    await atFrame(15, .65);
    await cdp("Page.reload");
    await atFrame(2, .15);
    assert.deepEqual(await rangeState(), ["--frames 2-3,12-13", false]);
    await evaluate('document.querySelector("#bookmark-frame").click()');
    const point = new URL(await evaluate("location.href") as string);
    assert.equal(point.searchParams.get("frame"), "2");
    assert.equal(point.searchParams.has("frame-in"), false);
    assert.equal(point.searchParams.has("frame-out"), false);

    const discarded = new URL(url);
    discarded.searchParams.set("frame-in", "7");
    discarded.searchParams.set("frame-out", "13");
    discarded.searchParams.set("frame", "7");
    await cdp("Page.navigate", { url: discarded.href });
    await atFrame(13, .45);
    assert.deepEqual(await rangeState(), ["--frames 1-3,12-16", false]);
  });
}

async function checkRefreshButton(profile: string) {
  const project = await mkdtemp(join("tests", ".refresh-browser-"));
  const entry = join(project, "entry.tsx");
  const originalSource = await Bun.file("tests/fixture.tsx").text();
  const manifest = join(project, "captions.json");
  const tracks = [
    { captionsFile: "en.srt", language: "eng" },
    { captionsFile: "ja-review.srt", language: "jpn" },
    { captionsFile: "ja-other.srt", language: "jpn" },
  ];
  for (const track of tracks) {
    await Bun.write(join(project, track.captionsFile), "1\n00:00:00,000 --> 00:00:00,120\n" + track.captionsFile + "\n");
  }
  await Bun.write(manifest, JSON.stringify(tracks));
  await Bun.write(entry, originalSource);
  const cli = Bun.spawn([process.execPath, "packages/rendrix/src/cli.ts", "preview",
    entry, "--audio", "--refreshable", "--caption-manifest", manifest, "--renderer", "cpu"],
  { stdin: "ignore", stdout: "pipe", stderr: "inherit" });
  const reader = cli.stdout.getReader();
  try {
    let line = "";
    const timer = setTimeout(() => { if (cli.exitCode === null) cli.kill(); }, 20_000);
    try {
      while (!line.includes("\n")) {
        const { value, done } = await reader.read();
        if (done) throw new Error("Refresh CLI did not print its session URL");
        line += new TextDecoder().decode(value);
      }
    } finally { clearTimeout(timer); reader.releaseLock(); }
    const address = new URL(line.trim());
    await inChrome(profile, async (cdp, evaluate) => {
      await cdp("Page.navigate", { url: address.href });
      await until(async () => await evaluate('document.querySelector("video")?.readyState >= 2') ? true : null,
        "The initial refreshable preview did not load");
      await evaluate(`(() => {
        const frame = document.querySelector("#jump input");
        frame.value = "2";
        frame.form.requestSubmit();
      })()`);
      const frameShown = 'document.querySelector("#frame-position")?.textContent.startsWith("Source frame 2 ")';
      await until(async () => await evaluate(frameShown) ? true : null, "Could not select source frame 2");
      const original = await evaluate("location.pathname");
      const generation = new URL(String(original), address);
      const originalBytes = new Uint8Array(await (await fetch(new URL("preview.mp4", generation))).arrayBuffer());
      await Bun.write(entry, "export default (");
      await evaluate('document.querySelector("#refresh-preview").click()');
      await until(async () => await evaluate(`!document.querySelector("#refresh-preview").disabled &&
        document.querySelector("#refresh-preview-status").textContent.includes("Could not rebuild") &&
        location.pathname === ${JSON.stringify(original)} &&
        document.querySelector("video")?.readyState >= 2`)
        ? true : null, "A bad edit did not leave the previous preview ready and retryable");
      assert.deepEqual(new Uint8Array(await (await fetch(new URL("preview.mp4", generation))).arrayBuffer()), originalBytes);
      // Simulate an existing subsection bookmark. The viewer later chooses
      // another frame while rebuilding; the stale bookmark must not win.
      await evaluate(`(() => {
        const url = new URL(location.href);
        url.searchParams.set("frame-in", "2");
        url.searchParams.set("frame-out", "3");
        history.replaceState(history.state, "", url);
      })()`);
      const editedSource = originalSource.replace("#102030", "#18dd24");
      assert.notEqual(editedSource, originalSource);
      await Bun.write(entry, editedSource);
      // Another Japanese track now occupies the old index; the chosen file moves to index 2.
      await Bun.write(manifest, JSON.stringify([tracks[0], tracks[2], tracks[1]]));
      await evaluate(`(() => {
        // Hold back the response so navigation cannot race the editor's second seek.
        const fetchNow = window.fetch.bind(window);
        let release;
        const gate = new Promise(resolve => { release = resolve; });
        window.releasePreviewRefresh = release;
        window.fetch = async (input, init) => {
          const response = await fetchNow(input, init);
          if (input === "../../refresh" && init?.method === "POST") await gate;
          return response;
        };
        document.querySelector("#refresh-preview").click();
      })()`);
      await until(async () => await evaluate('document.querySelector("#refresh-preview").disabled') ? true : null,
        "Refresh did not start");
      await evaluate(`(() => {
        const frame = document.querySelector("#jump input");
        frame.value = "1";
        frame.form.requestSubmit();
      })()`);
      const latestFrameShown = 'document.querySelector("#frame-position")?.textContent.startsWith("Source frame 1 ")';
      await until(async () => await evaluate(latestFrameShown) ? true : null, "Could not seek while rebuilding");
      await evaluate(`(() => {
        const speed = document.querySelector("#speed");
        speed.value = "1.5";
        speed.dispatchEvent(new Event("change"));
        const loop = document.querySelector("#loop-range");
        loop.checked = true;
        loop.dispatchEvent(new Event("change"));
        const subtitles = document.querySelector("#caption-track-select");
        subtitles.value = "1";
        subtitles.dispatchEvent(new Event("change"));
        document.querySelector("#caption-visible").click();
        window.releasePreviewRefresh();
      })()`);
      await until(async () => await evaluate(`location.pathname !== ${JSON.stringify(original)} &&
        new URL(location.href).searchParams.get("frame") === "1" && (${latestFrameShown}) &&
        !new URL(location.href).searchParams.has("frame-in") &&
        !new URL(location.href).searchParams.has("frame-out") &&
        document.querySelector("video")?.readyState >= 2 && !document.querySelector("video").seeking &&
        document.querySelector("video").playbackRate === 1.5 && document.querySelector("#speed").value === "1.5" &&
        document.querySelector("video").loop && document.querySelector("#loop-range").checked &&
        document.querySelector("#caption-track-select").value === "2" &&
        document.querySelector("video track")?.src.endsWith("/subtitle/2.vtt") &&
        document.querySelector("video track").track.mode === "hidden" &&
        !document.querySelector("#caption-visible").checked`)
        ? true : null, "New generation did not restore the frame selected during rebuild");
      const latest = new URL(String(await evaluate("location.pathname")), address);
      assert.match(await (await fetch(new URL("subtitle/2.vtt", latest))).text(), /ja-review/);
      assert.notDeepEqual(new Uint8Array(await (await fetch(new URL("preview.mp4", latest))).arrayBuffer()), originalBytes);
      await until(async () => await evaluate(`(() => {
        const video = document.querySelector("video");
        const canvas = document.createElement("canvas");
        canvas.width = video.videoWidth; canvas.height = video.videoHeight;
        const context = canvas.getContext("2d");
        context.drawImage(video, 0, 0);
        const [red, green, blue] = context.getImageData(canvas.width - 7, canvas.height - 7, 1, 1).data;
        return green > 140 && green > red + 80 && green > blue + 80;
      })()`) ? true : null, "Chrome did not decode the corrected edit's green background");
    });
  } finally {
    if (cli.exitCode === null) cli.kill("SIGTERM");
    await cli.exited;
    await rm(project, { recursive: true, force: true });
  }
}

const dir = await mkdtemp(join(tmpdir(), "rendrix-snapshot-browser-"));
try {
  const tone = join(dir, "tone.wav");
  const captionsFile = join(dir, "字幕.srt");
  await Bun.write(captionsFile, [
    "1\n00:00:00,700 --> 00:00:00,950\n範囲に入る",
    "2\n00:00:01,000 --> 00:00:01,300\n推古朝 <確認> & メモ",
    "3\n00:00:01,500 --> 00:00:01,900\n終わり",
    "4\n00:00:01,900 --> 00:00:02,100\n範囲の外",
  ].join("\n\n"));
  const generate = Bun.spawnSync([process.env.RENDRIX_FFMPEG ?? "ffmpeg", "-v", "error",
    "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=2",
    "-ac", "2", "-c:a", "pcm_s16le", tone], { stderr: "inherit" });
  assert.equal(generate.exitCode, 0);
  await withPreviewServer({ input: "tests/preview-range-fixture.tsx", renderer: "cpu",
    audio: true, audioWav: tone, captionsFile, startFrame: 8, endFrame: 17, initialFrame: 10, initialLoop: true,
    chapters: [{ startFrame: 0, title: "飛鳥" }, { startFrame: 7, title: "東山 <資料> & 確認" }] }, ({ url }) => checkSnapshot(url.href, join(dir, "chrome")));
  console.log("PASS: native A/V preview seeks, loops and shows clipped UTF-8 captions on the same MP4 in Chrome");
  const firstTrack = join(dir, "snapshot-first.srt"), secondTrack = join(dir, "snapshot-second.srt");
  await Bun.write(firstTrack, "1\n00:00:01,100 --> 00:00:01,500\nEnglish\n");
  await Bun.write(secondTrack, "1\n00:00:01,200 --> 00:00:01,600\n日本語\n");
  await withPreviewServer({ input: "tests/preview-range-fixture.tsx", renderer: "cpu", audio: true, audioWav: tone,
    frameRanges: [{startFrame: 1, endFrame: 4}, {startFrame: 12, endFrame: 17}], initialFrame: 13,
    chapters: [{ startFrame: 0, title: "切り抜き" }, { startFrame: 4, title: "比較" }, { startFrame: 7, title: "最後" }],
    subtitleTracks: { tracks: [{captionsFile: firstTrack, language: "eng"}, {captionsFile: secondTrack, language: "jpn"}], initial: 1 },
  }, ({ url }) => checkSnapshotSubtitles(url.href, join(dir, "chrome-snapshot-subtitles")));
  console.log("PASS: native snapshot switches subtitles, selects caption frames and restores a bookmarked frame");
  await checkRefreshButton(join(dir, "chrome-refresh"));
  console.log("PASS: Chrome refresh restores the selected caption file even after two same-language tracks are reordered");
  const mp4 = join(dir, "既存.mp4"), reviewText = join(dir, "レビュー字幕.srt");
  assert.equal(Bun.spawnSync([process.env.RENDRIX_FFMPEG ?? "ffmpeg", "-v", "error",
    "-f", "lavfi", "-i", "testsrc2=s=64x64:r=10:d=1.4", "-i", tone,
    "-f", "lavfi", "-i", "sine=frequency=660:sample_rate=44100:duration=1.4", "-t", "1.4",
    "-map", "0:v", "-map", "1:a", "-map", "2:a", "-c:v", "libx264", "-threads:v", "1", "-c:a", "aac",
    "-metadata:s:a:0", "language=eng", "-metadata:s:a:1", "language=jpn", "-movflags", "+faststart", mp4],
    { stderr: "inherit" }).exitCode, 0);
  await Bun.write(reviewText, ["1", "00:00:00,437 --> 00:00:00,690", "推古朝 <確認>", ""].join("\n"));
  const original = await Bun.file(mp4).bytes();
  await withMp4Review({ input: mp4, captionsFile: reviewText }, ({ url }) => checkMp4Review(url.href, join(dir, "chrome-review")));
  assert.deepEqual(await Bun.file(mp4).bytes(), original);
  console.log("PASS: Chrome reviewed the unchanged existing MP4, searched Japanese captions and copied the original clock");
  const embedded = join(dir, "内蔵字幕.mp4"), en = join(dir, "first.srt"), ja = join(dir, "second.srt"),
    chapterMetadata = join(dir, "review chapters.txt");
  await Bun.write(en, ["1", "00:00:00,101 --> 00:00:00,600", "English subtitle", ""].join("\n"));
  await Bun.write(ja, ["1", "00:00:00,437 --> 00:00:00,690", "推古朝と飛鳥文化", ""].join("\n"));
  const duration = Bun.spawnSync([process.env.RENDRIX_FFPROBE ?? "ffprobe", "-v", "error", "-show_entries", "format=duration",
    "-of", "default=nokey=1:noprint_wrappers=1", mp4]);
  assert.equal(duration.exitCode, 0);
  // 1.001 s multiplied by 1000 falls just below the chapter's integer offset.
  const chapter = { startMs: 1001, title: '飛鳥 <史料> & "確認"' };
  const endMs = Math.round(Number(duration.stdout.toString().trim()) * 1000);
  assert(endMs > chapter.startMs);
  await Bun.write(chapterMetadata, [";FFMETADATA1", "[CHAPTER]", "TIMEBASE=1/1000", "START=0", "END=" + chapter.startMs,
    "title=導入", "[CHAPTER]", "TIMEBASE=1/1000", "START=" + chapter.startMs, "END=" + endMs, "title=" + chapter.title, ""].join("\n"));
  assert.equal(Bun.spawnSync([process.env.RENDRIX_FFMPEG ?? "ffmpeg", "-nostdin", "-v", "error",
    "-i", mp4, "-i", en, "-i", ja, "-f", "ffmetadata", "-i", chapterMetadata,
    "-map", "0:v", "-map", "0:a", "-map", "1:s", "-map", "2:s", "-map_chapters", "3",
    "-c:v", "copy", "-c:a", "copy", "-c:s", "mov_text", "-metadata:s:s:0", "language=eng",
    "-metadata:s:s:1", "language=jpn", "-metadata:s:s:0", "handler_name=English <full>",
    "-metadata:s:s:1", "handler_name=日本語 & 補足", "-disposition:s:1", "forced",
    "-movflags", "+faststart", embedded],
    { stderr: "inherit" }).exitCode, 0);
  const embeddedBytes = await Bun.file(embedded).bytes();
  const reviewProcess = Bun.spawn([process.execPath, "packages/rendrix/src/cli.ts", "review-mp4", embedded, "--embedded-captions", "--caption-track", "1", "--embedded-chapters", "--start-time", "0.437"],
    { stdout: "pipe", stderr: "inherit", env: { ...process.env, RENDRIX_ENGINE: join(dir, "nonexistent-engine") } });
  try {
    const reader = reviewProcess.stdout.getReader();
    const decoder = new TextDecoder();
    let line = "";
    while (!line.includes("\n")) {
      const { done, value } = await reader.read();
      if (done) throw new Error("Embedded review exited before printing a URL");
      line += decoder.decode(value, { stream: true });
    }
    reader.releaseLock();
    const url = new URL(line.trim());
    assert.equal(url.hostname, "127.0.0.1");
    assert.equal(url.searchParams.get("time"), "0.437");
    assert.deepEqual(await (await fetch(new URL("subtitle/1.json", url))).json(), [
      { startMs: 437, endMs: 690, text: "推古朝と飛鳥文化" },
    ]);
    await checkMp4Review(url.href, join(dir, "chrome-embedded"), "飛鳥文化", "推古朝と飛鳥文化", chapter, .437);
  } finally {
    if (reviewProcess.exitCode === null && reviewProcess.signalCode === null) reviewProcess.kill("SIGTERM");
    await reviewProcess.exited;
  }
  assert.equal(reviewProcess.exitCode, 0);
  await checkInitialReviewChapter(embedded, join(dir, "chrome-open-chapter"), chapter.startMs);
  assert.deepEqual(await Bun.file(embedded).bytes(), embeddedBytes);
  console.log("PASS: Chrome searched embedded subtitles and jumped to the saved MP4 chapters without changing its bytes");
  const expected = await Promise.all([9, 10].map(async frame => {
    const out = join(dir, `native-${frame}.png`);
    await renderStill({ input: "tests/preview-range-fixture.tsx", renderer: "cpu", frame, out });
    return readFile(out);
  }));
  await withPreviewServer({ input: "tests/preview-range-fixture.tsx", renderer: "cpu",
    startFrame: 8, endFrame: 12, initialFrame: 9, initialLoop: true }, ({ url }) => checkSilentPng(url.href, join(dir, "chrome-silent"), join(dir, "downloads"), expected));
  console.log("PASS: browser downloads the exact displayed native PNG, even during a pending seek, without another render");
  const kept = join(dir, "kept-frame.png");
  await renderStill({ input: "tests/preview-range-fixture.tsx", renderer: "cpu", frame: 14, out: kept });
  const keptBytes = await readFile(kept);
  await withPreviewServer({ input: "tests/preview-range-fixture.tsx", renderer: "cpu", initialFrame: 4,
    frameRanges: [{startFrame: 1, endFrame: 5}, {startFrame: 12, endFrame: 15}],
  }, ({ url }) => checkSilentCuts(url, join(dir, "chrome-cuts"), join(dir, "cuts-downloads"), keptBytes));
  console.log("PASS: silent Chrome preview skipped a cut, rejected a gap jump, and downloaded the exact kept PNG by source number");
} finally {
  await rm(dir, { recursive: true, force: true });
}
