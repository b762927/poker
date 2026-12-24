/* 德州扑克联机服务器
 * 用法: node server.js  [端口，默认 8090]
 * 浏览器打开 http://<本机IP>:8090 即可加入
 */
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { WebSocketServer } = require('ws');

const PORT = parseInt(process.argv[2], 10) || 8090;
const TURN_MS = 30000;       // 每回合行动限时 30 秒（超时不跟：有注弃牌、无注过牌）
const AUTONEXT_MS = 7000;    // 一手结束后自动开始下一手的等待
const MAX_PLAYERS = 6;

/* ============ 牌型评估（与客户端同一套规则） ============ */
const CAT_NAMES = {
  standard: ['高牌', '一对', '两对', '三条', '顺子', '同花', '葫芦', '四条', '同花顺'],
  short:    ['高牌', '一对', '两对', '顺子', '三条', '葫芦', '同花', '四条', '同花顺'],
};
function pack5(cat, a = 0, b = 0, c = 0, d = 0, e = 0){
  return ((((cat * 15 + a) * 15 + b) * 15 + c) * 15 + d) * 15 + e;
}
function score5(cs, mode){
  const rs = [cs[0].r, cs[1].r, cs[2].r, cs[3].r, cs[4].r].sort((x, y) => y - x);
  const s0 = cs[0].s;
  const flush = cs[1].s === s0 && cs[2].s === s0 && cs[3].s === s0 && cs[4].s === s0;
  const shortDeck = mode === 'short';
  let straight = 0;
  if (rs[0] - rs[4] === 4 && rs[0] !== rs[1] && rs[1] !== rs[2] && rs[2] !== rs[3] && rs[3] !== rs[4]) {
    straight = rs[0];
  } else if (!shortDeck && rs[0] === 14 && rs[1] === 5 && rs[2] === 4 && rs[3] === 3 && rs[4] === 2) {
    straight = 5;
  } else if (shortDeck && rs[0] === 14 && rs[1] === 9 && rs[2] === 8 && rs[3] === 7 && rs[4] === 6) {
    straight = 9;
  }
  if (flush && straight) return pack5(8, straight);

  const gr = [];
  for (let i = 0; i < 5; ) {
    let j = i + 1;
    while (j < 5 && rs[j] === rs[i]) j++;
    gr.push([rs[i], j - i]);
    i = j;
  }
  gr.sort((a, b) => b[1] - a[1] || b[0] - a[0]);

  const V = shortDeck ? { trips: 4, straight: 3, flush: 6, fh: 5 }
                      : { trips: 3, straight: 4, flush: 5, fh: 6 };
  if (gr[0][1] === 4) return pack5(7, gr[0][0], gr[1][0]);
  if (gr[0][1] === 3 && gr[1][1] === 2) return pack5(V.fh, gr[0][0], gr[1][0]);
  if (flush) return pack5(V.flush, rs[0], rs[1], rs[2], rs[3], rs[4]);
  if (straight) return pack5(V.straight, straight);
  if (gr[0][1] === 3) return pack5(V.trips, gr[0][0], gr[1][0], gr[2][0]);
  if (gr[0][1] === 2 && gr[1][1] === 2) return pack5(2, gr[0][0], gr[1][0], gr[2][0]);
  if (gr[0][1] === 2) return pack5(1, gr[0][0], gr[1][0], gr[2][0], gr[3][0]);
  return pack5(0, rs[0], rs[1], rs[2], rs[3], rs[4]);
}
const C5 = [];
for (let a = 0; a < 7; a++) for (let b = a + 1; b < 7; b++) for (let c = b + 1; c < 7; c++)
  for (let d = c + 1; d < 7; d++) for (let e = d + 1; e < 7; e++) C5.push([a, b, c, d, e]);
const C6 = [[1,2,3,4,5],[0,2,3,4,5],[0,1,3,4,5],[0,1,2,4,5],[0,1,2,3,5],[0,1,2,3,4]];

