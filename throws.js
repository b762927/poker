'use strict';
// Draw above the table so seat re-renders cannot interrupt an impact.
const throwIcons = {egg:'🥚',tomato:'🍅',flower:'🌹',hammer:'🔨'};
function throwAt(from,to,kind) {
  const origin=seatDom(from), target=seatDom(to);
  if (!origin || !target || !throwIcons[kind]) return;
  const center=el=>{
    const r=el.getBoundingClientRect();
    return {x:r.left+r.width/2,y:r.top+r.height/2,r:Math.max(19,r.width/2)};
  };
  const src=center(origin);
  const layer=document.createElement('canvas');
  layer.className='throw-fx';
  layer.dataset.kind=kind;
  layer.setAttribute('aria-hidden','true');
  const scale=Math.min(devicePixelRatio||1,1.5);
  layer.width=innerWidth*scale; layer.height=innerHeight*scale;
  document.body.append(layer);
  const c=layer.getContext('2d');
  c.scale(scale,scale);
  const tau=Math.PI*2, start=performance.now();
  const reduced=matchMedia('(prefers-reduced-motion: reduce)').matches;
  const flight=reduced?0:480;
  const egg=kind==='egg', rose=kind==='flower', hammer=kind==='hammer';
  const pieces=Array.from({length:24},(_,i)=>({
    angle:tau*(i+Math.random()*.6)/24,
    speed:1.5+Math.random()*2.5, size:.08+Math.random()*.21, spin:Math.random()*12-6
  }));
  function dot(x,y,r,color,ry=r){
    c.fillStyle=color;c.beginPath();c.ellipse(x,y,r,ry,0,0,tau);c.fill();
  }
  function icon(symbol,x,y,size,angle=0){
    c.save();c.translate(x,y);c.rotate(angle);
    c.font=size+'px "Segoe UI Emoji","Apple Color Emoji",sans-serif';
    c.textAlign='center';c.textBaseline='middle';c.fillText(symbol,0,0);c.restore();
  }
  function heart(progress,r){
    const t=progress*tau;
    return [r*1.65*Math.sin(t)**3,r*(-.3-1.32*Math.cos(t)+.52*Math.cos(2*t)+.21*Math.cos(3*t)+.1*Math.cos(4*t))];
  }
  function draw(now){
    const el=seatDom(to);
    const age=now-start-flight;
    if (!S||!el||age>(reduced?400:1750)||document.hidden) {layer.remove();return}
    const {x,y,r}=center(el);
    c.clearRect(0,0,innerWidth,innerHeight);
    c.save();c.translate(x,y);
    if (reduced) {
      icon(rose?'💖':throwIcons[kind],0,0,r*1.8);
    } else if(age<0){
      const t=1+age/flight;
      const arc=Math.min(Math.hypot(x-src.x,y-src.y)*.23,90,Math.min(src.y,y)-24);
      for(let i=6;i>=0;i--){
        const f=Math.max(0,t-i*.032);
        const dx=(src.x-x)*(1-f), dy=(src.y-y)*(1-f)-arc*4*f*(1-f);
        if(i) dot(dx,dy,5-i*.67,'rgba(255,240,165,'+(1-i/7)+')');
        else icon(throwIcons[kind],dx,dy-(hammer?18*f:0),32+11*Math.sin(f*Math.PI),hammer?f*1.1:tau*f);
      }
    } else {
      const t=age/1000;
      c.globalAlpha=Math.min(1,(1750-age)/380);
      if(!layer.dataset.hit){
        layer.dataset.hit='1';
        el.animate(rose?[{scale:1},{scale:1.22},{scale:1}]:
          [{translate:'0 0'},{translate:'-5px 5px',rotate:'-12deg'},{translate:'5px -2px',rotate:'9deg'},{translate:'0 0',rotate:'0deg'}],{duration:350});
      }
      if(rose){
        const end=Math.min(1,t*1.55);
        c.shadowColor='#ff346e';c.shadowBlur=10;c.strokeStyle='#ff82b6';c.lineWidth=4;
        c.beginPath();
        for(let i=0;i<=end*120;i++) c.lineTo(...heart(i/120,r));
        c.stroke();c.lineWidth=1.4;c.strokeStyle='#fff2f8';c.stroke();
        icon('🌹',...heart(end,r),26);
        for(let i=0;i<6;i++) if(t>i*.16)icon('♥',Math.sin(4*i+t)*r*1.4,-(t-i*.16)*r*2.7,14);
      } else if(hammer){
        if(t<.32)icon('🔨',r*.55,-r*(.75+t*3),48,-.7+t*4);
        c.strokeStyle='#fff19c';c.lineWidth=1.5;c.beginPath();c.ellipse(0,-r,r*1.52,r*.43,-.12,0,tau);c.stroke();
        for(let i=0;i<4;i++){
          const a=t*6+i*tau/4;
          c.fillStyle='#ffdf32';c.shadowBlur=7;c.shadowColor='#ffae29';
          icon('★',r*1.5*Math.cos(a),-r+r*(.42*Math.sin(a)-.16*Math.cos(a)),20+5*Math.sin(a),t*4);
        }
      } else {
        const splash=egg?'#fffbe6ee':'#e72c19ef';
        c.save();c.scale(Math.min(1,t*12),Math.min(1,t*12));
        for(let i=0;i<10;i++){
          const a=i*tau/10;
          dot(r*.65*Math.cos(a),r*.6*Math.sin(a)+t*t*3,r*(.35+.13*Math.sin(i*4)),splash);
        }
        dot(0,t*t*3,r*.75,splash);
        dot(0,t*t*4,r*.49,egg?'#ffb000':'#ff5030');
        dot(-r*.15,-r*.18+t*t*4,r*.17,'#fff9',r*.09);
        for(let i=-1;i<=1;i++)dot(r*.5*i,r*.66+t*r*.36,r*.12,splash,r*(.15+t*(i?.33:.62)));
        c.restore();
        if(t<.92)pieces.forEach(({angle,speed,size,spin},i)=>{
          const d=r*speed*(1-Math.exp(-t*5));
          c.save();c.globalAlpha*=1-(t/.92)**3;
          c.translate(d*Math.cos(angle),d*Math.sin(angle)+130*t*t);c.rotate(spin*t+angle);
          const u=r*size;
          if(egg && i%2===0){
            c.beginPath();c.moveTo(-u,-u);c.lineTo(0,-u*.25);c.lineTo(u,-u);c.quadraticCurveTo(u,u,-u,u);c.closePath();
            c.fillStyle='#fff5d7';c.fill();c.strokeStyle='#bf8645';c.stroke();
          } else dot(0,0,u*.62,egg?'#ffcc47':i%4?'#ff3826':'#ffc441',u*1.2);
          c.restore();
        });
      }
    }
    c.restore();requestAnimationFrame(draw);
  }
  requestAnimationFrame(draw);
}
