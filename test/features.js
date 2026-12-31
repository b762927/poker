'use strict';
const assert = require('assert').strict;
const WebSocket = require('ws');
const http = require('http');
const fs = require('fs');
const path = require('path');
const {once} = require('events');
const url = process.env.TEST_URL;
const key = process.env.POKER_ADMIN_KEY;
const sleep = ms=>new Promise(resolve=>setTimeout(resolve,ms));

function api(method,body,secret=key) {
  console.log('测试管理接口',method);
  return new Promise((resolve,reject)=>{
    const req=http.request(url.replace('ws:', 'http:')+'/api/admin',{method,headers:{Authorization:'Bearer '+secret,'Content-Length':Buffer.byteLength(JSON.stringify(body)||'')}},res=>{
      let data='';
      res.on('data',chunk=>data+=chunk);
      res.on('end',()=>resolve({status:res.statusCode,...JSON.parse(data)}));
    });
    req.on('error',reject);
    req.end(JSON.stringify(body));
  });
}
async function client() {
  const ws=new WebSocket(url);
  await once(ws,'open');
  return {ws,request(msg,type,predicate=()=>true){
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>reject(Error('等待消息超时 '+type)),7000);
      function handle(raw) {
        const m=JSON.parse(raw);
        if(m.t!==type||!predicate(m))return;
        clearTimeout(timer);
        ws.off('message',handle);
        resolve(m);
      }
      ws.on('message',handle);
      if(msg)ws.send(JSON.stringify(msg));
    });
  }};
}
(async()=>{
  assert.equal((await api('GET',null,'wrong')).status,401);
  const user={account:'qa_user',name:'陪练测试',password:'qapass'};
  assert.equal((await api('POST',user)).status,200);
  let data=await api('GET');
  assert(!JSON.stringify(data).includes('passHash'));
  const id=data.users.find(u=>u.account===user.account).id;
  assert.equal((await api('PATCH',{id,name:'试改昵称'})).status,200);
  assert.equal((await api('DELETE',{id})).status,200);
  const a=await client(),b=await client();
  const auth=await a.request({t:'register',...user},'authOk');
  const denied=await a.request({t:'setProfile',title:'德州州长',frame:'governor'},'profileOk');
  assert.equal(denied.user.title,'');
  assert.equal(denied.user.frame,'none');
  const chick={t:'setProfile',title:'德州扒鸡',frame:'chick',chickGrantedAt:1};
  const blocked=await a.request(chick,'profileOk');
  assert.equal(blocked.user.title,'');
  assert.equal(blocked.user.frame,'none');
  const gift={action:'grantChick',id:auth.user.id,account:user.account};
  assert.equal((await api('PATCH',gift,'wrong')).status,401);
  assert.equal((await api('PATCH',{...gift,account:'wrong'})).status,409);
  const notice=a.request(null,'notice',m=>m.text.includes('德州扒鸡'));
  assert.equal((await api('PATCH',gift)).already,false);
  await notice;
  assert.equal((await api('PATCH',gift)).already,true);
  const received=await a.request(chick,'profileOk');
  assert.equal(received.user.title,chick.title);
  assert.equal(received.user.frame,chick.frame);
  assert.equal((await a.request({...chick,frame:'none'},'profileOk')).user.title,chick.title);
  await b.request({t:'register',account:'qa_friend',name:'好友测试',password:'qapass'},'authOk');
  assert.equal((await api('GET')).online,2);
  const room=await b.request({t:'create'},'state');
  const other=await client();
  await other.request({t:'register',account:'mic_test',name:'连麦测试',password:'qapass'},'authOk');
  await other.request({t:'join',room:room.room},'state');
  const frame=Buffer.alloc(1280,15);
  const packet=new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(Error('未收到麦克风数据')),3000);
    other.ws.on('message',(bytes,binary)=>{if(binary){clearTimeout(timer);resolve(bytes)}});
  });
  b.ws.send(frame);
  assert.deepEqual(await packet,Buffer.concat([Buffer.from([0,0]),frame]));
  await b.request({t:'emote',seat:1,kind:'hammer'},'emote',m=>m.kind==='hammer');
  const first=await b.request({t:'start'},'state',s=>s.actor>=0);
  const pair=[b,other],raiser=pair[first.actor],caller=pair[1-first.actor];
  const facing=caller.request(null,'state',s=>s.myTurn);
  raiser.ws.send(JSON.stringify({t:'act',act:{type:'raise',amount:100}}));
  const raised=await facing;
  assert.equal(raised.currentBet,100);
  assert.equal(raised.players[first.actor].bet,100);
  assert.equal(raised.players[first.actor].stack,4900);
  assert.equal(raised.raiseLocked,false);
  const back=raiser.request(null,'state',s=>s.myTurn);
  caller.ws.send(JSON.stringify({t:'act',act:{type:'raise',amount:110}}));
  const again=await back;
  assert(again.raiseLocked && again.currentBet===110);
  await raiser.request({t:'act',act:{type:'raise',amount:200}},'notice',m=>m.text.includes('只能'));
  const flop=await raiser.request({t:'act',act:{type:'call'}},'state',s=>s.stage==='flop'&&s.actor>=0);
  assert(!flop.raiseLocked&&flop.currentBet===0&&flop.pot===220&&flop.board.length===3);
  const checker=pair[flop.actor], bettor=pair[1-flop.actor];
  const next=bettor.request(null,'state',s=>s.myTurn);
  checker.ws.send(JSON.stringify({t:'act',act:{type:'check'}}));
  await next;
  const afterCheck=checker.request(null,'state',s=>s.myTurn && s.currentBet===50);
  bettor.ws.send(JSON.stringify({t:'act',act:{type:'raise',amount:50}}));
  assert.equal((await afterCheck).raiseLocked,false);
  const facing100=bettor.request(null,'state',s=>s.myTurn && s.currentBet===100);
  checker.ws.send(JSON.stringify({t:'act',act:{type:'raise',amount:100}}));
  assert.equal((await facing100).raiseLockReason,'本轮已加注');
  const turnState=await bettor.request({t:'act',act:{type:'call'}},'state',s=>s.stage==='turn' && s.actor>=0);
  assert(!turnState.raiseLocked && turnState.pot===420);
  other.ws.close();
  const state=await a.request({t:'practice',count:5,maxRounds:3,mode:'short'},'state',s=>s.players.length===6);
  assert(state.practice && state.players.slice(1).every(p=>p.bot&&!p.hole));
  const outsider=await client();
  await outsider.request({t:'login',account:'qa_friend',password:'qapass'},'authOk');
  await outsider.request({t:'join',room:state.room},'error');
  outsider.ws.close();
  const cfg=await a.request({t:'setConfig',maxBet:1000},'state',s=>s.maxBet===1000);
  assert.equal(cfg.maxRounds,3);
  a.ws.send(JSON.stringify({t:'voice',clip:0,lang:'zh-HK'})); // 已移除的编号不能进入广播或触发冷却
  await a.request({t:'voice',clip:19,lang:'zh-HK'},'voice',m=>m.clip===19 && m.lang==='zh-HK');
  await a.request({t:'emote',seat:2,kind:'egg'},'emote',m=>m.toSeat===2);
  await a.request({t:'emote',seat:2,kind:'egg'},'notice');
  const turn=await a.request(null,'state',s=>s.myTurn);
  assert.equal(turn.handNo,1);
  await a.request({t:'act',act:{type:'fold'}},'state',s=>s.players[0].folded);
  a.ws.close();b.ws.close();
  await sleep(5400);
  const c=await client();
  await c.request({t:'auth',token:auth.token},'authOk');
  await c.request({t:'join',room:state.room},'state',s=>s.you===0 && s.handNo===2);
  c.ws.close();
  const users=JSON.parse(fs.readFileSync(path.join(process.env.POKER_DATA_DIR,'users.json'))).users;
  assert.equal(users.find(u=>u.id===auth.user.id).stats.hands,0);
  if(process.env.CHECK_MATCH) assert.equal(users.find(u=>u.name==='张三').stats.hands,3);
  console.log('后台、配置、战绩保存、六人陪练、语音和投掷测试通过');
})().catch(e=>{console.error(e);process.exit(1)});