function bestHand(cards, mode){
  const n = cards.length;
  if (n === 5) return score5(cards, mode);
  const list = n === 7 ? C5 : C6;
  let best = -1;
  for (let i = 0; i < list.length; i++) {
    const k = list[i];
    const sc = score5([cards[k[0]], cards[k[1]], cards[k[2]], cards[k[3]], cards[k[4]]], mode);
    if (sc > best) best = sc;
  }
  return best;
}
function handName(score, mode){
  const cat = Math.floor(score / 759375);
  if (cat === 8) {
    const high = Math.floor(score / 50625) % 15;
    return high === 14 ? '皇家同花顺' : '同花顺';
  }
  return CAT_NAMES[mode][cat] || '';
}

/* ============ 房间与游戏状态 ============ */
const SB = 10, BB = 20, START_STACK = 1000;
const rooms = new Map(); // code -> room

function newRoomCode(){
  const chars = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  for (let tries = 0; tries < 50; tries++) {
    let c = '';
    for (let i = 0; i < 4; i++) c += chars[Math.floor(Math.random() * chars.length)];
    if (!rooms.has(c)) return c;
  }
  return 'R' + Date.now().toString(36).toUpperCase().slice(-4);
}

function makeSeat(name, idx){
  return {
    name, idx,
    ws: null,
    stack: START_STACK,
    hole: [],
    bet: 0, committed: 0,
    folded: false, allIn: false, hasActed: false,
    out: false, waiting: false,
    revealed: false,
    wonThisHand: false, wonTotal: 0,
    score: 0, handName: '',
  };
}

function newRoom(mode, maxRounds){
  const room = {
    code: newRoomCode(),
    mode: mode === 'short' ? 'short' : 'standard',
    maxRounds: Math.max(0, parseInt(maxRounds, 10) || 0), // 0 = 不限轮数
    roundSize: 0,          // 一轮 = 开赛时在座玩家各当一次小盲的手数
    sbSeat: -1, bbSeat: -1,
    riverLock: false,      // 最后一手河牌圈锁定加注
    riverRaised: false,
    hostSeat: -1,
    players: [],          // 按座位顺序
    deck: [],
    board: [],
    currentBet: 0, minRaise: BB,
    dealer: 0,
    actor: -1,
    stage: 'idle',
    state: 'idle',        // idle / playing / over
    handNo: 0,
    handRunning: false,
    gameOver: false,
    log: [],
    chat: [],
    pending: null,        // {seat, finish, timer}
    autoTimer: null,
    emptySince: 0,
    token: 0,             // 手牌代次，作废旧定时器
  };
  rooms.set(room.code, room);
  return room;
}

function activeDeck(mode){
  const cards = [];
  const minR = mode === 'short' ? 6 : 2;
  for (let s = 0; s < 4; s++) for (let r = minR; r <= 14; r++) cards.push({ r, s });
  return cards;
}

function totalCommitted(room){
  let s = 0;
  for (const p of room.players) s += p.committed;
  return s;
}
function addLog(room, text){
  room.log.push(text);
  if (room.log.length > 300) room.log.shift();
}
function seatByWs(room, ws){
  return room.players.find(p => p.ws === ws) || null;
}
function connectedCount(room){
  return room.players.filter(p => p.ws).length;
}
function nextConnectedIdx(room, from){
  const n = room.players.length;
  for (let k = 0; k < n; k++) {
    const i = (from + 1 + k) % n;
    if (room.players[i].ws) return i;
  }
  return -1;
}

/* ============ 消息广播（个性化：只发自己的底牌） ============ */
function publicPlayer(room, p, seat){
  return {
    seat: p.idx,
    name: p.name,
    stack: p.stack,
    bet: p.bet,
    committed: p.committed,
    folded: p.folded,
    allIn: p.allIn,
    out: p.out,
    connected: !!p.ws,
    waiting: p.waiting,
    isHost: room.hostSeat === p.idx,
    revealed: p.revealed,
    hole: (seat === p.idx || p.revealed) ? p.hole.map(c => [c.r, c.s]) : null,
    handName: p.handName,
    wonTotal: p.wonTotal,
    wonThisHand: p.wonThisHand,
    dealer: room.dealer === p.idx && !p.out,
  };
}

