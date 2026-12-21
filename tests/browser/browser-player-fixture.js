import {Player, PreviewMediaError} from "../../packages/rendrix/src/preview-player.tsx";
import {createElement,createRef} from "react";
import {flushSync} from "react-dom";
import {createRoot} from "react-dom/client";
import {mountBrowserPlayer} from "../../packages/rendrix/src/browser-player.ts";
void (async () => {
  const a = document.querySelector("#a");
  const b = document.querySelector("#b");
  const ctxs = new WeakMap();
  const paints = [];
  let unblock;
  let fail = true;
  let ticks = 0;
  let tick;
  const clock = {now:()=>ticks,request:fn=>{tick=fn;return 1},cancel:()=>{tick=null}};
  const step = t=>{ticks=t;const fn=tick;tick=null;if(fn)fn(t)};
  const good = (x,msg)=>{if(!x)throw new Error(msg)};
  const settle = async()=>{for(let j=0;j<20;j++)await Promise.resolve()};
  const mount = host=>mountBrowserPlayer(host,{label:host.id,durationInFrames:4,fps:10,clock,
    async load(i) {
      if(host===a && i===1)return await new Promise(r=>{unblock=r});
      if(host===a && i===2 && fail)throw undefined;
      return i;
    },
    display(el,i){
      let ctx=ctxs.get(el);
      if(!ctx){const c=document.createElement("canvas");c.width=c.height=1;el.append(c);ctx=c.getContext("2d");ctxs.set(el,ctx)}
      ctx.fillStyle="rgb("+ (i*75)+",0,0)";ctx.fillRect(0,0,1,1);paints.push([host.id,i]);
    }});
  const p = mount(a), q = mount(b);
  const btn = p.root.querySelector("button");
  const range = p.root.querySelector("input");
  const red = () => a.querySelector("canvas").getContext("2d").getImageData(0,0,1,1).data[0];
  const seek = i=>{range.value=i;range.dispatchEvent(new Event("input"))};
  try {
  await settle(); good(red()===0,"initial paint"); good(q.root.querySelector("canvas")!==null,"second mount");
  seek(1); await settle(); good(red()===0,"last frame retained during wait");
  seek(3); unblock(1); await settle(); good(red()===225 && !paints.some(([h,i])=>h==="a"&&i===1),"only latest paints");
  seek(2); await settle(); good(red()===225 && btn.textContent==="Retry","failure retains last");
  fail=false;btn.click();await settle();good(red()===150 && btn.textContent==="Play","retry");
  btn.click();step(110);await settle();good(red()===225 && btn.textContent==="Pause","last held");
  step(210);await settle();good(btn.textContent==="Replay","ends only afterwards");
  const events = [];
  q.addEventListener("frameupdate", event => events.push(event.detail.frame));
  q.addEventListener("play", () => events.push("play"));
  q.addEventListener("pause", () => events.push("pause"));
  await q.seekTo(1);
  good(q.getCurrentFrame()===1,"API seek");
  q.play(); good(q.isPlaying(),"API play");
  q.pause(); good(!q.isPlaying() && events.join(",")==="1,play,pause","API events");
  const key = (target, key, options = {}) => target.dispatchEvent(new KeyboardEvent("keydown",
    {key, cancelable:true, bubbles:true, ...options}));
  q.root.focus();
  good(document.activeElement === q.root,"player has keyboard focus");
  good(!key(q.root,"End"),"handled End does not scroll"); await settle();
  good(q.getCurrentFrame()===3,"End seeks to last frame");
  key(q.root,"ArrowRight"); await settle(); good(q.getCurrentFrame()===3,"right clamps at end");
  key(q.root,"ArrowLeft"); await settle(); good(q.getCurrentFrame()===2,"left steps one frame");
  key(q.root,"Home"); await settle(); good(q.getCurrentFrame()===0,"Home seeks to first frame");
  key(q.root,"ArrowLeft"); await settle(); good(q.getCurrentFrame()===0,"left clamps at start");
  key(q.root,"ArrowRight"); await settle(); good(q.getCurrentFrame()===1,"right steps one frame");
  good(key(q.root,"ArrowRight",{ctrlKey:true}) && q.getCurrentFrame()===1,"ignores modifiers");
  good(key(q.root.querySelector("input"),"ArrowRight"),"slider keeps native keys");
  key(q.root," "); good(q.isPlaying(),"Space plays");
  key(q.root," ",{repeat:true}); good(q.isPlaying(),"held Space does not toggle");
  key(q.root," "); good(!q.isPlaying(),"Space pauses");
  good(p.getCurrentFrame()===3,"keyboard affects only focused player");
  await q.seekTo(0);
  const rate = q.root.querySelector("select[aria-label='Playback speed']");
  good(rate.value==="1" && key(rate,"ArrowRight"),"speed is labeled and keeps native keys");
  const setSpeed = value => {rate.value=value;rate.dispatchEvent(new Event("change"));};
  setSpeed("2"); q.play(); step(260); await settle();
  good(q.getCurrentFrame()===1,"2× advances one frame in 50 ms at 10 fps");
  step(285); setSpeed("0.5"); step(384); await settle();
  good(q.getCurrentFrame()===1,"half speed preserves partial frame at switch");
  step(386); await settle();
  const redB=()=>b.querySelector("canvas").getContext("2d").getImageData(0,0,1,1).data[0];
  good(q.getCurrentFrame()===2 && redB()===150 && p.getCurrentFrame()===3,"new rate paints the right frame without affecting the other player");
  q.pause();
  const loop = q.root.querySelector("input[type=checkbox]");
  good(!loop.checked && loop.labels[0].textContent.trim()==="Loop", "loop is opt-in with a visible label");
  setSpeed("1");
  await q.seekTo(3);
  loop.click();
  q.play();
  step(486); await settle();
  good(q.isPlaying() && q.getCurrentFrame()===0 && redB()===0, "loop wraps and paints the first frame");
  loop.click();
  step(786); await settle();
  good(q.isPlaying() && q.getCurrentFrame()===3, "disabling loop keeps the current pass");
  step(886); await settle();
  good(!q.isPlaying() && q.root.querySelector("button").textContent==="Replay", "stops after the current pass");
  const marker = label => [...q.root.querySelectorAll("button")].find(button => button.textContent === label);
  await q.seekTo(1); marker("Set In").click();
  await q.seekTo(2); marker("Set Out").click();
  const scrubQ = q.root.querySelector("input[type=range]");
  good(scrubQ.min === "1" && scrubQ.max === "2", "marks update scrub bounds");
  const frameNumber = q.root.querySelector("input[type=number]");
  good(frameNumber.min === "2" && frameNumber.max === "3", "jump accepts one-based frames inside the markers");
  frameNumber.value = "1";
  good(!frameNumber.checkValidity(), "jump rejects a frame before In");
  frameNumber.form.dispatchEvent(new SubmitEvent("submit", {cancelable:true})); await settle();
  good(q.getCurrentFrame()===2, "synthetic invalid form submission cannot leave the marked range");
  frameNumber.value = "2";
  frameNumber.form.requestSubmit(); await settle();
  good(q.getCurrentFrame()===1 && redB()===75 && frameNumber.value==="", "Go jumps to the one-based frame and clears the field");
  key(q.root,"Home"); await settle();
  good(q.getCurrentFrame()===1 && redB()===75,"Home seeks and paints In");
  loop.click(); q.play();
  step(986); await settle();
  good(q.getCurrentFrame()===2 && redB()===150,"Out is rendered before looping");
  step(1086); await settle();
  good(q.getCurrentFrame()===1 && redB()===75,"selected range loops to In, not frame zero");
  q.pause(); marker("Clear Range").click();
  key(q.root,"End"); await settle();
  good(scrubQ.min==="0" && scrubQ.max==="3" && redB()===225,"clear restores the full range");
  await p.dispose();good(a.innerHTML==="<i>host</i>" && q.root.isConnected,"independent teardown");await q.dispose();
  const clipHost = document.createElement("div");
  document.body.append(clipHost);
  const requested = [];
  const clip = mountBrowserPlayer(clipHost, { label: "selected clip", durationInFrames: 20, fps: 10, clock,
    bounds: { start: 10, end: 16 },
    async load(frame) { requested.push(frame); return frame; },
    display(surface, frame) { surface.dataset.painted = frame; },
  });
  const clipMarker = label => [...clip.root.querySelectorAll("button")].find(button => button.textContent === label);
  const clipScrub = clip.root.querySelector("input[type=range]");
  const clipJump = clip.root.querySelector("input[type=number]");
  await settle();
  good(requested.join() === "10" && clip.getCurrentFrame() === 10, "range loads only the original first frame");
  good(clipScrub.min === "10" && clipScrub.max === "16", "slider bounds use source indices");
  good(clipJump.min === "11" && clipJump.max === "17", "number field uses one-based source labels");
  key(clip.root,"End"); await settle();
  good(clipHost.querySelector("[data-painted]").dataset.painted === "16", "End paints the original last frame");
  await clip.seekTo(13);
  clipMarker("Set In").click();
  good(clipScrub.min === "13", "marks can narrow the fixed range");
  clipMarker("Clear Range").click();
  key(clip.root,"Home"); await settle();
  good(clipScrub.min === "10" && clipScrub.max === "16" && requested.at(-1) === 10, "clear restores fixed bounds, not full composition");
  good(requested.every(frame => frame >= 10 && frame <= 16), "no frame is loaded outside the fixed range");
  await clip.dispose();
  clipHost.remove();

  const bitmapHost = document.createElement("div");
  document.body.append(bitmapHost);
  const pixels = new OffscreenCanvas(1, 1);
  pixels.getContext("2d").fillRect(0, 0, 1, 1);
  const [initialBitmap, staleBitmap, lastBitmap, closedBitmap] =
    Array.from({length:4}, () => pixels.transferToImageBitmap());
  let releaseBitmap;
  const bitmapPaints = [];
  const bitmaps = mountBrowserPlayer(bitmapHost, { label: "bitmap", durationInFrames: 4, fps: 10, clock,
    async load(frame) {
      if(frame===1 || frame===3)return await new Promise(resolve=>{releaseBitmap=resolve});
      return frame===0 ? initialBitmap : lastBitmap;
    },
    display(el, bitmap, frame) {
      bitmapPaints.push(frame);
      bitmap.close();
    },
    discard(bitmap) { bitmap.close(); },
  });
  await settle();
  const staleSeek = bitmaps.seekTo(1);
  await settle();
  const lastSeek = bitmaps.seekTo(2);
  releaseBitmap(staleBitmap);
  await lastSeek;
  good((await staleSeek).status==="superseded" && staleBitmap.width===0 && bitmapPaints.join(",")==="0,2","bitmap released when scrub supersedes it");
  const closingSeek = bitmaps.seekTo(3);
  await settle();
  const closing = bitmaps.dispose();
  releaseBitmap(closedBitmap);
  await closing;
  good((await closingSeek).status==="closed" && closedBitmap.width===0,"bitmap released during teardown");
  bitmapHost.remove();
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const ref = createRef();
  flushSync(() => root.render(createElement(Player, {src:"data:video/mp4,",fps:30,durationInFrames:4,ref})));
  const video = host.querySelector("video");
  const delivered = [];
  ref.current.addEventListener("seeked", event => delivered.push(event.detail.frame));
  ref.current.seekTo(2);
  video.dispatchEvent(new Event("seeked"));
  good(ref.current.getCurrentFrame()===2 && delivered[0]===2,"React preview seek");
  ref.current.setVolume(0.25);
  ref.current.mute();
  good(ref.current.isMuted() && ref.current.getVolume()===0.25,"React preview audio controls");
  ref.current.unmute();
  good(!ref.current.isMuted(),"React preview unmute");
  const rates = [];
  const rateListener = event => rates.push([event.detail.playbackRate, event.detail.frame]);
  ref.current.addEventListener("ratechange", rateListener);
  good(video.playbackRate===1 && video.defaultPlaybackRate===1,"React preview starts at normal speed");
  flushSync(() => root.render(createElement(Player, {src:"data:video/mp4,",fps:30,durationInFrames:4,ref,playbackRate:0.5})));
  good(host.querySelector("video")===video && video.playbackRate===0.5 &&
    video.defaultPlaybackRate===0.5 && ref.current.getCurrentFrame()===2,
    "React rate change keeps the existing timeline position");
  video.dispatchEvent(new Event("ratechange"));
  video.dispatchEvent(new Event("ratechange"));
  good(JSON.stringify(rates)==="[[0.5,2]]","React rate notification includes actual rate and frame");
  ref.current.removeEventListener("ratechange", rateListener);
  flushSync(() => root.render(createElement(Player, {src:"data:video/mp4,other",fps:30,durationInFrames:4,ref,playbackRate:2})));
  good(video.playbackRate===2 && video.defaultPlaybackRate===2,"React rate is applied across source changes");
  video.dispatchEvent(new Event("ratechange"));
  good(rates.length===1,"React rate listener removal");
  flushSync(() => root.render(createElement(Player, {src:"data:video/mp4,other",fps:30,durationInFrames:4,ref})));
  good(video.playbackRate===1,"Removing the rate prop restores normal speed");
  // Drive the browser callback explicitly; the fixture has no playable media.
  const videoPrototype = HTMLVideoElement.prototype;
  const originalRequest = videoPrototype.requestVideoFrameCallback;
  const originalCancel = videoPrototype.cancelVideoFrameCallback;
  const callbacks = new Map();
  const cancelled = [];
  let callbackId = 0;
  videoPrototype.requestVideoFrameCallback = function(callback) {
    callbacks.set(++callbackId, callback);
    return callbackId;
  };
  videoPrototype.cancelVideoFrameCallback = function(id) {
    cancelled.push(id);
    callbacks.delete(id);
  };
  const present = (mediaTime) => {
    good(callbacks.size===1,"exactly one pending presentation callback");
    const [[id, callback]] = callbacks;
    callbacks.delete(id);
    callback(0, {mediaTime});
  };
  const playerProps = {fps:30,durationInFrames:20,ref};
  flushSync(() => root.render(createElement(Player, {...playerProps,src:"data:video/mp4,presented"})));
  const frames = [];
  ref.current.addEventListener("frameupdate", event => frames.push(event.detail.frame));
  video.currentTime = 10/30;
  video.dispatchEvent(new Event("timeupdate"));
  present(0.033333); present(0.066666); present(0.066666);
  good(frames.join()==="1,2","presented timestamps win over timeupdate and duplicate frames are filtered");
  const [[staleId, stale]] = callbacks;
  flushSync(() => root.render(createElement(Player, {...playerProps,src:"data:video/mp4,replacement"})));
  stale(0, {mediaTime:15/30});
  good(cancelled.includes(staleId) && callbacks.size===1 && frames.join()==="1,2","source change cancels and ignores stale callback");
  present(3/30);
  good(frames.join()==="1,2,3","replacement source emits presented frames");
  flushSync(() => root.render(null));
  good(callbacks.size===0,"unmount cancels pending presentation callback");
  videoPrototype.requestVideoFrameCallback = undefined;
  videoPrototype.cancelVideoFrameCallback = undefined;
  flushSync(() => root.render(createElement(Player, {...playerProps,src:"data:video/mp4,fallback"})));
  const fallback = host.querySelector("video");
  const fallbackFrames = [];
  ref.current.addEventListener("frameupdate",event => fallbackFrames.push(event.detail.frame));
  fallback.currentTime=4/30;
  fallback.dispatchEvent(new Event("timeupdate"));
  good(fallbackFrames.join()==="4","legacy browser timeupdate fallback");
  videoPrototype.requestVideoFrameCallback = originalRequest;
  videoPrototype.cancelVideoFrameCallback = originalCancel;
  flushSync(() => root.unmount());
  host.remove();

  const mediaHost = document.createElement("div");
  document.body.append(mediaHost);
  const mediaRoot = createRoot(mediaHost);
  const mediaRef = createRef();
  const mp4 = document.querySelector("#status").dataset.media;
  const mediaProps = {src: "data:video/mp4;base64," + mp4, fps: 30, durationInFrames: 90, ref: mediaRef};
  const renderMedia = (props, key = "start") =>
    flushSync(() => mediaRoot.render(createElement(Player, {...mediaProps, ...props, key})));
  const decoder = document.createElement("canvas").getContext("2d", {willReadFrequently: true});
  const checkDecoded = async (frame, channel, label) => {
    const el = mediaHost.querySelector("video");
    const until = performance.now() + 3000;
    let lastPixel;
    do {
      if (el.error) throw new Error(label + ": " + el.error.message);
      if (el.readyState >= 2 && !el.seeking && mediaRef.current.getCurrentFrame() === frame) {
        decoder.drawImage(el, 0, 0);
        const rgba = decoder.getImageData(16, 16, 1, 1).data;
        lastPixel = [...rgba].join();
        if ([...rgba].slice(0, 3).every((value, i) => i === channel ? value > 235 : value < 20)) return;
      }
      await new Promise(resolve => setTimeout(resolve, 20));
    } while (performance.now() < until);
    throw new Error(label + ": did not decode expected frame " + frame + " (actual "
      + mediaRef.current.getCurrentFrame() + ", readyState " + el.readyState + ", pixel " + lastPixel + ")");
  };
  renderMedia({className: "lesson-first", initialFrame: 1}, "class-bare");
  const styledVideo = mediaHost.querySelector("video");
  good(mediaRef.current.getContainerNode() === styledVideo && styledVideo.className === "lesson-first",
    "bare player applies the host class to its existing video");
  renderMedia({className: "lesson-second", initialFrame: 1}, "class-bare");
  good(mediaRef.current.getContainerNode() === styledVideo && styledVideo.className === "lesson-second",
    "updating the host class does not replace the video");
  await checkDecoded(1, 1, "updated host class keeps MP4 seek");

  renderMedia({className: "lesson-layered", renderPoster: () => null}, "class-layered");
  const layeredVideo = mediaHost.querySelector("video");
  const styledWrapper = mediaRef.current.getContainerNode();
  good(styledWrapper === layeredVideo.parentElement && styledWrapper.className === "lesson-layered" &&
    !layeredVideo.className, "layered player applies the host class only to the existing wrapper");
  renderMedia({className: "lesson-layered-new", renderPoster: () => null}, "class-layered");
  good(mediaRef.current.getContainerNode() === styledWrapper && styledWrapper.className === "lesson-layered-new" &&
    mediaHost.querySelector("video") === layeredVideo, "layered host updates without replacing the video");
  const buttonFor = (label, frame) => () => createElement("button", {
    type: "button", "data-test-custom-control": true, onClick: () => mediaRef.current.seekTo(frame),
  }, label);
  renderMedia({controls: false, renderCustomControls: buttonFor("Jump to green", 1)}, "custom-controls");
  const customVideo = mediaHost.querySelector("video");
  const customHost = mediaRef.current.getContainerNode();
  const customButton = () => mediaHost.querySelector("[data-test-custom-control]");
  good(customHost === customVideo.parentElement && customHost.contains(customButton()) &&
    !customVideo.controls && getComputedStyle(customButton()).pointerEvents === "auto",
    "custom controls are interactive inside the player's fullscreen container without a native bar");
  await checkDecoded(0, 0, "custom controls mount leaves the first MP4 frame intact");
  customButton().click();
  await checkDecoded(1, 1, "custom control uses PlayerRef to seek the real MP4");
  renderMedia({controls: false, renderCustomControls: buttonFor("Jump to blue", 2)}, "custom-controls");
  good(mediaHost.querySelector("video") === customVideo && mediaRef.current.getContainerNode() === customHost &&
    customButton().textContent === "Jump to blue" && mediaRef.current.getCurrentFrame() === 1,
    "updating custom controls does not replace the video or reset the frame");
  customButton().click();
  await checkDecoded(2, 2, "updated custom action seeks without rebuilding the preview");
  renderMedia({controls: false}, "custom-controls");
  good(!customButton() && mediaHost.querySelector("video") === customVideo &&
    mediaRef.current.getCurrentFrame() === 2, "hiding custom controls preserves the mounted video");
  renderMedia({ spaceKeyToPlayOrPause: true, muted: true }, "native-space");
  const spaceVideo = mediaHost.querySelector("video");
  await checkDecoded(0, 0, "native Space fixture loaded");
  good(key(spaceVideo, " ") && !mediaRef.current.isPlaying(), "unfocused native preview does not capture Space");
  spaceVideo.focus();
  good(document.activeElement === spaceVideo &&
    spaceVideo.getAttribute("aria-keyshortcuts") === "Space", "opt-in video advertises focused Space");
  good(key(spaceVideo, " ", { ctrlKey: true }), "modified Space is not captured");
  good(!key(spaceVideo, " "), "focused Space prevents the browser's second toggle");
  for (let i = 0; i < 100 && !mediaRef.current.isPlaying(); i++) await new Promise(r => setTimeout(r, 20));
  good(mediaRef.current.isPlaying(), "native Space starts playback");
  good(!key(spaceVideo, " ", { repeat: true }) && mediaRef.current.isPlaying(), "held Space only toggles once");
  good(!key(spaceVideo, " ") && !mediaRef.current.isPlaying(), "second focused Space pauses");
  renderMedia({ spaceKeyToPlayOrPause: false, muted: true }, "native-space");
  good(spaceVideo === mediaHost.querySelector("video") && !spaceVideo.hasAttribute("aria-keyshortcuts") &&
    !key(spaceVideo, " ") && !mediaRef.current.isPlaying(), "false suppresses Space without replacing video");
  renderMedia({ muted: true }, "native-space");
  good(key(spaceVideo, " "), "without an override the native video has its original keyboard behavior");
  renderMedia({frameStepKeys: true, spaceKeyToPlayOrPause: true,
    inFrame: 1, outFrame: 2, muted: true}, "native-frame-keys");
  const frameKeysVideo = mediaHost.querySelector("video");
  await checkDecoded(1, 1, "native frame keys respect the start boundary");
  good(key(frameKeysVideo, "ArrowRight"), "unfocused video leaves frame keys alone");
  frameKeysVideo.focus();
  good(frameKeysVideo.getAttribute("aria-keyshortcuts") === "Space ArrowLeft ArrowRight Home End",
    "native frame navigation is advertised alongside enabled Space");
  good(key(frameKeysVideo, "ArrowRight", {ctrlKey: true}), "modified frame keys pass through");
  good(!key(frameKeysVideo, "ArrowLeft") && mediaRef.current.getCurrentFrame() === 1,
    "left at the start stays inside the selected range");
  good(!key(frameKeysVideo, "ArrowRight"), "focused right steps exactly one frame");
  await checkDecoded(2, 2, "right arrow decodes the blue frame");
  good(!key(frameKeysVideo, "Home"), "Home seeks to the first selected frame");
  await checkDecoded(1, 1, "Home decodes the green frame");
  good(!key(frameKeysVideo, "End"), "End seeks to the last selected frame");
  await checkDecoded(2, 2, "End decodes the blue frame");
  renderMedia({inFrame: 1, outFrame: 2, muted: true}, "native-frame-keys");
  good(mediaHost.querySelector("video") === frameKeysVideo &&
    !frameKeysVideo.hasAttribute("aria-keyshortcuts") && key(frameKeysVideo, "ArrowLeft"),
    "turning off frame keys preserves the current native video and browser default");
  renderMedia({initialFrame: 2});
  good(mediaRef.current.getCurrentFrame() === 2, "initial frame is visible to the ref before metadata");
  await checkDecoded(2, 2, "first shown frame is blue");
  renderMedia({initialFrame: 1});
  await checkDecoded(2, 2, "prop changes do not seek after mount");
  mediaRef.current.seekTo(1);
  await checkDecoded(1, 1, "imperative seek still works");
  renderMedia({src: mediaProps.src + "#replacement", initialFrame: 1});
  await checkDecoded(2, 2, "replacement MP4 uses the mount-time start");
  renderMedia({src: mediaProps.src + "#shorter", durationInFrames: 2, initialFrame: 2});
  await checkDecoded(1, 1, "a shorter replacement clamps the mount-time start");
  renderMedia({initialFrame: 2}, "early-seek");
  mediaRef.current.seekTo(1);
  await checkDecoded(1, 1, "before metadata an explicit seek wins");
  renderMedia({}, "default");
  await checkDecoded(0, 0, "default start still shows red");
  renderMedia({initialFrame: 1}, "remount");
  await checkDecoded(1, 1, "remount accepts a different start");
  renderMedia({initialFrame: 1, muted: true, playbackRate: 0.25}, "stop-and-return");
  await checkDecoded(1, 1, "ready for playback");
  const live = mediaRef.current;
  const element = mediaHost.querySelector("video");
  await live.play();
  const motionDeadline = performance.now() + 2500;
  while (live.getCurrentFrame() < 2 && performance.now() < motionDeadline) {
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  good(live.isPlaying() && live.getCurrentFrame() >= 2, "real playback advances from green");
  live.pauseAndReturnToPlayStart();
  await checkDecoded(1, 1, "stopping natural playback restores green");

  await live.play();
  live.seekTo(20);
  good(live.isPlaying() && live.getCurrentFrame() === 20, "seek during playback");
  // A redundant play must not change the start point.
  await live.play();
  live.pauseAndReturnToPlayStart();
  good(!live.isPlaying(), "pause-and-return stops playback");
  await checkDecoded(1, 1, "pause-and-return restores original green frame");

  live.seekTo(2);
  await checkDecoded(2, 2, "seek from paused");
  live.pauseAndReturnToPlayStart();
  await checkDecoded(2, 2, "pause-and-return is a no-op while paused");

  // Change position before the queued play event: preserve where the call began.
  const starting = live.toggle();
  live.seekTo(30);
  await starting;
  live.pauseAndReturnToPlayStart();
  await checkDecoded(2, 2, "toggle restarts from blue and remembers that frame");

  live.seekTo(1);
  await checkDecoded(1, 1, "native controls start from green");
  await element.play();
  live.seekTo(45);
  live.pauseAndReturnToPlayStart();
  await checkDecoded(1, 1, "native playback uses its own starting frame");

  renderMedia({initiallyMuted: true, initialVolume: 0.35, preservePitch: false, playbackRate: 1.5}, "audio-defaults");
  await checkDecoded(0, 0, "audio options do not affect the decoded image");
  const audioElement = mediaHost.querySelector("video");
  good(mediaRef.current.isMuted() && mediaRef.current.getVolume() === 0.35 &&
    audioElement.playbackRate === 1.5 && audioElement.preservesPitch === false,
    "mount audio preferences apply to the actual MP4 video element");
  mediaRef.current.setVolume(0.6);
  mediaRef.current.unmute();
  renderMedia({initiallyMuted: true, initialVolume: 0.1, preservePitch: true, playbackRate: 1.5}, "audio-defaults");
  good(mediaHost.querySelector("video") === audioElement && !mediaRef.current.isMuted() &&
    mediaRef.current.getVolume() === 0.6 && audioElement.preservesPitch &&
    audioElement.currentTime === 0, "rerender keeps user volume and mute choice, and updates pitch in place");
  renderMedia({initiallyMuted: true, muted: false, initialVolume: 0}, "explicit-mute-precedence");
  good(!mediaRef.current.isMuted() && mediaRef.current.getVolume() === 0, "explicit muted wins and zero initial volume is valid");

  const storageKey = "rendrix.fixture.volume";
  const anotherKey = "rendrix.fixture.other-volume";
  const stored = value => localStorage.getItem(storageKey) === value;
  localStorage.setItem(storageKey, "0.4");
  localStorage.setItem(anotherKey, "0.8");
  const audioWait = async (predicate, message) => {
    const end = performance.now() + 1200;
    while (!predicate() && performance.now() < end) await new Promise(resolve => setTimeout(resolve, 10));
    good(predicate(), message);
  };
  renderMedia({volumePersistenceKey: storageKey}, "volume-store");
  await checkDecoded(0, 0, "a saved volume does not affect decoded pixels");
  good(mediaRef.current.getVolume() === 0.4, "read opt-in volume on mount");
  mediaRef.current.setVolume(0.65);
  await audioWait(() => stored("0.65"), "ref volume changes persist");
  renderMedia({volumePersistenceKey: storageKey, src: mediaProps.src + "#same-volume"}, "volume-store");
  await checkDecoded(0, 0, "changing sources preserves playback readiness");
  mediaRef.current.mute();
  await audioWait(() => mediaRef.current.isMuted(), "volume storage does not block mute");
  good(stored("0.65") && localStorage.getItem(anotherKey) === "0.8", "mute is not stored, and keys are isolated");
  renderMedia({volumePersistenceKey: storageKey}, "volume-remount");
  good(mediaRef.current.getVolume() === 0.65 && !mediaRef.current.isMuted(), "restore volume only on remount");
  const volumeVideo = mediaHost.querySelector("video");
  volumeVideo.volume = 0;
  await audioWait(() => stored("0"), "native zero volume persists");
  renderMedia({volumePersistenceKey: storageKey}, "volume-zero");
  good(mediaRef.current.getVolume() === 0, "zero is a valid stored volume");
  renderMedia({volumePersistenceKey: storageKey, initialVolume: 0.35}, "volume-opt-out");
  good(mediaRef.current.getVolume() === 0.35, "explicit initialVolume wins over storage");
  mediaRef.current.setVolume(0.5);
  await new Promise(resolve => setTimeout(resolve, 40));
  good(stored("0"), "explicit initialVolume disables writes too");
  localStorage.setItem(storageKey, "null");
  renderMedia({volumePersistenceKey: storageKey}, "volume-invalid");
  good(mediaRef.current.getVolume() === 1 && stored("null"), "malformed preference leaves the native default alone");
  renderMedia({}, "volume-default");
  good(mediaRef.current.getVolume() === 1, "default player does not load storage");
  localStorage.removeItem(storageKey);
  localStorage.removeItem(anotherKey);
  const storageDescriptor = Object.getOwnPropertyDescriptor(window, "localStorage");
  Object.defineProperty(window, "localStorage", {configurable: true, get() {
    throw new DOMException("Storage disabled", "SecurityError");
  }});
  try {
    renderMedia({volumePersistenceKey: storageKey}, "volume-blocked");
    good(mediaRef.current.getVolume() === 1, "opaque/blocked store falls back to normal volume");
    mediaRef.current.setVolume(0.5);
    await new Promise(resolve => setTimeout(resolve, 40));
    good(mediaRef.current.getVolume() === 0.5, "blocked store never prevents changing volume");
  } finally {
    Object.defineProperty(window, "localStorage", storageDescriptor);
  }


  const playTail = async (rewind, key) => {
    renderMedia({muted: true, playbackRate: 2, moveToBeginningWhenEnded: rewind}, key);
    await checkDecoded(0, 0, "ready to play the ending");
    const current = mediaRef.current;
    const ended = new Promise((resolve, reject) => {
      const done = event => {
        clearTimeout(timer);
        current.removeEventListener("ended", done);
        resolve(event.detail.frame);
      };
      const timer = setTimeout(() => {
        current.removeEventListener("ended", done);
        reject(new Error("MP4 did not end: " + key));
      }, 3000);
      current.addEventListener("ended", done);
    });
    current.seekTo(88);
    await current.play();
    good(await ended === 89 && !current.isPlaying(), "ended publishes the actual final frame: " + key);
  };
  await playTail(true, "rewind-on-end");
  await checkDecoded(0, 0, "rewind displays the first frame after ending");
  await playTail(undefined, "default-hold-end");
  good(mediaRef.current.getCurrentFrame() === 89, "default ending keeps the final frame");

  const waitFor = async (predicate, label) => {
    const deadline = performance.now() + 3200;
    while (!predicate() && performance.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    good(predicate(), label);
  };
  const bounds = {inFrame: 1, outFrame: 2, muted: true, playbackRate: 0.25};
  renderMedia(bounds, "clip-hold");
  await checkDecoded(1, 1, "bounded playback initially decodes In");
  const ranged = mediaRef.current;
  const rangeVideo = mediaHost.querySelector("video");
  ranged.seekTo(0);
  await checkDecoded(1, 1, "imperative seek before In clamps to In");
  rangeVideo.currentTime = 1;
  await checkDecoded(2, 2, "native scrub beyond Out clamps to Out");
  const seenEnds = [];
  const shown = [];
  ranged.addEventListener("ended", event => seenEnds.push(event.detail.frame));
  ranged.addEventListener("frameupdate", event => shown.push(event.detail.frame));
  await ranged.play();
  await waitFor(() => seenEnds.length === 1, "bounded playback emits exactly one end");
  await checkDecoded(2, 2, "non-looping bounded playback holds the decoded Out frame");
  good(!ranged.isPlaying() && seenEnds[0] === 2 && shown.includes(1)
    && shown.every(frame => frame === 1 || frame === 2), "beginning, end and reported frames stay inside the range");

  renderMedia({...bounds, moveToBeginningWhenEnded: true}, "clip-rewind");
  await checkDecoded(1, 1, "rewind clip starts from In");
  const rewinding = mediaRef.current;
  let rewound = false;
  rewinding.addEventListener("ended", () => {rewound = true;});
  await rewinding.play();
  await waitFor(() => rewound, "bounded rewind ends");
  await checkDecoded(1, 1, "bounded rewind returns to In rather than zero");

  renderMedia({...bounds, loop: true}, "clip-loop");
  await checkDecoded(1, 1, "loop clip starts from In");
  const looping = mediaRef.current;
  const loopFrames = [];
  let loopEnds = 0;
  looping.addEventListener("frameupdate", event => loopFrames.push(event.detail.frame));
  looping.addEventListener("ended", () => loopEnds++);
  await looping.play();
  await waitFor(() => loopFrames.join(",").includes("2,1,2,1"), "bounded loop decodes Out and In for two laps");
  good(looping.isPlaying() && loopEnds === 0 && loopFrames.every(frame => frame === 1 || frame === 2),
    "bounded loop stays playing with only selected frames");
  looping.pause();
  renderMedia({inFrame: 0, outFrame: 1, muted: true}, "clip-loop");
  await checkDecoded(1, 1, "updating range does not reset an in-range paused frame");
  renderMedia({inFrame: 2, outFrame: 8, muted: true}, "clip-loop");
  await checkDecoded(2, 2, "updated range clamps without changing the source");

  const phase = label => fetch("/phase", {method:"POST", body:label});
  const startReportingPlayback = async (reporting, label) => {
    await phase(label);
    let timer;
    try {
      await Promise.race([reporting.play(), new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(label + ": the native play promise did not settle")), 4000);
      })]);
    } finally {
      clearTimeout(timer);
    }
  };
  await phase("React MP4 fitted scale updates");
  const sizeProps = {compositionWidth: 160, compositionHeight: 160, initialFrame: 1};
  mediaHost.style.width = "160px";
  renderMedia({...sizeProps, style: {width: "100%", height: 160}}, "layout-scale");
  await checkDecoded(1, 1, "responsive fixture begins on the green frame");
  const sized = mediaRef.current;
  const sizedElement = mediaHost.querySelector("video");
  good(sized.getScale() === 1, "initial fitted scale follows CSS size");
  const scales = [];
  const reportScale = event => {
    scales.push(event.detail.scale);
    good(sized.getScale() === event.detail.scale, "scale ref is updated before emitting");
  };
  sized.addEventListener("scalechange", reportScale);
  mediaHost.style.width = "80px";
  await waitFor(() => scales.length === 1 && scales[0] === 0.5, "parent-only resize emits fitted scale");
  mediaHost.style.width = "160px";
  renderMedia({...sizeProps, style: {width: "100%", height: 80}}, "layout-scale");
  await new Promise(resolve => setTimeout(resolve, 45));
  good(scales.length === 1 && sized.getScale() === 0.5, "changing only the letterbox does not emit the same scale");
  renderMedia({...sizeProps, style: {width: "100%", height: 120}}, "layout-scale");
  await waitFor(() => scales.length === 2 && scales[1] === 0.75, "height-limited fit emits the new scale");
  renderMedia({...sizeProps, style: {width: "100%", height: 120, transform: "scale(.75)"}}, "layout-scale");
  await new Promise(resolve => setTimeout(resolve, 45));
  good(scales.length === 2 && sized.getScale() === 0.75, "outer CSS transforms do not redefine layout scale");
  good(mediaHost.querySelector("video") === sizedElement && mediaRef.current === sized,
    "scale changes do not remount the video or the ref");
  await checkDecoded(1, 1, "resizing does not change the decoded frame");
  sized.removeEventListener("scalechange", reportScale);
  renderMedia({...sizeProps, style: {boxSizing: "border-box", width: 88, height: 88, padding: 2, border: "2px solid black"}}, "layout-scale");
  await waitFor(() => sized.getScale() === 0.5, "padding and borders are excluded from scale");
  good(scales.length === 2, "removed scale listener stays removed");
  mediaHost.style.removeProperty("width");
  renderMedia({style: {width: 15.5, height: 16}}, "intrinsic-scale");
  await waitFor(() => mediaRef.current.getScale() === 15.5 / 32, "without composition dimensions, scale uses intrinsic decoded width");
  console.log("PASS: fitted React MP4 scale, parent resize, borders, resize deduplication and unchanged decoded frame");

  await phase("React MP4 Japanese WebVTT");
  const trackProps = {src: "/player-ja.vtt", label: "日本語", language: "ja"};
  renderMedia({initialFrame: 1, captionTrack: trackProps}, "sidecar");
  await checkDecoded(1, 1, "caption fixture displays the green frame");
  const captionVideo = mediaHost.querySelector("video");
  const track = captionVideo.querySelector("track");
  good(track.kind === "captions" && track.label === "日本語" && track.srclang === "ja" && track.default,
    "React Player provides a labeled default native caption track");
  await waitFor(() => track.readyState === 2 && track.track.activeCues?.length === 1,
    "Chrome loads and activates the Japanese cue on frame 1");
  const cue = track.track.activeCues[0];
  good(track.track.mode === "showing" && cue.startTime === 0.025 && cue.endTime === 0.065 &&
    cue.getCueAsHTML().textContent === "弘仁・貞観文化 <復習>", "browser decodes and shows literal Japanese cue text");
  mediaRef.current.seekTo(2);
  await checkDecoded(2, 2, "caption fixture advances to the blue frame");
  await waitFor(() => track.track.activeCues?.length === 0, "cue is no longer active after seeking");
  renderMedia({initialFrame: 1}, "sidecar");
  good(mediaHost.querySelector("video") === captionVideo && captionVideo.textTracks.length === 0,
    "removing the optional sidecar does not remount the video");
  await checkDecoded(2, 2, "removing the track preserves the decoded frame");

  await phase("React MP4 selectable Japanese and English WebVTT");
  const englishTrack = {src: "/player-en.vtt", language: "en", label: "English"};
  renderMedia({initialFrame: 1, captionTracks: [englishTrack, {...trackProps, default: true}]}, "sidecar");
  const [english, japanese] = captionVideo.querySelectorAll("track");
  good(mediaHost.querySelector("video") === captionVideo && captionVideo.textTracks.length === 2 &&
    english.label === "English" && english.srclang === "en" && !english.default && japanese.default,
    "multiple tracks preserve the video and expose distinct language names with a single default");
  mediaRef.current.seekTo(1);
  await checkDecoded(1, 1, "the multi-track player shows the same green frame");
  await waitFor(() => japanese.readyState === 2 && japanese.track.mode === "showing" &&
    japanese.track.activeCues?.length === 1, "browser selects the explicit Japanese default");
  japanese.track.mode = "disabled";
  english.track.mode = "showing";
  await waitFor(() => english.readyState === 2 && english.track.activeCues?.length === 1,
    "browser loads the independently selectable English sidecar");
  good(english.track.activeCues[0].text === "Heian culture review" &&
    english.track.activeCues[0].startTime === 0.025 && !japanese.track.activeCues?.length &&
    captionVideo.paused && mediaRef.current.getCurrentFrame() === 1,
    "switching the native track changes the cue text, not playback or the picture");
  renderMedia({initialFrame: 1, captionTracks: [englishTrack]}, "sidecar");
  good(captionVideo.textTracks.length === 1 && captionVideo.querySelector("track") === english &&
    english.track.mode === "showing", "removing the Japanese sidecar preserves the selected English node");
  await checkDecoded(1, 1, "changing the sidecar list preserves the decoded frame");

  await phase("React MP4 progress: paused seek");
  renderMedia({inFrame: 1, outFrame: 80, initiallyMuted: true}, "media-events");
  await checkDecoded(1, 1, "event test decodes the start of the MP4 range");
  const reporting = mediaRef.current;
  const periodic = [];
  const precise = [];
  const seeks = [];
  const mutes = [];
  const collect = ({detail}) => periodic.push([performance.now(), detail.frame]);
  reporting.addEventListener("timeupdate", collect);
  reporting.addEventListener("frameupdate", event => precise.push(event.detail.frame));
  reporting.addEventListener("seeked", event => seeks.push(event.detail.frame));
  reporting.addEventListener("mutechange", ({detail}) => mutes.push([detail.isMuted, detail.muted]));
  reporting.seekTo(2);
  await checkDecoded(2, 2, "seek moves to blue without starting progress");
  await waitFor(() => seeks.includes(2), "a paused seek still emits seeked");
  good(precise.includes(2) && periodic.length === 0, "paused seek emits frameupdate but never timeupdate");
  await startReportingPlayback(reporting, "React MP4 progress: start playback");
  await waitFor(() => periodic.length >= 3, "native playback emits periodic progress");
  reporting.pause();
  const count = periodic.length;
  good(precise.length > count && periodic.every(([at, frame], i) => frame >= 1 && frame <= 80 &&
    (i === 0 || (at - periodic[i - 1][0] >= 249 && frame > periodic[i - 1][1]))),
    "progress is less frequent than frame updates, strictly advancing, and range-relative");
  reporting.seekTo(1);
  await checkDecoded(1, 1, "paused seek restores the native In picture");
  good(periodic.length === count, "progress stops immediately on pause");
  await phase("React MP4 progress: mute notifications");
  reporting.unmute();
  await waitFor(() => mutes.length === 1, "unmute emits one notification");
  reporting.mute();
  await waitFor(() => mutes.length === 2, "mute emits one notification");
  good(JSON.stringify(mutes) === "[[false,false],[true,true]]", "mutechange exposes isMuted and preserves muted");
  reporting.removeEventListener("timeupdate", collect);
  await startReportingPlayback(reporting, "React MP4 progress: resume without progress listener");
  await waitFor(() => reporting.getCurrentFrame() >= 22, "native playback continues after removing subscriber");
  reporting.pause();
  good(periodic.length === count, "the removed progress listener is not called");

  renderMedia({ initialFrame: 2, controls: false, clickToPlay: true,
    style: {width: 200, height: 100}, showPosterWhenUnplayed: true,
    renderPoster: ({width, height}) => createElement("div", {
      "data-fullscreen-poster": "true", "data-width": width, "data-height": height,
      style: {width: "100%", height: "100%"},
    })
  }, "fullscreen");
  await checkDecoded(2, 2, "fullscreen test starts on blue");
  const full = mediaRef.current;
  const fullscreenVideo = mediaHost.querySelector("video");
  const otherHost = document.body.appendChild(document.createElement("div"));
  const otherRoot = createRoot(otherHost);
  const otherRef = createRef();
  flushSync(() => otherRoot.render(createElement(Player, {...mediaProps, ref: otherRef, allowFullscreen: false})));
  let disabledError;
  try { await otherRef.current.requestFullscreen(); } catch (error) { disabledError = error; }
  good(disabledError?.message.includes("disabled") &&
    otherHost.querySelector("video").getAttribute("controlslist") === "nofullscreen",
    "disabled player rejects the ref call and hides the native button in Chromium");
  const fullscreenEvents = [];
  const otherEvents = [];
  full.addEventListener("fullscreenchange", event => fullscreenEvents.push([event.detail.isFullscreen, event.detail.frame]));
  otherRef.current.addEventListener("fullscreenchange", event => otherEvents.push(event.detail.isFullscreen));
  const waitForChange = expected => new Promise((resolve, reject) => {
    const done = event => {
      if (event.detail.isFullscreen !== expected) return;
      clearTimeout(timer);
      full.removeEventListener("fullscreenchange", done);
      resolve();
    };
    const timer = setTimeout(() => {
      full.removeEventListener("fullscreenchange", done);
      reject(new Error("Fullscreen event missing: " + expected));
    }, 3000);
    full.addEventListener("fullscreenchange", done);
  });
  const entered = waitForChange(true);
  await Promise.all([entered, new Promise((resolve, reject) => {
    window.rendrixFullscreenGesture = () => {
      delete window.rendrixFullscreenGesture;
      void full.requestFullscreen().then(resolve, reject);
    };
    void fetch("/fullscreen-ready", { method: "POST" }).catch(reject);
  })]);
  const fullscreenTarget = full.getContainerNode();
  good(full.isFullscreen() && fullscreenTarget !== fullscreenVideo &&
    document.fullscreenElement === fullscreenTarget && fullscreenTarget.contains(fullscreenVideo) &&
    fullscreenTarget.querySelector("button[aria-label='Play preview']") && !otherRef.current.isFullscreen(),
    "a real ref request keeps the video and custom play control together in fullscreen");
  await waitFor(() => {
    const bounds = fullscreenTarget.getBoundingClientRect();
    const picture = fullscreenVideo.getBoundingClientRect();
    const control = fullscreenTarget.querySelector("button").getBoundingClientRect();
    const poster = fullscreenTarget.querySelector("[data-fullscreen-poster]");
    if (!poster) return false;
    const overlay = poster.getBoundingClientRect();
    const ratio = fullscreenVideo.videoWidth / fullscreenVideo.videoHeight;
    const width = Math.min(bounds.width, bounds.height * ratio);
    return picture.width > 200 && Math.abs(width - picture.width) < 2 &&
      Math.abs(picture.height - picture.width / ratio) < 2 &&
      Math.abs(picture.left - bounds.left - (bounds.width - picture.width) / 2) < 2 &&
      Math.abs(picture.top - bounds.top - (bounds.height - picture.height) / 2) < 2 &&
      Math.abs(Number(poster.dataset.width) - picture.width) < 2 &&
      Math.abs(Number(poster.dataset.height) - picture.height) < 2 &&
      ["left", "top", "width", "height"].every(key =>
        Math.abs(picture[key] - control[key]) < 2 && Math.abs(picture[key] - overlay[key]) < 2);
  }, "fullscreen fits picture, poster and play control to the same aspect-correct box");
  await full.requestFullscreen();
  await otherRef.current.exitFullscreen();
  good(full.isFullscreen() && fullscreenEvents.length === 1, "another player cannot exit our fullscreen");
  const exited = waitForChange(false);
  await Promise.all([full.exitFullscreen(), exited]);
  good(!full.isFullscreen() && document.fullscreenElement === null && otherEvents.length === 0 &&
    JSON.stringify(fullscreenEvents) === "[[true,2],[false,2]]", "enter and exit notify only the owning player, without changing its frame");
  await waitFor(() => {
    const poster = fullscreenTarget.querySelector("[data-fullscreen-poster]");
    return fullscreenVideo.getBoundingClientRect().width === 200 &&
      Number(poster?.dataset.width) === 200 && poster.getBoundingClientRect().width === 200;
  }, "exit restores both the authored inline width and the poster dimensions");
  await checkDecoded(2, 2, "exit leaves the decoded frame unchanged");
  flushSync(() => otherRoot.unmount());
  otherHost.remove();

  const observedErrors = [];
  full.addEventListener("error", event => observedErrors.push(event.detail.error));
  const waitForAlert = async message => {
    const until = performance.now() + 3000;
    while (performance.now() < until) {
      const alert = mediaHost.querySelector("[role=alert]");
      if (alert && (!message || alert.textContent.includes(message))) return alert;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    throw new Error("No actionable preview alert after failed MP4");
  };
  await phase("HTTP 404 fallback");
  renderMedia({src: "/missing-preview.mp4"}, "fullscreen");
  const alert = await waitForAlert();
  good(observedErrors.length === 1 && observedErrors[0] instanceof PreviewMediaError &&
    [2, 4].includes(observedErrors[0].code) && observedErrors[0].code === fullscreenVideo.error?.code &&
    fullscreenVideo.style.display === "none" && !full.isPlaying() &&
    !alert.textContent.includes("/missing-preview"), "HTTP 404 reaches the ref and safe default UI once");
  let playFailure;
  try { await full.play(); } catch (error) { playFailure = error; }
  good(playFailure === observedErrors[0], "trying to play a failed source reports the same error");
  fullscreenVideo.dispatchEvent(new Event("error"));
  good(observedErrors.length === 1, "duplicate media error event does not notify twice");
  await phase("corrupt MP4 custom fallback");
  let fallbackError;
  renderMedia({src: "data:video/mp4,not-a-video", errorFallback: ({error}) => {
    fallbackError = error;
    return createElement("b", null, "Open a different preview");
  }}, "fullscreen");
  good((await waitForAlert("Open a different preview")).querySelector("b") &&
    observedErrors.length === 2 && fallbackError === observedErrors[1], "corrupt media uses custom fallback and a distinct error");
  await phase("decode a valid replacement");
  renderMedia({}, "fullscreen");
  await checkDecoded(2, 2, "valid replacement clears failure and returns to the mount-time frame");
  good(!mediaHost.querySelector("[role=alert]") && fullscreenVideo.style.display !== "none" &&
    observedErrors.length === 2, "successful replacement clears the alert without remounting the player");
  const removedListener = event => observedErrors.push(event.detail.error);
  full.addEventListener("error", removedListener);
  full.removeEventListener("error", removedListener);
  renderMedia({src: "/missing-preview.mp4"}, "fullscreen");
  await waitForAlert();
  good(observedErrors.length === 3, "a previously failed URL can be used again, and removal stays in effect");
  const untilMedia = async (predicate, label) => {
    const deadline = performance.now() + 3000;
    do {
      if (predicate()) return;
      await new Promise(resolve => setTimeout(resolve, 15));
    } while (performance.now() < deadline);
    throw new Error(label);
  };
  const release = async name => {
    good((await fetch("/release/" + name, {method: "POST"})).ok, "HTTP gate released " + name);
  };
  const poster = () => mediaHost.querySelector("[data-test-poster]");
  const posterProps = {
    compositionWidth: 96, compositionHeight: 64,
    showPosterWhenUnplayed: true, showPosterWhenBuffering: true,
    renderPoster: ({width, height, isBuffering}) => createElement("span", {"data-test-poster": true},
      `${isBuffering ? "Buffering" : "Unplayed"} ${width}x${height}`),
  };
  await phase("custom initial MP4 loading overlay");
  const loader = () => mediaHost.querySelector("[data-test-loading]");
  const loadingProps = {
    ...posterProps, style: {width: 160, height: 90}, controls: false, clickToPlay: true,
    renderLoading: ({width, height}) => createElement("span", {"data-test-loading": true}, `Opening ${width}x${height}`),
  };
  renderMedia({...loadingProps, src: "/delayed/initialload"}, "initial-loading");
  const loadingVideo = mediaHost.querySelector("video");
  await untilMedia(() => loader()?.textContent === "Opening 160x90", "initial loading UI must measure the displayed box");
  good(!poster() && loadingVideo.paused && loadingVideo.preload === "auto" &&
    !mediaRef.current.isBuffering() && !!mediaHost.querySelector("button"),
    "loading wins over the poster without starting playback, reporting a stall or removing Play");
  await release("initialload");
  await untilMedia(() => !loader() && poster()?.textContent === "Unplayed 160x90",
    "first decodable frame removes loading and shows the existing poster");
  await checkDecoded(0, 0, "loading callback leaves the decoded preview intact");
  renderMedia({...loadingProps, src: "/delayed/loadingfatal"}, "initial-loading");
  await untilMedia(() => !!loader(), "a new URL gets a fresh loader");
  good(mediaHost.querySelector("video") === loadingVideo, "loading the next URL keeps the video element");
  await release("loadingfatal");
  await waitForAlert();
  good(!loader() && !poster() && !mediaHost.querySelector("button"), "error fallback replaces the loader");

  const boxPoster = {
    ...posterProps,
    style: {width: 240, height: 100, objectFit: "contain"},
    renderPoster: ({width, height}) => createElement("div",
      {"data-test-poster": true, style: {width, height}}, width + "x" + height),
  };
  await phase("composition-sized poster fits and recenters without reloading MP4");
  renderMedia({...boxPoster, posterFillMode: "composition-size"}, "poster-size");
  await checkDecoded(0, 0, "composition poster keeps the decoded first frame");
  const sizeVideo = mediaHost.querySelector("video");
  await untilMedia(() => {
    const layer = poster();
    if (!layer) return false;
    const p = layer.getBoundingClientRect(), v = sizeVideo.getBoundingClientRect();
    return layer.textContent === "96x64" && Math.abs(p.width - 150) < 1 &&
      Math.abs(p.height - 100) < 1 && Math.abs(p.left - v.left - 45) < 1 &&
      Math.abs(p.top - v.top) < 1 && getComputedStyle(layer).pointerEvents === "none";
  }, "composition poster receives authored dimensions and fits the real display box");
  renderMedia({...boxPoster, style: {width: 240, height: 120, objectFit: "contain"},
    posterFillMode: "composition-size"}, "poster-size");
  await untilMedia(() => Math.abs(poster()?.getBoundingClientRect().width - 180) < 1,
    "composition poster scales again after resize");
  renderMedia(boxPoster, "poster-size");
  await untilMedia(() => poster()?.textContent === "240x100", "default poster uses player pixels");
  good(mediaHost.querySelector("video") === sizeVideo && mediaRef.current.getCurrentFrame() === 0,
    "poster size mode and resize do not replace the video or move its clock");
  renderMedia({...boxPoster, compositionWidth: undefined, compositionHeight: undefined,
    posterFillMode: "composition-size"}, "poster-intrinsic");
  await checkDecoded(0, 0, "intrinsic-size poster waits for real MP4 metadata");
  await untilMedia(() => {
    const video = mediaHost.querySelector("video");
    return poster()?.textContent === video.videoWidth + "x" + video.videoHeight;
  }, "poster falls back to the loaded MP4 dimensions");
  const startWaiting = async (name, delay = 0) => {
    await phase("real network wait: " + name);
    renderMedia({...posterProps, src: "/delayed/" + name, muted: true, bufferStateDelayInMilliseconds: delay}, name);
    const player = mediaRef.current;
    const video = mediaHost.querySelector("video");
    good(poster()?.textContent === "Unplayed 96x64" && getComputedStyle(poster()).pointerEvents === "none",
      "unplayed poster measures the display and leaves native controls reachable");
    const edges = [];
    let waitingAt = null;
    for (const type of ["waiting", "resume", "bufferingchange"]) {
      player.addEventListener(type, event => {
        if (type === "waiting") waitingAt = performance.now();
        edges.push([type, event.detail.isBuffering]);
      });
    }
    good(!player.isBuffering(), "preload without a play request is not buffering");
    // Attach the handler now: pause, replacement and failure reject a pending play().
    const playResult = player.play().then(() => "played", error => error.name);
    await untilMedia(() => player.isBuffering(), "never entered network wait: " + name);
    good(player.isPlaying() && video.currentTime === 0 && JSON.stringify(edges) ===
      '[["waiting",true],["bufferingchange",true]]', "one buffering entry before MP4 bytes arrive");
    if (delay === 0)
      await untilMedia(() => poster()?.textContent === "Buffering 96x64", "poster did not reflect the real HTTP wait");
    return {player, video, edges, playResult, waitingAt};
  };
  const resumed = await startWaiting("ready");
  resumed.video.style.width = "120px";
  await untilMedia(() => poster()?.textContent === "Buffering 120x64", "buffering poster did not resize");
  await release("ready");
  await untilMedia(() => resumed.edges.length >= 4, "no recovery events from HTTP playback");
  good(await resumed.playResult === "played" && !resumed.player.isBuffering() &&
    JSON.stringify(resumed.edges.slice(2)) === '[["resume",false],["bufferingchange",false]]',
    "real browser playback clears waiting exactly once");
  await untilMedia(() => poster() === null, "poster covered resumed playback");
  await untilMedia(() => resumed.video.currentTime > 0.1, "media time did not advance after HTTP resumed");
  resumed.player.pause();

  const paused = await startWaiting("paused");
  paused.player.pause();
  await untilMedia(() => paused.edges.length >= 3, "pause did not cancel network wait");
  good(await paused.playResult === "AbortError" && !paused.player.isBuffering() &&
    !paused.player.isPlaying(), "pause cancels a pending play");
  await untilMedia(() => poster() === null, "poster remained when a pause canceled buffering");
  await release("paused");
  await untilMedia(() => paused.video.readyState >= 2, "paused MP4 should still decode after release");
  paused.player.seekTo(2);
  await checkDecoded(2, 2, "paused seek does not start playback");
  good(JSON.stringify(paused.edges.slice(2)) === '[["bufferingchange",false]]',
    "pausing, preload completion and paused seek do not emit resume");

  const replaced = await startWaiting("replaced");
  renderMedia(posterProps, "replaced");
  good(!replaced.player.isBuffering() && mediaHost.querySelector("video") === replaced.video,
    "source change clears buffering without remounting");
  await release("replaced");
  await checkDecoded(0, 0, "replacement renders a valid frame");
  good(poster()?.textContent === "Unplayed 96x64", "a new source gets its own unplayed poster");
  renderMedia({...posterProps, showPosterWhenUnplayed: false}, "replaced");
  good(poster() === null && mediaHost.querySelector("video") === replaced.video,
    "disabling the poster does not replace the media element");
  good(await replaced.playResult === "AbortError" && JSON.stringify(replaced.edges.slice(2)) ===
    '[["bufferingchange",false]]', "replacement does not emit resume for the old source");

  const quick = await startWaiting("quickbuffer", 2000);
  good(quick.player.isBuffering() && poster() === null,
    "delaying the poster leaves the real wait and its events immediate");
  await release("quickbuffer");
  good(await quick.playResult === "played" && poster() === null, "recovering inside the delay skips the poster");
  await untilMedia(() => !quick.player.isBuffering() && quick.edges.length === 4, "short wait did not complete");
  good(JSON.stringify(quick.edges.slice(2)) === '[["resume",false],["bufferingchange",false]]',
    "poster delay does not delay or consume the resume event");
  quick.player.pause();

  const slowDelay = 300;
  const slow = await startWaiting("slowbuffer", slowDelay);
  await untilMedia(() => poster()?.textContent === "Buffering 96x64", "sustained wait never revealed its poster");
  good(performance.now() - slow.waitingAt >= slowDelay - 15, "buffering poster appeared before the threshold");
  await release("slowbuffer");
  good(await slow.playResult === "played", "sustained wait never recovered");
  await untilMedia(() => poster() === null, "sustained wait poster did not clear after playback");
  slow.player.pause();

  const canceled = await startWaiting("cancelbuffer", 600);
  canceled.player.pause();
  good(await canceled.playResult === "AbortError", "canceling during the delay aborts the pending play");
  await new Promise(resolve => setTimeout(resolve, 650));
  good(!canceled.player.isBuffering() && poster() === null &&
    JSON.stringify(canceled.edges.slice(2)) === '[["bufferingchange",false]]',
    "a canceled timer does not show a stale poster or report resume");
  await release("cancelbuffer");

  await phase("paused seek poster awaits actual HTTP video bytes");
  const pausedSeekDelay = 350;
  const pausedSeekProps = {...posterProps, src: "/delayed/pausedseek",
    showPosterWhenUnplayed: false, showPosterWhenBufferingAndPaused: true,
    bufferStateDelayInMilliseconds: pausedSeekDelay};
  renderMedia(pausedSeekProps, "paused-seek");
  const pausedSeek = mediaRef.current;
  const pausedSeekVideo = mediaHost.querySelector("video");
  const pausedEdges = [];
  for (const type of ["waiting", "resume", "bufferingchange"])
    pausedSeek.addEventListener(type, () => pausedEdges.push(type));
  await untilMedia(() => pausedSeekVideo.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA,
    "partial HTTP response did not decode its initial picture");
  good(pausedSeekVideo.paused && poster() === null, "ordinary pause does not imply buffering");
  const seekStartedAt = performance.now();
  flushSync(() => pausedSeek.seekTo(75));
  good(pausedSeekVideo.seeking && poster() === null, "poster delay leaves the paused seek immediately responsive");
  await untilMedia(() => poster()?.textContent === "Buffering 96x64", "paused seek never showed the buffering poster");
  good(pausedSeekVideo.seeking && performance.now() - seekStartedAt >= pausedSeekDelay - 15,
    "the poster only shows after a sustained pending seek");
  good(!pausedSeek.isBuffering() && !pausedSeek.isPlaying() && pausedEdges.length === 0,
    "a paused seek emits no playback buffering events and does not start playback");
  renderMedia({...pausedSeekProps, showPosterWhenBufferingAndPaused: false}, "paused-seek");
  good(poster() === null && mediaHost.querySelector("video") === pausedSeekVideo,
    "opting out clears the paused buffering poster without remounting");
  renderMedia(pausedSeekProps, "paused-seek");
  await untilMedia(() => !!poster(), "re-enabling the poster did not show the same wait");
  await release("pausedseek");
  await untilMedia(() => !pausedSeekVideo.seeking && pausedSeekVideo.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA &&
    pausedSeek.getCurrentFrame() === 75 && poster() === null, "frame arrival did not clear the paused seek poster");
  good(pausedSeekVideo.paused && pausedEdges.length === 0, "frame arrival does not emit playback resume");

  await phase("pause and end posters on real MP4");
  const statePosters = {...posterProps, showPosterWhenUnplayed: false,
    showPosterWhenPaused: true, muted: true};
  renderMedia({...statePosters, outFrame: 12, playbackRate: 0.25}, "poster-states");
  await checkDecoded(0, 0, "first frame without an unplayed poster");
  const posterPlayer = mediaRef.current;
  const posterVideo = mediaHost.querySelector("video");
  good(poster() === null, "a paused poster alone does not cover an unplayed source");
  await posterPlayer.play();
  await untilMedia(() => posterVideo.currentTime > 0.04, "poster source failed to start");
  good(poster() === null, "playing does not display the pause poster");
  posterPlayer.pause();
  await untilMedia(() => poster() !== null, "manual pause did not show its poster");
  flushSync(() => posterPlayer.seekTo(2));
  good(posterVideo.seeking && poster() === null, "a pending seek does not obscure the preview");
  await checkDecoded(2, 2, "paused seek decodes the new frame");
  await untilMedia(() => poster() !== null, "pause poster did not return after the seek");

  // A range end is synthetic: the browser has not reached the end of the MP4.
  renderMedia({...statePosters, showPosterWhenPaused: false, showPosterWhenEnded: true,
    outFrame: 12, playbackRate: 2}, "poster-states");
  good(poster() === null && mediaHost.querySelector("video") === posterVideo,
    "changing poster modes preserves the original media element");
  await posterPlayer.play();
  await untilMedia(() => poster() !== null, "bounded end did not show its poster");
  good(!posterVideo.ended && !posterPlayer.isPlaying() && posterPlayer.getCurrentFrame() === 12,
    "bounded end poster holds Out without a native end");
  posterPlayer.seekTo(1);
  await checkDecoded(1, 1, "seek away from the ended range");
  await untilMedia(() => poster() === null, "previous range end covered a different frame");
  await posterPlayer.play();
  await untilMedia(() => poster() !== null, "replay did not get a new bounded end");
  renderMedia({...statePosters, showPosterWhenPaused: false, showPosterWhenEnded: true,
    src: mediaProps.src + "#new-poster-source"}, "poster-states");
  await checkDecoded(0, 0, "replacement source starts unplayed");
  good(poster() === null, "replacement does not inherit the previous source's end");

  for (const rewind of [false, true]) {
    renderMedia({...statePosters, showPosterWhenPaused: false, showPosterWhenEnded: true,
      moveToBeginningWhenEnded: rewind, playbackRate: 2}, "poster-tail-" + rewind);
    await checkDecoded(0, 0, "ready for MP4 tail playback");
    const tail = mediaRef.current;
    const video = mediaHost.querySelector("video");
    const finalFrame = Promise.withResolvers();
    tail.addEventListener("ended", event => finalFrame.resolve(event.detail.frame));
    tail.seekTo(88);
    await tail.play();
    const endNotification = await Promise.race([finalFrame.promise,
      new Promise(resolve => setTimeout(() => resolve(null), 3000))]);
    good(endNotification === 89,
      "native end was not reported at 89: " + JSON.stringify({endNotification, current:tail.getCurrentFrame(),
        paused:video.paused, ended:video.ended, time:video.currentTime, duration:video.duration}));
    if (rewind) {
      await untilMedia(() => !tail.isPlaying() && tail.getCurrentFrame() === 0 && !video.seeking, "tail did not rewind");
      good(poster() === null, "rewinding does not show the ended poster");
    } else {
      await untilMedia(() => poster() !== null && video.ended && tail.getCurrentFrame() === 89,
        "native MP4 end did not keep its poster on frame 89");
    }
  }

  const failed = await startWaiting("failed");
  await release("failed");
  await waitForAlert();
  good(await failed.playResult === "NotSupportedError" && !failed.player.isBuffering() &&
    poster() === null && JSON.stringify(failed.edges.slice(2)) === '[["bufferingchange",false]]',
    "HTTP failure clears buffering and uses the error UI, not resume");

  await phase("rendered play/pause content with delayed visual buffering");
  const playVisual = ({playing, isBuffering}) => createElement("span", {"data-play-icon": true},
    isBuffering ? "Loading movie" : playing ? "Pause icon" : "Play icon");
  const visualProps = {controls: false, clickToPlay: true, muted: true, compositionWidth: 96,
    compositionHeight: 64, renderPlayPauseButton: playVisual, bufferStateDelayInMilliseconds: 350};
  const visual = () => mediaHost.querySelector("[data-play-icon]");
  renderMedia({...visualProps, src: "/delayed/controlbuffer"}, "render-play-button");
  good(visual()?.textContent === "Play icon", "custom content is rendered in the existing paused button");
  const visualPlayer = mediaRef.current;
  const controlVideo = mediaHost.querySelector("video");
  let visualWaitStarted;
  visualPlayer.addEventListener("waiting", () => { visualWaitStarted = performance.now(); });
  const pending = visualPlayer.play();
  await untilMedia(() => visualPlayer.isBuffering() && visual()?.textContent === "Pause icon",
    "custom button is playing before the visual delay expires");
  good(typeof visualWaitStarted === "number" && controlVideo.currentTime === 0,
    "waiting is immediate and the custom control does not advance a stalled clock");
  await untilMedia(() => visual()?.textContent === "Loading movie", "sustained wait never updated the button");
  good(performance.now() - visualWaitStarted >= 330, "button showed loading before its configured delay");
  await release("controlbuffer");
  await pending;
  await untilMedia(() => !visualPlayer.isBuffering() && visual()?.textContent === "Pause icon",
    "custom control did not clear after video decoded");
  visualPlayer.pause();
  await untilMedia(() => visual()?.textContent === "Play icon", "paused button did not get visual state");
  renderMedia({...visualProps, renderPlayPauseButton: () => null, src: "/delayed/controlbuffer"}, "render-play-button");
  good(visual() === null && mediaHost.querySelector("button")?.getAttribute("aria-label") === "Play preview" &&
    mediaHost.querySelector("video") === controlVideo, "null falls back without losing the accessible button or remounting the MP4");

  await phase("native click and Space with custom playback");
  const basicCustom = { controls: false, muted: true, compositionWidth: 96, compositionHeight: 64 };
  renderMedia(basicCustom, "hidden-controls");
  good(mediaHost.querySelector("button") === null, "hiding native controls alone does not enable the custom target");
  good(mediaRef.current.getContainerNode() === mediaHost.querySelector("video"),
    "bare preview exposes its existing video as the container");
  const clickable = { ...basicCustom, clickToPlay: true, initialFrame: 1, playbackRate: 0.25 };
  renderMedia(clickable, "clickable");
  mediaHost.id = "clickable-player";
  await checkDecoded(1, 1, "clickable preview retains the initial green frame");
  const clickPlayer = mediaRef.current;
  const clickVideo = mediaHost.querySelector("video");
  const clickButton = mediaHost.querySelector("button");
  const clickContainer = clickPlayer.getContainerNode();
  good(clickContainer instanceof HTMLDivElement && clickContainer.contains(clickVideo) &&
    clickContainer.contains(clickButton), "layered preview exposes the wrapper containing both video and controls");
  const edges = [];
  clickPlayer.addEventListener("play", () => edges.push("play"));
  clickPlayer.addEventListener("pause", () => edges.push("pause"));
  good(!clickVideo.controls && clickButton?.getAttribute("aria-label") === "Play preview" &&
    clickButton.tabIndex === 0 && clickButton.getBoundingClientRect().width === 96,
    "one full-picture tabbable play target with no native controls");
  await fetch("/click-control-ready", { method: "POST" });
  await untilMedia(() => clickPlayer.isPlaying() && clickVideo.currentTime > 0.045 &&
    clickButton.getAttribute("aria-label") === "Pause preview", "real pointer click did not start the MP4");
  clickButton.focus();
  good(document.activeElement === clickButton, "the playback target accepts keyboard focus");
  await fetch("/space-control-ready", { method: "POST" });
  await untilMedia(() => clickVideo.paused && clickButton.getAttribute("aria-label") === "Play preview",
    "the focused button did not pause on a real Space key");
  good(edges.join(",") === "play,pause", "each input changes playback once through the shared player events");
  const stepVideoKey = (key, modifiers = {}) => clickButton.dispatchEvent(
    new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...modifiers }),
  );
  clickPlayer.seekTo(1);
  await checkDecoded(1, 1, "paused frame stepping starts on the decoded green frame");
  good(clickButton.getAttribute("aria-keyshortcuts") === "ArrowLeft ArrowRight Home End" && !stepVideoKey("ArrowRight"),
    "the focused button advertises and consumes the unmodified frame shortcut");
  await checkDecoded(2, 2, "ArrowRight advances to the decoded blue frame");
  good(stepVideoKey("ArrowLeft", { ctrlKey: true }) && clickPlayer.getCurrentFrame() === 2,
    "modified arrow keys are left to the browser");
  good(!stepVideoKey("ArrowLeft"), "ArrowLeft is consumed while paused");
  await checkDecoded(1, 1, "ArrowLeft returns to the decoded green frame");
  renderMedia({ ...clickable, inFrame: 1, outFrame: 2 }, "clickable");
  good(!stepVideoKey("ArrowLeft") && clickPlayer.getCurrentFrame() === 1 && clickVideo.paused,
    "arrow stepping cannot cross the playback in-point or start playback");
  good(!stepVideoKey("ArrowRight"), "step to the playback out-point");
  await checkDecoded(2, 2, "arrow stepping reaches the final frame in the selected range");
  good(!stepVideoKey("ArrowRight") && clickPlayer.getCurrentFrame() === 2 && clickVideo.paused,
    "arrow stepping cannot cross the out-point or start playback");
  good(stepVideoKey("Home", { shiftKey: true }) && clickPlayer.getCurrentFrame() === 2,
    "modified Home remains native");
  good(!stepVideoKey("Home"), "Home jumps to the playback in-point");
  await checkDecoded(1, 1, "Home paints the selected first frame");
  good(!stepVideoKey("End"), "End jumps to the playback out-point");
  await checkDecoded(2, 2, "End paints the selected last frame");
  good(clickVideo.paused, "range shortcuts do not start playback");
  renderMedia(clickable, "clickable");
  const retainedTime = clickVideo.currentTime;
  renderMedia({ ...clickable, clickToPlay: false }, "clickable");
  good(!mediaHost.querySelector("button") && mediaHost.querySelector("video") === clickVideo,
    "turning the custom target off does not reload the MP4");
  renderMedia({ ...clickable, controls: true }, "clickable");
  good(!mediaHost.querySelector("button") && clickVideo.controls && clickVideo.currentTime === retainedTime,
    "returning to native controls does not add an overlay or move the video clock");
  renderMedia(clickable, "clickable");
  good(mediaHost.querySelector("button") && mediaHost.querySelector("video") === clickVideo &&
    clickVideo.currentTime === retainedTime, "re-enabling the target retains the same media element and frame");
  good(mediaRef.current.getContainerNode() === clickContainer, "the container is stable across control changes");
  await phase("double-click fullscreen preserves frame and playback");
  const doubleClickProps = { ...clickable, doubleClickToFullscreen: true };
  renderMedia(doubleClickProps, "clickable");
  const fullscreenEdges = [];
  clickPlayer.addEventListener("fullscreenchange", event => fullscreenEdges.push(event.detail.isFullscreen));
  await fetch("/enter-preview-fullscreen", { method: "POST" });
  await untilMedia(() => clickPlayer.isFullscreen() && fullscreenEdges.length === 1, "double click did not enter fullscreen");
  good(document.fullscreenElement === clickContainer && clickVideo.paused,
    "fullscreen contains the existing picture and control without playing");
  await fetch("/exit-preview-fullscreen", { method: "POST" });
  await untilMedia(() => !clickPlayer.isFullscreen() && fullscreenEdges.length === 2, "double click did not exit fullscreen");
  await new Promise(resolve => setTimeout(resolve, 240));
  good(fullscreenEdges.join(",") === "true,false" && edges.join(",") === "play,pause" &&
    clickVideo.paused && clickVideo.currentTime === retainedTime,
    "neither double click triggers playback or changes the media clock");
  await phase("custom fullscreen button keeps its media and reflects browser state");
  const fullscreenVisual = ({isFullscreen}) => createElement("span", {"data-test-fullscreen-art": true},
    isFullscreen ? "Shrink" : "Expand");
  const fullscreenProps = {...basicCustom, renderFullscreenButton: fullscreenVisual};
  const fullscreenButton = () => mediaHost.querySelector("button");
  renderMedia(fullscreenProps, "fullscreen-button");
  await checkDecoded(0, 0, "fullscreen button renders over a real decoded MP4");
  const buttonPlayer = mediaRef.current;
  const buttonVideo = mediaHost.querySelector("video");
  const buttonContainer = buttonPlayer.getContainerNode();
  const buttonEdges = [];
  buttonPlayer.addEventListener("fullscreenchange", event => buttonEdges.push(event.detail.isFullscreen));
  good(fullscreenButton()?.textContent === "Expand" && fullscreenButton()?.getAttribute("aria-label") === "Enter fullscreen",
    "fullscreen artwork appears with a native button and accessible label without clickToPlay");
  await fetch("/enter-fullscreen-button", { method: "POST" });
  await untilMedia(() => fullscreenButton()?.textContent === "Shrink", "fullscreen artwork did not update after a real click");
  good(document.fullscreenElement === buttonContainer && buttonContainer.contains(fullscreenButton()) && buttonVideo.paused,
    "the original decoded picture and custom button enter fullscreen together without playing");
  await fetch("/exit-fullscreen-button", { method: "POST" });
  await untilMedia(() => fullscreenButton()?.textContent === "Expand", "fullscreen artwork did not reset after exiting");
  good(buttonEdges.join(",") === "true,false" && document.fullscreenElement === null, "one real entry and one real exit");
  renderMedia({...fullscreenProps, renderFullscreenButton: () => null}, "fullscreen-button");
  good(fullscreenButton()?.textContent === "⛶", "null uses the built-in visual");
  renderMedia({...fullscreenProps, allowFullscreen: false}, "fullscreen-button");
  good(!fullscreenButton() && mediaHost.querySelector("video") === buttonVideo && buttonVideo.paused,
    "allowFullscreen false hides the control without replacing the video");
  renderMedia({...fullscreenProps, controls: true}, "fullscreen-button");
  good(!fullscreenButton() && buttonVideo.controls && mediaHost.querySelector("video") === buttonVideo,
    "native video controls remain distinct from the custom button");

  await phase("MP4 speed selector changes its decoded video without remount");
  const speedProps = {...basicCustom, clickToPlay: true, showPlaybackRateControl: [0.5, 1, 1.5]};
  renderMedia(speedProps, "speed-selector");
  await checkDecoded(0, 0, "rate selector renders with a real decoded MP4");
  const speedVideo = mediaHost.querySelector("video");
  const speedPlayer = mediaRef.current;
  const speedSelect = () => mediaHost.querySelector('select[aria-label="Playback speed"]');
  const speedEdges = [];
  speedPlayer.addEventListener("ratechange", event => speedEdges.push(event.detail.playbackRate));
  good(speedSelect()?.value === "1" && speedSelect().options.length === 3,
    "custom choices show current speed and omit the native control bar");
  speedSelect().value = "1.5";
  speedSelect().dispatchEvent(new Event("change", {bubbles: true}));
  await untilMedia(() => speedEdges.length === 1, "rate change did not reach Player listener");
  good(speedVideo.playbackRate === 1.5 && speedVideo.paused && speedEdges.join(",") === "1.5",
    "changing speed emits exactly one event without triggering clickToPlay");
  renderMedia({...speedProps, showPlaybackRateControl: false}, "speed-selector");
  good(!speedSelect() && mediaHost.querySelector("video") === speedVideo && speedVideo.playbackRate === 1.5,
    "hiding the selector preserves the same video and selected rate");
  renderMedia({...speedProps, playbackRate: 1.25}, "speed-selector");
  await untilMedia(() => speedEdges.length === 2, "rate prop change did not reach Player listener");
  good(speedSelect()?.value === "1.25" && speedSelect().selectedOptions[0]?.disabled &&
    speedEdges.join(",") === "1.5,1.25", "prop changes reset speed and show an unlisted rate without adding a choice");

  await phase("custom mute content tracks audio state on the same decoded MP4");
  const audioVisual = ({muted, volume}) => createElement("button", {
    type: "button", "data-mute-slot": true, "aria-label": muted ? "Unmute preview" : "Mute preview",
    onClick: () => muted ? mediaRef.current.unmute() : mediaRef.current.mute(),
  }, `${muted ? "muted" : "audible"}:${volume}`);
  const audioVisualProps = {controls: false, initiallyMuted: true, initialVolume: 0.35,
    compositionWidth: 96, compositionHeight: 64, showPlaybackRateControl: [0.5, 1],
    renderMuteButton: audioVisual};
  renderMedia(audioVisualProps, "custom-mute");
  await checkDecoded(0, 0, "audio controls render over real decoded MP4");
  const audioVideo = mediaHost.querySelector("video");
  const muteSlot = () => mediaHost.querySelector("[data-mute-slot]");
  const muteEdges = [];
  mediaRef.current.addEventListener("mutechange", event => muteEdges.push(event.detail.isMuted));
  good(muteSlot()?.textContent === "muted:0.35" && audioVideo.muted &&
    mediaHost.querySelector('select[aria-label="Playback speed"]'), "custom mute and rate controls coexist");
  muteSlot().click();
  await untilMedia(() => muteSlot()?.textContent === "audible:0.35" && muteEdges.length === 1,
    "owner click did not unmute the video exactly once");
  good(muteEdges[0] === false && !audioVideo.muted && audioVideo.paused,
    "unmuting leaves the same frame, paused playback and original volume");
  mediaRef.current.setVolume(0);
  await untilMedia(() => muteSlot()?.textContent === "audible:0", "renderer did not receive an independent zero volume");
  good(muteEdges.length === 1, "zero volume is not a native mute transition");
  renderMedia({...audioVisualProps, renderMuteButton: () => null}, "custom-mute");
  good(!muteSlot() && mediaHost.querySelector("video") === audioVideo, "null hides custom mute without reloading");
  renderMedia({...audioVisualProps, controls: true}, "custom-mute");
  good(!muteSlot() && audioVideo.controls && mediaHost.querySelector("video") === audioVideo,
    "native controls do not render the custom overlay");

  {
    await phase("custom volume range changes volume on the same decoded video");
    const volumeVisual = ({volume, setVolume, inputRef, isVertical}) => createElement("input", {
      type: "range", "aria-label": "Preview volume", min: 0, max: 1, step: 0.05,
      ref: inputRef, "data-horizontal": isVertical === false ? "true" : "false", value: volume,
      onInput: event => setVolume(Number(event.currentTarget.value)),
    });
    const volumeProps = {...audioVisualProps, renderVolumeSlider: volumeVisual};
    renderMedia(volumeProps, "custom-volume");
    await checkDecoded(0, 0, "volume range over real decoded MP4");
    const volumeVideo = mediaHost.querySelector("video");
    const range = () => mediaHost.querySelector('input[aria-label="Preview volume"]');
    good(range()?.value === "0.35" && range().dataset.horizontal === "true" && volumeVideo.muted,
      "slider starts at real horizontal native volume even while muted");
    range().focus();
    good(document.activeElement === range(), "author range is focusable");
    const volumeEdges = [];
    mediaRef.current.addEventListener("volumechange", event => volumeEdges.push(event.detail.volume));
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(range(), "0.6");
    range().dispatchEvent(new Event("input", {bubbles: true}));
    await untilMedia(() => volumeEdges.length === 1 && range()?.value === "0.6",
      "author input did not update media volume and its control exactly once");
    good(volumeEdges[0] === 0.6 && volumeVideo.volume === 0.6 && volumeVideo.muted && volumeVideo.paused &&
      mediaHost.querySelector("video") === volumeVideo, "volume setter preserves mute, paused state and media node");
    renderMedia({...volumeProps, renderVolumeSlider: () => null}, "custom-volume");
    good(!range() && mediaHost.querySelector("video") === volumeVideo, "null removes range without reloading");
    renderMedia({...volumeProps, controls: true}, "custom-volume");
    good(!range() && volumeVideo.controls && mediaHost.querySelector("video") === volumeVideo,
      "native controls never show the authored range");
  }

  {
    await phase("custom overlay hides on mouse idle and reappears for keyboard focus");
    const idleDelay = 140;
    const idleProps = {...audioVisualProps, playbackRate: 0.25, loop: true,
      autoHideCustomControlsAfterMs: idleDelay,
      renderCustomControls: () => createElement("button", {type: "button", id: "idle-control"}, "Overlay")};
    renderMedia(idleProps, "overlay-idle");
    await checkDecoded(0, 0, "overlay idle over real decoded video");
    const idleVideo = mediaHost.querySelector("video");
    const idlePlayer = mediaRef.current;
    const idleControl = mediaHost.querySelector("#idle-control");
    const visible = () => getComputedStyle(idleControl.parentElement).opacity === "1";
    const move = (pointerType) => idleVideo.dispatchEvent(new PointerEvent("pointermove", {bubbles: true, pointerType}));
    await idlePlayer.play();
    move("touch");
    await new Promise(resolve => setTimeout(resolve, idleDelay * 2));
    good(visible() && !idleVideo.paused, "touch-only playback leaves the overlay visible");
    move("mouse");
    await untilMedia(() => !visible(), "mouse inactivity did not hide the controls");
    idleControl.focus();
    await untilMedia(visible, "hidden overlay did not reveal on keyboard focus");
    await new Promise(resolve => setTimeout(resolve, idleDelay * 2));
    good(document.activeElement === idleControl && visible(), "focused controls remain visible past timeout");
    idleControl.blur();
    await untilMedia(() => !visible(), "blur did not restart the idle timer");
    move("mouse");
    await untilMedia(visible, "mouse activity did not reveal the overlay");
    await untilMedia(() => !visible(), "mouse activity did not restart the idle timer");
    idlePlayer.pause();
    await untilMedia(visible, "pause did not reveal the overlay");
    good(mediaHost.querySelector("video") === idleVideo && idleVideo.paused,
      "overlay visibility never remounts the decoded video");
  }

  flushSync(() => mediaRoot.unmount());
  good(clickPlayer.getContainerNode() === null, "a retained ref does not expose an unmounted node");
  mediaHost.remove();

  await phase("independent trimmed snapshot");
  const snapshot = document.createElement("iframe");
  const loaded = new Promise(resolve => snapshot.addEventListener("load", resolve, {once: true}));
  snapshot.src = "/snapshot";
  document.body.append(snapshot);
  await loaded;
  const doc = snapshot.contentDocument;
  const movie = doc.querySelector("video");
  const jumpForm = doc.querySelector("#jump");
  const frameField = jumpForm.querySelector("input");
  const speedPicker = doc.querySelector("#speed");
  const framePosition = doc.querySelector("#frame-position");
  const spin = async (predicate, label) => {
    const until = performance.now() + 3000;
    do {
      if (movie.error) throw new Error(label + ": " + movie.error.message);
      if (predicate()) return;
      await new Promise(resolve => setTimeout(resolve, 15));
    } while (performance.now() < until);
    throw new Error(label + " at " + movie.currentTime + " (" + framePosition.textContent + ")");
  };
  const pixel = () => {
    if (movie.readyState < 2 || movie.seeking) return [];
    decoder.drawImage(movie, 0, 0);
    return [...decoder.getImageData(16, 16, 1, 1).data].slice(0, 3);
  };
  const visibly = channels => {
    const color = pixel();
    return color.length === 3 && color.every((value, i) => channels.includes(i) ? value > 235 : value < 20);
  };
  const jumpTo = index => {
    frameField.value = String(index);
    jumpForm.requestSubmit();
  };
  const choose = rate => {
    speedPicker.value = String(rate);
    speedPicker.dispatchEvent(new Event("change"));
  };
  movie.muted = true;
  await spin(() => !frameField.disabled && visibly([0]), "source 10 begins at movie time zero");
  good(frameField.min === "10" && frameField.max === "99", "trimmed preview shows authored zero-based range");
  jumpTo(12);
  await spin(() => visibly([2]) && framePosition.textContent.startsWith("Source frame 12 "), "source 12 jumps to blue");
  const pausedAt = movie.currentTime;
  const location = movie.currentSrc;
  choose(0.5);
  good(movie.playbackRate === 0.5 && movie.paused && movie.currentTime === pausedAt, "slow motion preserves paused position");
  jumpTo(100);
  good(movie.currentTime === pausedAt, "invalid source frame does not move");
  jumpTo(99);
  await spin(() => visibly([0, 1]) && framePosition.textContent.startsWith("Source frame 99 "), "last source frame seeks inside the track");
  jumpTo(10);
  await spin(() => visibly([0]) && movie.currentTime === 0, "first source frame seeks to exact media start");
  await movie.play();
  const before = movie.currentTime;
  choose(2);
  good(movie.playbackRate === 2 && !movie.paused && movie.currentTime >= before && movie.currentSrc === location, "live speed change does not reload, seek back or pause");
  await spin(() => movie.currentTime > before + 0.15, "playback progresses after changing speed");
  movie.pause();
  movie.playbackRate = 0.9;
  await spin(() => speedPicker.value === "0.9", "selector tracks the native playback rate");
  snapshot.remove();

  await phase("disjoint snapshot source clock");
  const cut = document.createElement("iframe");
  const cutLoaded = new Promise(resolve => cut.addEventListener("load", resolve, {once: true}));
  cut.src = "/cut-snapshot";
  document.body.append(cut);
  await cutLoaded;
  const cd = cut.contentDocument;
  const cv = cd.querySelector("video");
  const cf = cd.querySelector("#jump");
  const ci = cf.querySelector("input");
  const cp = cd.querySelector("#frame-position");
  const see = async (f, rgb) => {
    const until = performance.now() + 3000;
    do {
      if (cv.error) throw new Error(cv.error.message);
      if (cv.readyState >= 2 && !cv.seeking && cp.textContent.startsWith("Source frame " + f + " ")) {
        decoder.drawImage(cv, 0, 0);
        const values = [...decoder.getImageData(16,16,1,1).data].slice(0,3);
        if (values.every((v,i) => i === rgb ? v > 235 : v < 20)) return;
      }
      await new Promise(resolve => setTimeout(resolve, 12));
    } while (performance.now() < until);
    throw new Error("cut preview frame " + f + " could not be decoded at " + cv.currentTime + " (" + cp.textContent + ")");
  };
  await see(11, 1);
  good(cp.textContent.includes("10–11, 35–122"), "cut readout shows kept source windows");
  cd.querySelector("#next-frame").click();
  await see(35, 2);
  const at = cv.currentTime;
  ci.value = "25";
  ci.dispatchEvent(new Event("input"));
  cf.requestSubmit();
  good(cv.currentTime === at && ci.validationMessage.includes("skipped"), "discarded source frames do not seek");
  ci.value = "10";
  ci.dispatchEvent(new Event("input"));
  cf.requestSubmit();
  await see(10, 0);
  const ch = cd.querySelector("#chapter-jump");
  ch.querySelector("select").value = "35";
  ch.requestSubmit();
  await see(35, 2);
  cd.querySelector("#previous-frame").click();
  await see(11, 1);
  cut.remove();

  document.body.dataset.result="PASS";
  document.querySelector("#status").textContent="PASS";
  } catch(e) {document.body.dataset.result="FAIL";document.querySelector("#status").textContent=String(e)}
  finally { await fetch("/finished", {method:"POST"}); }
})();
