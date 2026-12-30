/* 精简端到端测试：注册登录 → 建房加入 → 聊天 → 打 3 手 → 断线重连 → 会话持久化
 * 一切限时，不会卡死
 */
'use strict';
const WebSocket = require('ws');
const URL = process.env.TEST_URL || 'ws://localhost:8090';
const errors = [];
const assert = (cond, msg) => { if (!cond) { errors.push('断言失败: ' + msg); throw new Error(msg); } };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const deadline = ms => Date.now() + ms;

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
      this.ws.send(JSON.stringify({ t: 'register', account: 'bot_' + Buffer.from(this.name).toString('hex'), name: this.name, password: 'pass1234' }));
    });
    this.ws.on('message', raw => {
      const m = JSON.parse(raw.toString());
      if (m.t === 'authOk') { this.me = m.user; this.token = m.token; authDone(); }
      if (m.t === 'error' && !triedLogin) {
        triedLogin = true; // 注册失败（如账号已存在）→ 尝试登录
        this.ws.send(JSON.stringify({ t: 'login', account: 'bot_' + Buffer.from(this.name).toString('hex'), password: 'pass1234' }));
      }
      if (m.t === 'state') this.state = m;
      if (m.t === 'chat') this.chatCount++;
      if (m.t === 'error') this.errMsg = m.text;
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
    const bots = [new Bot('小张'), new Bot('小李'), new Bot('小王')];
    await Promise.all(bots.map(b => b.ready));
    const TOTAL0 = bots.length * 5000; // 初始 5000 分

    // 建房 + 加入
    bots[0].create('standard', 1); // 打 1 轮 = 3 手
    await sleep(500);
    assert(bots[0].state && bots[0].state.room, '建房成功');
    bots[1].join(bots[0].state.room);
    bots[2].join(bots[0].state.room);
    await sleep(400);
    assert(bots[0].state.players.length === 3, '3 名玩家入座');

    // 聊天广播
    bots[0].chat('开打！');
    await sleep(300);
    assert(bots[1].chatCount >= 1, '聊天应广播');

    // 自动打牌
    bots.forEach(b => {
      b.timer = setInterval(() => {
        const s = b.state;
        if (s && s.myTurn) {
          const me = s.players[s.you];
          const r = Math.random();
          if (!s.raiseLocked && r < 0.2) b.act({ type: 'raise', amount: s.currentBet + s.minRaise });
          else if (r < 0.6) b.act({ type: 'call' });
          else if (s.currentBet > me.bet) b.act({ type: 'fold' });
          else b.act({ type: 'check' });
        }
      }, 200);
    });
    bots[0].start();

    // 打满 3 手 + 筹码守恒
    let done = false;
    let dl = deadline(90000);
    while (Date.now() < dl) {
      const s = bots[0].state;
      if (!s) { await sleep(150); continue; }
      const sum = s.state === 'playing'
        ? s.players.reduce((a, p) => a + p.stack + p.committed, 0)
        : s.players.reduce((a, p) => a + p.stack, 0);
      if (sum !== TOTAL0) { errors.push(`筹码不守恒: ${sum} != ${TOTAL0}`); break; }
      if (s.gameOver && s.state === 'over') { done = true; break; }
      await sleep(150);
    }
    bots.forEach(b => clearInterval(b.timer));
    assert(done, '应在 90 秒内打满 1 轮（3 手）并结算');
    const sum2 = bots[0].state.players.reduce((a, p) => a + p.stack, 0);
    assert(sum2 === TOTAL0, `结算后积分守恒 ${sum2} != ${TOTAL0}`);

    // 断线重连：同账号回到原座位
    const seatBefore = bots[0].state.players.find(p => p.name === '小李').seat;
    bots[1].ws.close();
    await sleep(300);
    const b2 = new Bot('小李');
    await b2.ready;
    b2.join(bots[0].state.room);
    await sleep(400);
    assert(b2.state && b2.state.you === seatBefore, '小李应按账号回到原座位');

    // 会话持久化：新连接用旧 token 自动登录
    const ws3 = new WebSocket(URL);
    const tok = bots[0].token;
    const sessOk = await new Promise(res => {
      ws3.on('open', () => ws3.send(JSON.stringify({ t: 'auth', token: tok })));
      ws3.on('message', raw => { const m = JSON.parse(raw.toString()); if (m.t === 'authOk') res(true); if (m.t === 'authFail') res(false); });
      setTimeout(() => res(false), 5000);
    });
    ws3.close();
    assert(sessOk, 'token 会话应持久化（自动登录）');

    if (errors.length) { console.error('失败:\n' + errors.join('\n')); process.exit(1); }
    console.log('精简端到端测试通过 ✅ 注册登录/建房/聊天/3手/重连/会话持久化');
    process.exit(0);
  } catch (e) {
    console.error('异常:', e.message, '\n', errors.join('\n'));
    process.exit(1);
  }
})();