function stateFor(room, seat){
  const me = room.players[seat];
  return {
    t: 'state',
    room: room.code,
    mode: room.mode,
    stage: room.stage,
    state: room.state,
    handNo: room.handNo,
    gameOver: room.gameOver,
    you: seat,
    actor: room.actor,
    currentBet: room.currentBet,
    minRaise: room.minRaise,
    maxRounds: room.maxRounds,
    roundSize: room.roundSize,
    totalHands: room.maxRounds > 0 ? room.maxRounds * Math.max(1, room.roundSize) : 0,
    sbSeat: room.sbSeat,
    bbSeat: room.bbSeat,
    riverLock: room.riverLock,
    riverLocked: room.riverLock && room.riverRaised,
    turnEndsAt: room.pending ? room.pending.startedAt + TURN_MS : 0,
    pot: totalCommitted(room),
    board: room.board.map(c => [c.r, c.s]),
    myTurn: !!(me && room.state === 'playing' && room.actor === seat && !room.handEnded),
    log: room.log.slice(-60),
    players: room.players.map(p => publicPlayer(room, p, seat)),
  };
}

function broadcast(room, extra){
  for (const p of room.players) {
    if (p.ws && p.ws.readyState === 1) {
      const msg = Object.assign({}, stateFor(room, p.idx), extra || {});
      safeSend(p.ws, msg);
    }
  }
}
function safeSend(ws, obj){
  try { ws.send(JSON.stringify(obj)); } catch (e) { /* ignore */ }
}
function sendNotice(room, text, exceptSeat = -1){
  for (const p of room.players) {
    if (p.ws && p.idx !== exceptSeat) safeSend(p.ws, { t: 'notice', text });
  }
}

/* ============ 下注逻辑 ============ */
function postBlind(room, p, amt, label){
  const a = Math.min(amt, p.stack);
  p.stack -= a;
  p.bet = a;
  p.committed = a;
  if (p.stack === 0) p.allIn = true;
  addLog(room, `${p.name} ${label} ${a}`);
}
function collectBets(room){
  for (const p of room.players) { p.bet = 0; p.hasActed = false; }
  room.currentBet = 0;
  room.minRaise = BB;
}
function findNextNeedingAction(room, start){
  const n = room.players.length;
  for (let k = 0; k < n; k++) {
    const i = (start + k) % n;
    const p = room.players[i];
    if (p.out || p.folded || p.allIn || p.stack <= 0) continue;
    if (!p.hasActed || p.bet < room.currentBet) return i;
  }
  return -1;
}
function applyAction(room, p, act){
  room.actor = -1; // 行动后立刻清除，避免旧状态让客户端误以为还在等他
  const toCall = Math.min(room.currentBet - p.bet, p.stack);
  if (act.type === 'fold') {
    p.folded = true; p.hasActed = true;
    addLog(room, `${p.name} 弃牌`);
  } else if (act.type === 'check') {
    p.hasActed = true;
    addLog(room, `${p.name} 过牌`);
  } else if (act.type === 'call') {
    if (toCall <= 0) { p.hasActed = true; addLog(room, `${p.name} 过牌`); }
    else {
      p.stack -= toCall; p.bet += toCall; p.committed += toCall;
      if (p.stack === 0) p.allIn = true;
      p.hasActed = true;
      addLog(room, p.allIn ? `${p.name} 全下跟注 ${toCall}` : `${p.name} 跟注 ${toCall}`);
    }
  } else if (act.type === 'raise') {
    // 最后一手河牌圈：一旦有人加注，禁止再反加，只能跟注或弃牌
    if (room.riverLock && room.riverRaised) {
      applyAction(room, p, { type: 'call' });
      return;
    }
    let raiseTo = Math.min(Math.round(+act.amount || 0), p.bet + p.stack);
    if (raiseTo <= room.currentBet) {
      applyAction(room, p, { type: 'call' });
      return;
    }
    const prevBet = room.currentBet;
    const add = raiseTo - p.bet;
    const inc = raiseTo - prevBet;
    p.stack -= add; p.bet = raiseTo; p.committed += add;
    if (p.stack === 0) p.allIn = true;
    if (inc >= room.minRaise) room.minRaise = inc;
    room.currentBet = raiseTo;
    if (room.riverLock) room.riverRaised = true;
    for (const q of room.players) {
      if (q !== p && !q.folded && !q.out) q.hasActed = false;
    }
    p.hasActed = true;
    if (p.allIn) addLog(room, `${p.name} 全下 ${raiseTo}`);
    else if (prevBet === 0) addLog(room, `${p.name} 下注 ${raiseTo}`);
    else addLog(room, `${p.name} 加注到 ${raiseTo}`);
  }
}
function autoAct(room, p){
  const toCall = Math.min(room.currentBet - p.bet, p.stack);
  return toCall > 0 ? { type: 'fold' } : { type: 'check' };
}

