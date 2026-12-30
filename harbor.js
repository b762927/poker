'use strict';
// Static skyline is drawn once per resize. Only the lights, tide and vessel move.
(()=>{
  const sky=document.createElement('canvas');
  sky.id='harbor';
  sky.setAttribute('aria-hidden','true');
  document.body.prepend(sky);
  const view=sky.getContext('2d');
  const city=document.createElement('canvas'),c=city.getContext('2d');
  const reduced=matchMedia('(prefers-reduced-motion: reduce)');
  let w,h,sea,s,stars=[],ripples=[],last=0,frame=0;
  const colors=['#62eeff','#ed859d','#958dff','#ffd795','#99caff'];
  function build(){
    let seed=234;
    const random=()=>((seed=seed*16807%2147483647)/2147483647);
    w=city.width=sky.width=Math.min(1920,Math.round(innerWidth*Math.min(1.5,devicePixelRatio)));
    h=city.height=sky.height=Math.round(w*innerHeight/innerWidth);
    sea=Math.floor(.72*h);
    s=Math.min(w/1120,h/650);
    const gradient=c.createLinearGradient(0,0,0,h);
    for(const [stop,color] of [[0,'#030c26'],[.32,'#19285f'],[.54,'#534680'],[.72,'#ec8e88'],[.721,'#283869'],[1,'#030a1b']])gradient.addColorStop(stop,color);
    c.fillStyle=gradient;c.fillRect(0,0,w,h);
    function glow(x,y,r,color){
      const g=c.createRadialGradient(x,y,0,x,y,r);
      g.addColorStop(0,color);g.addColorStop(1,'transparent');
      c.fillStyle=g;c.fillRect(x-r,y-r,2*r,2*r);
    }
    const mx=w*.134,my=h*.213;
    glow(mx,my,252*s,'#619bfd7a');
    glow(mx,my,79*s,'#96efffbb');
    c.fillStyle='#fff3d0';c.beginPath();c.arc(mx,my,31*s,0,Math.PI*2);c.fill();
    stars=Array.from({length:135},()=>[random()*w,random()*h*.47,random()*1.4+.35,random()*7]);
    for(let i=0;i<44;i++){
      const x=w*random(),y=(.18+.38*random())*h;
      c.fillStyle='rgba(204,180,255,'+random()*.085+')';
      c.beginPath();c.ellipse(x,y,random()*150*s,random()*3*s,-.035,0,7);c.fill();
    }
    ripples=[];
    for(let layer=0;layer<3;layer++){
      for(let x=-5;x<w;){
        const width=Math.max(6,(9+random()*31)*s);
        const height=(25+random()*94+(Math.abs(x/w-.51)*2)**3*112)*s*(1-layer*.16);
        const y=sea-height;
        const color=colors[Math.floor(random()*5)];
        c.fillStyle=['#353568','#1c2751','#0a1735'][layer];
        c.fillRect(x,y,width,height+1);
        if(random()>.65){
          c.fillRect(x+width*.21,y-7*s,width*.58,8*s);
          c.fillRect(x+width*.5,y-31*s,s,29*s);
          c.fillStyle='#ffb1a4';c.fillRect(x+width*.5,y-31*s,2*s,2*s);
        }
        c.fillStyle=color;
        c.globalAlpha=.7;
        if(random()>.45)c.fillRect(x,y,width,1.5*s);
        if(random()>.72)c.fillRect(x+width-3*s,y,1.7*s,height);
        for(let j=y+6*s;j<sea-3*s;j+=6*s){
          for(let k=x+3*s;k<x+width-3*s;k+=5*s){
            if(random()<.52)continue;
            c.globalAlpha=.15+random()*.72;
            c.fillRect(k,j,2.6*s,2*s);
          }
        }
        c.globalAlpha=1;
        if(layer===2)for(let j=0;j<18;j++){
          const depth=random()**2;
          ripples.push([x+random()*width,sea+depth*(h-sea),color,depth,random()*6]);
        }
        x+=width+random()*5*s;
      }
    }
    // Suspension bridge over the mouth of the bay.
    const span=Math.min(w*.42,580*s),by=sea-25*s;
    for(const x of [span*.2,span*.8]){
      c.fillStyle='#0b122e';c.fillRect(x-5*s,by-105*s,10*s,130*s);
      c.fillStyle='#91dfff';c.fillRect(x-4*s,by-99*s,1.6*s,96*s);
      glow(x,by-106*s,9*s,'#ff9177');c.fillStyle='#ffe4ae';c.fillRect(x-2*s,by-106*s,4*s,3*s);
    }
    c.fillStyle='#060e27';c.fillRect(0,by,span,7*s);
    for(let x=0;x<span;x+=4*s){
      const f=x/span;
      const amp=f<.2?.2-f:f>.8?f-.8:Math.abs(f-.5);
      const y=by-(13+84*(amp/.3)**2)*s;
      c.fillStyle='#142142';c.fillRect(x,y,s,by-y);
      c.fillStyle='#ffd697';c.fillRect(x,y,2.3*s,2*s);
      c.fillRect(x,by,2*s,1.5*s);
    }
    c.globalAlpha=.38;
    c.save();c.translate(0,sea*1.75);c.scale(1,-.75);
    c.drawImage(city,0,0,w,sea,0,0,w,sea);c.restore();
    c.globalAlpha=1;
    const fade=c.createLinearGradient(0,sea,0,h);
    fade.addColorStop(0,'#050e2d33');fade.addColorStop(1,'#020719eb');
    c.fillStyle=fade;c.fillRect(0,sea,w,h-sea);
    draw(0);
  }
  function draw(t){
    view.drawImage(city,0,0);
    for(const [x,y,r,phase] of stars){
      view.globalAlpha=.52+.4*Math.sin(t*1.65+phase);
      view.fillStyle='#e9f8ff';view.fillRect(x,y,r,r);
      if(r>1.6){view.fillRect(x-2,y,6,1);view.fillRect(x,y-2,1,6)}
    }
    for(const [x,y,color,d,p] of ripples){
      view.fillStyle=color;view.globalAlpha=(1-d)*(.27+.21*Math.sin(p+t*2.8));
      view.fillRect(x+Math.sin(p+t*.95)*(4+18*d)*s,y+Math.sin(t*2+p)*s,(2+13*d)*s,1.35*s);
    }
    view.globalAlpha=1;
    // Cabin cruiser and its wake.
    const bx=((w*.22+t*19*s)%(w+300*s))-100*s;
    view.save();view.translate(bx,h*.838+Math.sin(t*1.5)*s*1.8);view.scale(s,s);
    for(let j=0;j<17;j++){
      view.fillStyle='rgba(158,226,252,'+(.42-j*.023)+')';
      view.fillRect(-37-j*6,4+Math.sin(j+t*4)*3,13,1.5);
    }
    view.rotate(Math.sin(t*1.5)*.018);
    view.fillStyle='#121c3c';view.beginPath();view.moveTo(-47,-10);view.lineTo(52,-14);view.lineTo(33,1);view.lineTo(-40,1);view.fill();
    view.fillStyle='#9db6d9';view.fillRect(-31,-21,51,10);view.fillRect(-20,-30,26,10);
    view.fillStyle='#ffe1a3';view.fillRect(-17,-28,19,6);
    for(let i=-28;i<18;i+=9)view.fillRect(i,-19,6,5);
    view.fillStyle='#77d5ff';view.fillRect(-41,-7,77,2);view.restore();
    const f=(t%12)/1.5;
    if(f<1){
      const x=w*(.68-.31*f),y=h*(.035+.24*f);
      const trail=view.createLinearGradient(x,y,x+110*s,y-48*s);
      trail.addColorStop(0,'#eeffff');trail.addColorStop(1,'#acdfff00');
      view.globalAlpha=Math.sin(f*Math.PI);view.strokeStyle=trail;view.lineWidth=2*s;
      view.beginPath();view.moveTo(x,y);view.lineTo(x+110*s,y-48*s);view.stroke();view.globalAlpha=1;
    }
  }
  function loop(now){
    if(now-last>1000/(document.body.dataset.view==='game'?15:28)){
      draw(now/1000);last=now;
    }
    frame=requestAnimationFrame(loop);
  }
  function resume(){
    cancelAnimationFrame(frame);
    if(!document.hidden&&!reduced.matches)frame=requestAnimationFrame(loop);
    else draw(0);
  }
  build();resume();
  window.addEventListener('resize',build);
  document.addEventListener('visibilitychange',resume);
  reduced.addEventListener('change',resume);
})();
