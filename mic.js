'use strict';
function tableMic(button,indicator) {
  let ctx,worklet,stream,source,node,press,timeout;
  const listeners=new Map(),sources=new Set();
  const speakerMute=document.getElementById('speakerMute');
  let silenced=localStorage.micMuted==='1';
  function label(){speakerMute.textContent=silenced?'开启同桌麦克风声音':'静音同桌麦克风'}
  label();
  speakerMute.onclick=()=>{
    silenced=!silenced;
    localStorage.micMuted=silenced?'1':'0';
    if(silenced)quiet();
    label();
  };
  function unlock(){
    if(!window.AudioContext)return;
    if(!ctx)ctx=new AudioContext();
    if(ctx.state!=='running')ctx.resume().catch(()=>{});
  }
  function enablePlayback(e){
    if(S || e.target.closest('#btnCreate,#btnJoin,#practice')){
      unlock();
      if(!listeners.size)indicator.hidden=true;
    }
  }
  document.addEventListener('pointerdown',enablePlayback);
  document.addEventListener('click',enablePlayback);
  function show(){
    const names=[...listeners.keys()].map(i=>S?.players[i]?.name).filter(Boolean);
    indicator.hidden=!names.length;
    indicator.textContent=names.length?'🔊 '+names.join('、')+' 正在说话':'';
    music.duck(!!names.length||!!stream,'mic');
  }
  function quiet(){
    for(const source of sources)source.stop();
    sources.clear();
    for(const state of listeners.values())clearTimeout(state.timer);
    listeners.clear();
    show();
  }
  function release(){
    press=null;
    clearTimeout(timeout);
    if(node){node.port.onmessage=null;node.disconnect();node=null}
    source?.disconnect();source=null;
    stream?.getTracks().forEach(t=>t.stop());stream=null;
    button.classList.remove('live');
    button.setAttribute('aria-pressed','false');
    button.textContent='🎙 按住说';
    show();
  }
  async function begin(e){
    if(press || e.button!==0 || !S || !connectReady())return;
    if(!window.isSecureContext || !navigator.mediaDevices?.getUserMedia || !window.AudioWorkletNode){
      toast('麦克风需要 HTTPS 或本机 localhost，请在支持的浏览器打开');return;
    }
    e.preventDefault();
    button.setPointerCapture(e.pointerId);
    const token=press={pointer:e.pointerId};
    button.textContent='准备中…';
    try{
      unlock();
      if(!ctx?.audioWorklet)throw Error();
      const input=await navigator.mediaDevices.getUserMedia({audio:{channelCount:1,echoCancellation:true,noiseSuppression:true,autoGainControl:true}});
      if(press!==token){input.getTracks().forEach(t=>t.stop());return}
      stream=input;
      if(!worklet)worklet=ctx.audioWorklet.addModule('/mic-worklet.js').catch(err=>{worklet=null;throw err});
      await worklet;
      if(press!==token)return;
      source=ctx.createMediaStreamSource(stream);
      node=new AudioWorkletNode(ctx,'mic-frames',{numberOfOutputs:0,channelCount:1,channelCountMode:'explicit'});
      node.port.onmessage=({data})=>{
        if(press===token && connectReady() && ws.bufferedAmount<16384)ws.send(data);
      };
      stream.getAudioTracks()[0].onended=()=>{if(press===token)release()};
      source.connect(node);
      button.classList.add('live');
      button.setAttribute('aria-pressed','true');
      button.textContent='松开停';
      show();
      if(!S.players.some(p=>p.connected&&!p.bot&&p.seat!==S.you))toast('麦克风已开启，当前没有其他真人在线');
      timeout=setTimeout(()=>{release();toast('单次发言已满 60 秒，松开后可继续')},60000);
    }catch(err){
      if(press!==token)return;
      release();
      toast(err.name==='NotAllowedError'?'请允许浏览器使用麦克风，再按住说话':'麦克风不可用，请检查设备和浏览器权限');
    }
  }
  button.onpointerdown=begin;
  button.oncontextmenu=e=>e.preventDefault();
  for(const event of ['pointerup','lostpointercapture','pointercancel']){
    button.addEventListener(event,e=>{if(press?.pointer===e.pointerId)release()});
  }
  window.addEventListener('blur',release);
  function stop(){release();quiet()}
  document.addEventListener('visibilitychange',()=>{if(document.hidden)stop()});
  window.addEventListener('pagehide',stop);
  function receive(data){
    if(!S||silenced||document.hidden||data.byteLength!==1282)return;
    const seat=new Uint8Array(data)[0];
    if(!S.players[seat]||seat===S.you)return;
    if(ctx?.state!=='running'){
      indicator.textContent='点击牌桌收听同桌语音';
      indicator.hidden=false;
      return;
    }
    const state=listeners.get(seat)||{next:0};
    const first=!listeners.has(seat);
    listeners.set(seat,state);
    const now=ctx.currentTime;
    if(state.next>now+.28)return;
    if(!state.next||state.next<now)state.next=now+.065;
    const samples=new Int16Array(data,2);
    const buffer=ctx.createBuffer(1,640,16000);
    const output=buffer.getChannelData(0);
    for(let i=0;i<640;i++)output[i]=samples[i]/32768;
    const sound=ctx.createBufferSource();
    sound.buffer=buffer;sound.connect(ctx.destination);sources.add(sound);
    sound.onended=()=>sources.delete(sound);
    sound.start(state.next);
    state.next+=buffer.duration;
    clearTimeout(state.timer);
    state.timer=setTimeout(()=>{listeners.delete(seat);show()},380);
    if(first)show();
  }
  return {stop,receive};
}