/* ============ 等待某玩家行动（含超时/掉线托管/状态重播） ============ */
function waitForAction(room, seat, token){
  return new Promise(resolve => {
    const p = room.players[seat];
    const pending = { seat, resolve, timer: null, rebcast: null, startedAt: Date.now() };
    pending.finish = act => {
      if (room.pending !== pending) return;
      clearTimeout(pending.timer);
      clearInterval(pending.rebcast);
      room.pending = null;
      resolve(act);
    };
    pending.timer = setTimeout(() => {
      if (room.pending !== pending || room.token !== token) return;
      addLog(room, `${p.name} 超时，自动${Math.min(room.currentBet - p.bet, p.stack) > 0 ? '弃牌' : '过牌'}`);
      pending.finish(autoAct(room, p));
    }, TURN_MS);
    // 每隔几秒重播一次状态：防止客户端漏收“轮到你”的广播（如手机锁屏、消息丢失）
    pending.rebcast = setInterval(() => {
      if (room.pending !== pending || room.token !== token) { clearInterval(pending.rebcast); return; }
      broadcast(room);
    }, 5000);
    room.pending = pending;
  });
}
function settlePending(room, seat, act){
  const pd = room.pending;
  if (pd && pd.seat === seat) {
    const a = (act && typeof act.type === 'string') ? act : autoAct(room, room.players[seat]);
    pd.finish(a);
  }
}

/* ============ 一手牌流程 ============ */
function canBet(room){
  return room.players.filter(p => !p.out && !p.folded && !p.allIn && p.stack > 0).length >= 2;
}
function alivePlayers(room){
  return room.players.filter(p => !p.out && !p.folded);
}

