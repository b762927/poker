/* 轮数结算测试：maxRounds=1、3 人房间 → 打 3 手后比赛应自动结束且不再开新手 */
'use strict';
const WebSocket = require('ws');
const URL = process.env.TEST_URL || 'ws://localhost:8090';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const errors = [];
const assert = (c, m) => { if (!c) { errors.push(m); throw new Error(m); } };

class Bot {
  constructor(name) {
    this.name = name;
    this.ws = new WebSocket(URL);
    this.state = null;
    let authDone;
    this.ready = new Promise(res => { authDone = res; });
    let triedLogin = false;
    this.ws.on('open', () => {
      this.ws.send(JSON.stringify({ t: 'register', account: 'bot_' + Buffer.from(this.name).toString('hex'), name: this.name, password: 'pass1234' }));
    });
    this.ws.on('message', raw => {
      const m = JSON.parse(raw.toString());
      if (m.t === 'authOk') { this.token = m.token; authDone(); }
      if (m.t === 'error' && !triedLogin) {
        triedLogin = true;
        this.ws.send(JSON.stringify({ t: 'login', account: 'bot_' + Buffer.from(this.name).toString('hex'), password: 'pass1234' }));
      }
      if (m.t === 'state') this.state = m;
    });
  }
  create(maxRounds) { this.ws.send(JSON.stringify({ t: 'create', maxRounds })); }
  join(room) { this.ws.send(JSON.stringify({ t: 'join', room })); }
  act(a) { this.ws.send(JSON.stringify({ t: 'act', act: a })); }
  start() { this.ws.send(JSON.stringify({ t: 'start' })); }
}

(async () => {
  try {
    const bots = ['张三', '李四', '王五'].map(n => new Bot(n));
    await Promise.all(bots.map(b => b.ready));
    bots[0].create(1); // 打 1 轮 = 3 人 × 1 = 3 手
    await sleep(400);
    const room = bots[0].state.room;
    bots[1].join(room); bots[2].join(room);
    await sleep(400);
    bots.forEach(b => {
      b.timer = setInterval(() => {
        const s = b.state;
        if (s && s.myTurn) {
          const me = s.players[s.you];
          const r = Math.random();
          if (!s.raiseLocked && r < 0.25) b.act({ type: 'raise', amount: s.currentBet + s.minRaise });
          else if (r < 0.6) b.act({ type: 'call' });
          else if (s.currentBet > me.bet) b.act({ type: 'fold' });
          else b.act({ type: 'check' });
        }
      }, 200);
    });
    bots[0].start();
    const deadline = Date.now() + 60000;
    while (Date.now() < deadline) {
      const s = bots[0].state;
      if (s && s.gameOver && s.state === 'over') break;
      await sleep(200);
    }
    const s = bots[0].state;
    assert(s && s.gameOver, '比赛应在 1 轮后结束');
    assert(s.handNo === 3, `应恰好打 3 手，实际 ${s.handNo}`);
    assert(s.totalHands === 3, `totalHands 应为 3，实际 ${s.totalHands}`);
    bots.forEach(b => clearInterval(b.timer));
    await sleep(8000); // 等待 8 秒确认不会自动开第 4 手
    assert(bots[0].state.handNo === 3, '比赛结束后不应自动开新手');
    const sum = bots[0].state.players.reduce((a, p) => a + p.stack, 0);
    assert(sum === 15000, `记分牌总和应守恒 15000，实际 ${sum}`);
    if (errors.length) { console.error('失败:\n' + errors.join('\n')); process.exit(1); }
    console.log('轮数结算测试通过 ✅ 1轮=3手，打满自动结算');
    process.exit(0);
  } catch (e) {
    console.error('异常:', e.message, '\n', errors.join('\n'));
    process.exit(1);
  }
})();
