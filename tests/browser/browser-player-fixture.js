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
  await p.dispose();good(a.innerHTML==="<i>host</i>" && q.root.isConnected,"independent teardown");await q.dispose();
  document.body.dataset.result="PASS";
  document.querySelector("#status").textContent="PASS";
  } catch(e) {document.body.dataset.result="FAIL";document.querySelector("#status").textContent=String(e)}
})();