async function startHand(room){
  if (room.handRunning || room.players.length < 2) return;
  const token = ++room.token;
  room.handRunning = true;
  room.handEnded = false;
  room.autoTimer && clearTimeout(room.autoTimer);
  room.autoTimer = null;
  room.pending && room.pending.finish && room.pending.finish(autoAct(room, room.players[room.pending.seat]));
  room.board = [];
  room.actor = -1;
  room.stage = 'preflop';
  room.state = 'playing';
  room.gameOver = false;

  for (const p of room.players) {
    if (p.stack <= 0) p.out = true;
    p.hole = [];
    p.bet = 0; p.committed = 0;
    p.folded = p.out || p.waiting;
    p.allIn = false;
    p.hasActed = false;
    p.revealed = false;
    p.wonThisHand = false;
    p.wonTotal = 0;
    p.score = 0;
    p.handName = '';
  }
  const seated = room.players.filter(p => !p.out && !p.waiting);
  if (seated.length < 2) {
    room.handRunning = false;
    room.state = 'over';
    addLog(room, '能玩的玩家不足 2 人，等待大家就座…');
    broadcast(room);
    return;
  }

  room.handNo++;
  if (room.handNo === 1) room.roundSize = seated.length; // 一轮 = 开赛时在座玩家各当一次小盲
  room.riverLock = false;
  room.riverRaised = false;
  const totalHands = room.maxRounds > 0 ? room.maxRounds * Math.max(1, room.roundSize) : 0;
  const isLastHand = totalHands > 0 && room.handNo >= totalHands;
  let d = room.dealer;
  for (let k = 0; k < room.players.length; k++) {
    d = (d + 1) % room.players.length;
    const p = room.players[d];
    if (!p.out && !p.waiting) break;
  }
  room.dealer = d;

  room.deck = activeDeck(room.mode);
  for (let i = room.deck.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const t = room.deck[i]; room.deck[i] = room.deck[j]; room.deck[j] = t;
  }
  for (let k = 0; k < 2; k++) {
    for (const p of seated) p.hole.push(room.deck.pop());
  }

  const n = room.players.length;
  let sbIdx, bbIdx;
  if (seated.length === 2) {
    sbIdx = room.dealer;
    bbIdx = (room.dealer + 1) % n;
    while (room.players[bbIdx].out || room.players[bbIdx].waiting) bbIdx = (bbIdx + 1) % n;
  } else {
    sbIdx = (room.dealer + 1) % n;
    while (room.players[sbIdx].out || room.players[sbIdx].waiting) sbIdx = (sbIdx + 1) % n;
    bbIdx = (sbIdx + 1) % n;
    while (room.players[bbIdx].out || room.players[bbIdx].waiting) bbIdx = (bbIdx + 1) % n;
  }
  addLog(room, `—— 第 ${room.handNo} 手 ——`);
  postBlind(room, room.players[sbIdx], SB, '小盲');
  postBlind(room, room.players[bbIdx], BB, '大盲');
  room.sbSeat = sbIdx;
  room.bbSeat = bbIdx;
  room.currentBet = Math.max(...room.players.map(p => p.bet));
  room.minRaise = BB;

  broadcast(room, { notice: `第 ${room.handNo} 手开始` });

  const firstPre = seated.length === 2 ? room.dealer
    : ((bbIdx + 1) % n === room.dealer ? room.dealer : (bbIdx + 1) % n);
  await bettingLoop(room, firstPre, token);
  if (room.token !== token || room.handEnded) { room.handRunning = false; return; }

  const streets = [['flop', 3], ['turn', 1], ['river', 1]];
  const STAGE_NAMES = { flop: '翻牌', turn: '转牌', river: '河牌' };
  for (const [st, cnt] of streets) {
    collectBets(room);
    room.stage = st;
    if (st === 'river' && isLastHand) {
      room.riverLock = true;
      room.riverRaised = false;
      addLog(room, '🏁 最后一手河牌圈：加注锁定——有人加注后其余人只能跟注或弃牌，跟注闭合立即摊牌');
    }
    for (let i = 0; i < cnt; i++) room.board.push(room.deck.pop());
    const RANK_LABEL = { 2:'2',3:'3',4:'4',5:'5',6:'6',7:'7',8:'8',9:'9',10:'10',11:'J',12:'Q',13:'K',14:'A' };
    const SUITS = ['♠','♥','♦','♣'];
    addLog(room, `${STAGE_NAMES[st]}：${room.board.map(c => RANK_LABEL[c.r] + SUITS[c.s]).join(' ')}`);
    broadcast(room);
    await sleep(700);
    if (room.token !== token || room.handEnded) { room.handRunning = false; return; }
    if (canBet(room)) {
      await bettingLoop(room, (room.dealer + 1) % room.players.length, token);
      if (room.token !== token || room.handEnded) { room.handRunning = false; return; }
    }
  }
  await runShowdown(room, token);
  room.handRunning = false;
}

function sleep(ms){ return new Promise(r => setTimeout(r, ms)); }

async function bettingLoop(room, startCursor, token){
  let cursor = startCursor;
  while (true) {
    if (room.token !== token) return;
    const alive = alivePlayers(room);
    if (alive.length <= 1) { winByFold(room, alive[0]); return; }

    const idx = findNextNeedingAction(room, cursor);
    if (idx === -1) return;
    cursor = (idx + 1) % room.players.length;
    room.actor = idx;
    const p = room.players[idx];

    if (!p.ws) {
      // 掉线托管
      addLog(room, `${p.name} 掉线，自动${Math.min(room.currentBet - p.bet, p.stack) > 0 ? '弃牌' : '过牌'}`);
      applyAction(room, p, autoAct(room, p));
      broadcast(room);
      await sleep(300);
      continue;
    }

    // 先创建等待（同步设置 pending，让广播带上倒计时），再广播
    const actPromise = waitForAction(room, idx, token);
    broadcast(room);
    const act = await actPromise;
    if (room.token !== token) return;
    applyAction(room, p, act);
    broadcast(room);
    await sleep(250);
    if (room.token !== token) return;
  }
}

