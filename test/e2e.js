/* 端到端测试：6 人房间 / 满员拒绝 / 断线重连 / 聊天 / 筹码守恒
 * 需要先启动服务器：PORT=8091 npm start （或由 run-tests.js 自动拉起）
 */
'use strict';
const WebSocket = require('ws');
const URL = process.env.TEST_URL || 'ws://localhost:8090';

const errors = [];
const assert = (cond, msg) => { if (!cond) { errors.push('断言失败: ' + msg); throw new Error(msg); } };
const sleep = ms => new Promise(r => setTimeout(r, ms));

class Bot {
  constructor(name) {
    this.name = name;
    this.ws = new WebSocket(URL);
    this.state = null;
    this.chatCount = 0;
    this.errMsg = null;
    let authDone;
    this.ready = new Promise(res => { authDone = res; });
    let triedLogin = false;
    this.ws.on('open', () => {
      this.ws.send(JSON.stringify({ t: 'register', name: this.name, password: 'pass1234' }));
    });
    this.ws.on('message', raw => {
      const m = JSON.parse(raw.toString());
      if (m.t === 'authOk') { this.me = m.user; authDone(); }
      if (m.t === 'error') {
        this.errMsg = m.text;
        if (!triedLogin && /已存在|已被注册|已有/.test(m.text)) {
          triedLogin = true;
          this.ws.send(JSON.stringify({ t: 'login', name: this.name, password: 'pass1234' }));
        }
      }
      if (m.t === 'state') this.state = m;
      if (m.t === 'chat') this.chatCount++;
    });
  }
  create(mode, maxRounds) { this.ws.send(JSON.stringify({ t: 'create', mode, maxRounds })); }
  join(room) { this.ws.send(JSON.stringify({ t: 'join', room })); }
  act(a) { this.ws.send(JSON.stringify({ t: 'act', act: a })); }
  start() { this.ws.send(JSON.stringify({ t: 'start' })); }
  chat(text) { this.ws.send(JSON.stringify({ t: 'chat', text })); }
}

(async () => {
  try {
    const alice = new Bot('小张');
    const bob = new Bot('小李');
    const carl = new Bot('小王');
    await Promise.all([alice.ready, bob.ready, carl.ready]);

    alice.create('standard', 0); // 不限轮数
    await sleep(500);
    assert(alice.state && alice.state.room, '房主应收到状态');
    assert(alice.state.players[0].isHost, '房主标记正确');
    const room = alice.state.room;
    assert(room.length === 4, '房间码应为 4 位');

    bob.join(room); carl.join(room);
    await sleep(500);
    assert(alice.state.players.length === 3, '应有 3 名玩家');
    assert(bob.state && bob.state.you === 1, '小李应坐 1 号位');

    // 聊天广播
    alice.chat('病房里好无聊，快来打牌！');
    await sleep(300);
    assert(bob.chatCount >= 1, '聊天应广播给其他玩家');

    // 房间容量：加满到 6 人，第 7 个应被拒绝
    const fillers = [];
    for (let i = 0; i < 3; i++) {
      const b = new Bot('路人' + i);
      await b.ready;
      b.join(room);
      fillers.push(b);
    }
    await sleep(500);
    assert(alice.state.players.length === 6, '房间应满 6 人');
    const seventh = new Bot('路人3');
    await seventh.ready;
    seventh.join(room);
    await sleep(400);
    assert(seventh.state === null, '第 7 人应被拒绝');
    const TOTAL0 = alice.state.players.length * 10000;

    // 断线重连：同名加入应回到原座位
    bob.ws.close();
    await sleep(400);
    const seatBefore = alice.state.players.find(p => p.name === '小李').seat;
    const bob2 = new Bot('小李');
    await bob2.ready;
    bob2.join(room);
    await sleep(500);
    assert(bob2.state && bob2.state.you === seatBefore, '小李应重连回原座位');

    // 自动打牌
    const bots = [alice, bob2, carl, fillers[0], fillers[1], fillers[2]];
    bots.forEach(b => {
      b.timer = setInterval(() => {
        const s = b.state;
        if (s && s.myTurn) {
          const me = s.players[s.you];
          const r = Math.random();
          if (r < 0.25) b.act({ type: 'raise', amount: s.currentBet + s.minRaise });
          else if (r < 0.6) b.act({ type: 'call' });
          else if (s.currentBet > me.bet) b.act({ type: 'fold' });
          else b.act({ type: 'check' });
        }
      }, 250);
    });
    alice.start();

    let hands = 0, broke = false;
    const deadline = Date.now() + 150000;
    while (Date.now() < deadline) {
      const s = alice.state;
      if (!s) { await sleep(200); continue; }
      const sum = s.state === 'playing'
        ? s.players.reduce((a, p) => a + p.stack + p.committed, 0)
        : s.players.reduce((a, p) => a + p.stack, 0);
      if (sum !== TOTAL0) { errors.push(`筹码不守恒 hand=${s.handNo}: ${sum} != ${TOTAL0}`); break; }
      if (s.players.some(p => p.stack < 0 || p.committed < 0 || p.bet < 0)) { errors.push('负数筹码'); break; }
      hands = Math.max(hands, s.handNo);
      if (hands >= 7) { broke = true; break; }
      await sleep(200);
    }
    bots.forEach(b => clearInterval(b.timer));
    assert(broke, '150 秒内应完成 7 手牌，实际 ' + hands + ' 手');

    const s2 = alice.state;
    const holes = s2.players.filter(p => p.hole).map(p => JSON.stringify(p.hole));
    assert(new Set(holes).size === holes.length, '各家底牌互不相同（防作弊）');

    if (errors.length) { console.error('失败:\n' + errors.join('\n')); process.exit(1); }
    console.log('端到端测试通过 ✅ 6人房间 / 满员拒绝 / 断线重连 / 聊天 / ' + hands + '手牌 / 筹码守恒');
    process.exit(0);
  } catch (e) {
    console.error('异常:', e.message, '\n', errors.join('\n'));
    process.exit(1);
  }
})();