function winByFold(room, p){
  if (!p) { finishHand(room); return; }
  const pot = totalCommitted(room);
  p.stack += pot;
  p.wonTotal = pot;
  p.wonThisHand = true;
  addLog(room, `🏆 ${p.name} 赢得底池 ${pot}（其他人弃牌）`);
  finishHand(room);
}

async function runShowdown(room, token){
  room.stage = 'showdown';
  room.actor = -1;
  for (const p of room.players) {
    if (!p.out && !p.folded && !p.waiting) {
      p.revealed = true;
      p.score = bestHand(p.hole.concat(room.board), room.mode);
      p.handName = handName(p.score, room.mode);
      addLog(room, `${p.name} 亮牌：${p.hole.map(c => c.r + c.s).join(' ')} → ${p.handName}`);
    }
  }
  broadcast(room);
  await sleep(1200);
  if (room.token !== token) return;
  distributeShowdown(room);
  finishHand(room);
}

function distributeShowdown(room){
  const alive = room.players.filter(p => !p.out && !p.folded && !p.waiting);
  const involved = room.players.filter(p => !p.out && p.committed > 0);
  const levels = [...new Set(alive.map(p => p.committed))].sort((a, b) => a - b);
  let prev = 0;
  let potNo = 0;
  for (const lv of levels) {
    let amount = 0;
    for (const p of involved) {
      amount += Math.max(0, Math.min(p.committed, lv) - Math.min(p.committed, prev));
    }
    prev = lv;
    if (amount <= 0) continue;
    const eligible = alive.filter(p => p.committed >= lv);
    if (!eligible.length) continue;
    potNo++;
    if (eligible.length === 1) {
      const w = eligible[0];
      w.stack += amount;
      w.wonTotal += amount;
      addLog(room, `${w.name} 收回未被跟注的 ${amount}`);
      continue;
    }
    const best = Math.max(...eligible.map(p => p.score));
    const winners = eligible.filter(p => p.score === best);
    const share = Math.floor(amount / winners.length);
    let rem = amount - share * winners.length;
    const label = potNo === 1 ? '底池' : `边池${potNo - 1}`;
    addLog(room, `🏆 ${label} ${amount} → ${winners.map(w => w.name).join('、')}（${handName(best, room.mode)}）`);
    for (const w of winners) {
      const gain = share + (rem > 0 ? 1 : 0);
      if (rem > 0) rem--;
      w.stack += gain;
      w.wonTotal += gain;
      w.wonThisHand = true;
    }
  }
}

function finishHand(room){
  room.actor = -1;
  room.currentBet = 0;
  room.handEnded = true;
  for (const p of room.players) {
    p.bet = 0;
    p.hasActed = false;
    if (p.stack <= 0) p.out = true;
  }
  for (const p of room.players) p.waiting = false; // 中途加入者下一手开始生效

  const playersWithChips = room.players.filter(p => !p.out);
  if (playersWithChips.length < 2) {
    room.state = 'over';
    room.gameOver = true;
    const top = room.players.slice().sort((a, b) => b.stack - a.stack)[0];
    addLog(room, top ? `游戏结束！筹码最多的是 ${top.name}（${top.stack}）` : '游戏结束');
    broadcast(room);
    return;
  }
  // 打满最大轮数：比赛结束，按记分牌结算
  const totalHands = room.maxRounds > 0 ? room.maxRounds * Math.max(1, room.roundSize) : 0;
  if (totalHands > 0 && room.handNo >= totalHands) {
    room.state = 'over';
    room.gameOver = true;
    const rank = room.players.slice().sort((a, b) => b.stack - a.stack);
    addLog(room, `🏁 比赛打满 ${room.maxRounds} 轮（${totalHands} 手），最终记分牌：` +
      rank.map((p, i) => `${i + 1}.${p.name} ${p.stack}`).join('  '));
    broadcast(room);
    return;
  }
  room.state = 'over';
  broadcast(room);
  // 自动开始下一手
  room.autoTimer = setTimeout(() => {
    room.autoTimer = null;
    startHand(room);
  }, AUTONEXT_MS);
}

function restartGame(room){
  room.token++;
  room.autoTimer && clearTimeout(room.autoTimer);
  room.pending && room.pending.timer && clearTimeout(room.pending.timer);
  room.pending = null;
  for (const p of room.players) {
    p.stack = START_STACK;
    p.out = false;
    p.waiting = false;
    p.folded = false;
    p.hole = [];
    p.bet = 0; p.committed = 0;
    p.revealed = false;
    p.wonThisHand = false; p.wonTotal = 0;
    p.score = 0; p.handName = '';
  }
  room.board = [];
  room.stage = 'idle';
  room.state = 'idle';
  room.handNo = 0;
  room.roundSize = 0;
  room.riverLock = false;
  room.riverRaised = false;
  room.sbSeat = -1;
  room.bbSeat = -1;
  room.gameOver = false;
  room.log = [];
  addLog(room, `新一局开始！每人 ${START_STACK} 筹码，盲注 ${SB}/${BB}`);
  broadcast(room);
  startHand(room);
}

/* ============ 连接处理 ============ */
function cleanName(s){
  return String(s || '').replace(/\s+/g, ' ').trim().slice(0, 12) || '玩家';
}
function joinRoom(ws, room, name){
  name = cleanName(name);
  // 重连：同名且掉线的座位直接接管
  const back = room.players.find(p => p.name === name && !p.ws);
  if (back) {
    back.ws = ws;
    ws.seat = back.idx;
    ws.roomCode = room.code;
    addLog(room, `${name} 重新连接`);
    safeSend(ws, { t: 'welcome', room: room.code, seat: back.idx, mode: room.mode });
    broadcast(room);
    return;
  }
  if (room.players.length >= MAX_PLAYERS) {
    safeSend(ws, { t: 'error', text: '房间已满（最多 6 人）' });
    return;
  }
  const idx = room.players.length;
  const p = makeSeat(name, idx);
  p.ws = ws;
  if (room.hostSeat === -1) room.hostSeat = idx;
  // 手牌进行中加入：下一手生效
  if (room.state === 'playing') {
    p.waiting = true;
    p.folded = true;
    p.hasActed = true;
    addLog(room, `${name} 加入房间，下一手入座`);
  } else {
    addLog(room, `${name} 加入房间`);
  }
  room.players.push(p);
  ws.seat = idx;
  ws.roomCode = room.code;
  safeSend(ws, { t: 'welcome', room: room.code, seat: idx, mode: room.mode });
  broadcast(room);
}

const wss = new WebSocketServer({ noServer: true });

wss.on('connection', (ws, req) => {
  ws.on('message', raw => {
    let m;
    try { m = JSON.parse(raw.toString()); } catch (e) { return; }
    if (!m || typeof m.t !== 'string') return;

    // 未入座的指令：创建 / 加入
    if (m.t === 'create') {
      const room = newRoom(m.mode, m.maxRounds);
      joinRoom(ws, room, m.name);
      return;
    }
    if (m.t === 'join') {
      const code = String(m.room || '').trim().toUpperCase();
      const room = rooms.get(code);
      if (!room) { safeSend(ws, { t: 'error', text: '房间不存在，请核对房间码' }); return; }
      joinRoom(ws, room, m.name);
      return;
    }

    const room = rooms.get(ws.roomCode);
    if (!room) return;
    const seat = ws.seat;
    if (seat === undefined || !room.players[seat]) return;

    switch (m.t) {
      case 'start': {
        if (room.state !== 'playing' && !room.handRunning) startHand(room);
        break;
      }
      case 'next': {
        if (room.state === 'over' && !room.handRunning) {
          room.autoTimer && clearTimeout(room.autoTimer);
          room.autoTimer = null;
          startHand(room);
        }
        break;
      }
      case 'restart': {
        if (room.hostSeat === seat && !room.handRunning) restartGame(room);
        break;
      }
      case 'setMode': {
        if (room.hostSeat === seat && !room.handRunning) {
          room.mode = m.mode === 'short' ? 'short' : 'standard';
          addLog(room, `牌型模式切换为 ${room.mode === 'short' ? '短牌 36 张' : '标准 52 张'}`);
          broadcast(room);
        }
        break;
      }
      case 'setConfig': {
        if (room.hostSeat === seat && !room.handRunning) {
          const n = Math.max(0, Math.min(99, parseInt(m.maxRounds, 10) || 0));
          room.maxRounds = n;
          const est = n > 0 ? `（约 ${n * Math.max(1, room.roundSize || room.players.length)} 手）` : '';
          addLog(room, `房主设置：${n > 0 ? `比赛打 ${n} 轮${est}后结算` : '不限轮数'}`);
          broadcast(room);
        }
        break;
      }
      case 'act': {
        if (room.pending && room.pending.seat === seat) {
          settlePending(room, seat, m.act);
        }
        break;
      }
      case 'chat': {
        const text = String(m.text || '').slice(0, 200).trim();
        if (!text) break;
        const p = room.players[seat];
        const entry = { from: p.name, text, ts: Date.now() };
        room.chat.push(entry);
        if (room.chat.length > 100) room.chat.shift();
        for (const q of room.players) {
          if (q.ws) safeSend(q.ws, { t: 'chat', ...entry });
        }
        break;
      }
      case 'leave': {
        ws.close();
        break;
      }
    }
  });

  ws.on('error', () => {
    try { ws.close(); } catch (e) { /* ignore */ }
  });

  ws.on('close', () => {
    const room = rooms.get(ws.roomCode);
    if (!room) return;
    const p = room.players.find(x => x.ws === ws);
    if (!p) return;
    p.ws = null;
    p.revealed = false;
    addLog(room, `${p.name} 离开了`);
    // 转移房主
    if (room.hostSeat === p.idx) {
      const next = nextConnectedIdx(room, p.idx);
      room.hostSeat = next === -1 ? p.idx : next;
    }
    // 正在等他行动 → 立即托管
    if (room.pending && room.pending.seat === p.idx) {
      addLog(room, `${p.name} 掉线，自动${Math.min(room.currentBet - p.bet, p.stack) > 0 ? '弃牌' : '过牌'}`);
      room.pending.finish(autoAct(room, p));
    }
    broadcast(room);
    if (connectedCount(room) === 0) {
      room.emptySince = Date.now();
    }
  });
});

// 定期清理空房间（10 分钟无人）
setInterval(() => {
  const now = Date.now();
  for (const [code, room] of rooms) {
    if (connectedCount(room) === 0 && room.emptySince && now - room.emptySince > 10 * 60 * 1000) {
      room.token++;
      rooms.delete(code);
      console.log(`房间 ${code} 已清理`);
    }
    if (connectedCount(room) > 0) room.emptySince = 0;
  }
}, 60000);

/* ============ 静态文件（实时读取，改页面立即生效） ============ */
const server = http.createServer((req, res) => {
  if (req.url === '/' || req.url === '/online') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(fs.readFileSync(path.join(__dirname, 'online.html')));
  } else if (req.url === '/single') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(fs.readFileSync(path.join(__dirname, 'index.html')));
  } else if (req.url === '/healthz') {
    res.writeHead(200); res.end('ok');
  } else {
    res.writeHead(404); res.end('Not Found');
  }
});

server.on('upgrade', (req, socket, head) => {
  wss.handleUpgrade(req, socket, head, ws => {
    wss.emit('connection', ws, req);
  });
});

server.listen(PORT, () => {
  const nets = os.networkInterfaces();
  const ips = [];
  for (const name of Object.keys(nets)) {
    for (const net of nets[name] || []) {
      if (net.family === 'IPv4' && !net.internal) ips.push(net.address);
    }
  }
  console.log('德扑联机服务器已启动，端口 ' + PORT);
  console.log('本机访问:  http://localhost:' + PORT);
  ips.forEach(ip => console.log('局域网访问: http://' + ip + ':' + PORT));
});
