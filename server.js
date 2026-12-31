/* 德州扑克联机服务器
 * 用法: node server.js  [端口，默认 8090]
 * 浏览器打开 http://<本机IP>:8090 即可加入
 */
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');

const PORT = parseInt(process.env.PORT, 10) || parseInt(process.argv[2], 10) || 8090;
const TURN_MS = 30000;       // 每回合行动限时 30 秒（超时不跟：有注弃牌、无注过牌）
const AUTONEXT_MS = 7000;    // 一手结束后自动开始下一手的等待
const MAX_PLAYERS = 6;

/* ============ 账号系统：users.json 持久化 + scrypt 加盐哈希 ============ */
const dataDir = process.env.POKER_DATA_DIR || __dirname;
fs.mkdirSync(dataDir,{recursive:true});
const DATA_FILE = path.join(dataDir, 'users.json');
let store = { inviteCode: process.env.INVITE_CODE || '', users: [] };
if (fs.existsSync(DATA_FILE)) store = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
function writeData(file, data) {
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data), { mode: 0o600 });
  fs.renameSync(tmp,file);
}
const usersById = new Map(store.users.map(u => [u.id, u]));
// 一次性迁移：老账号补 account 字段（等于注册时的名字）
let _migrated = false;
for (const u of store.users) { if (!u.account) { u.account = u.name; _migrated = true; } }
const jade=require('./jade');
if (jade.grantJade(store)) {
  // Fail startup if the one-time grant cannot be persisted.
  writeData(DATA_FILE,store);
  console.log('碧落剑心已发放，账号数',store.users.length,'到期时间',new Date(store.jadeUntil).toISOString());
} else if (_migrated) saveUsers();
function saveUsers(){
  try { writeData(DATA_FILE,store); }
  catch (e) { console.error('保存 users.json 失败:', e.message); }
}
/* ============ 会话持久化：服务器重启后 token 依然有效（自动登录） ============ */
const SESSIONS_FILE = path.join(dataDir, 'sessions.json');
let sessions = new Map(); // token -> userId
try {
  const saved = JSON.parse(fs.readFileSync(SESSIONS_FILE, 'utf8'));
  for (const [k, v] of Object.entries(saved)) sessions.set(k, v);
} catch (e) { /* 首次运行 */ }
const emoteState = new Map(); // userId -> 投掷频率状态

/* ============ 更新公告：每个玩家关闭一次后不再弹出 ============ */
const ANNOUNCE_FILE = path.join(dataDir, 'announcement.json');
let announcement = { id: 'v1229', title: '🎉 更新公告', text: '新版本上线啦：\n· 账号系统（头像/头像框/称号/战绩）\n· 积分改版：初始 5000，盲注 10/20，单注上限 500（房主可调）\n· 快捷下注一步直达，扔 🌹🥚🍅 互动 \n· 横屏全屏模式，手机体验优化\n\n祝牌运愉快 ♠' };
try { announcement = JSON.parse(fs.readFileSync(ANNOUNCE_FILE, 'utf8')); } catch (e) {
  try { fs.writeFileSync(ANNOUNCE_FILE, JSON.stringify(announcement, null, 2)); } catch (e2) {}
}
function annFor(u){
  return (announcement.id && u.seenAnnounce !== announcement.id)
    ? { id: announcement.id, title: announcement.title || '公告', text: announcement.text || '' } : null;
}
function saveSessions(){
  try {
    // 上限 800 条：超出时丢弃最早的会话
    while (sessions.size > 800) sessions.delete(sessions.keys().next().value);
    writeData(SESSIONS_FILE,Object.fromEntries(sessions));
  } catch (e) { console.error('保存 sessions.json 失败:', e.message); }
}
function hashPassword(pw, salt){ return crypto.scryptSync(String(pw), salt, 32).toString('hex'); }
function newToken(){ return crypto.randomBytes(24).toString('hex'); }
function findUserByName(name){ return store.users.find(u => u.name === name); }
function findUserByAccount(acc){ return store.users.find(u => u.account === acc); }
function checkPassword(u, pw){
  const h = Buffer.from(hashPassword(pw, u.salt), 'hex');
  const s = Buffer.from(u.passHash, 'hex');
  return h.length === s.length && crypto.timingSafeEqual(h, s);
}
const NAME_RE = /^[一-龥A-Za-z0-9_]{2,12}$/;   // 昵称
const ACC_RE = /^[A-Za-z0-9_]{4,16}$/;         // 登录账号（独立于昵称，永不变）
const AVATAR_RE = /^data:image\/(png|jpe?g|webp);base64,[A-Za-z0-9+/=]+$/;

/* ---- 头像框 / 称号：按战绩解锁（服务端权威校验） ---- */
/* ===== 等级系统：经验值 = 手数 + 胜场×5，升级解锁装扮 ===== */
const XP_LEVELS = [0, 100, 300, 600, 1200, 2000, 4000, 8000]; // Lv.1~Lv.8 所需经验
function levelOf(stats){
  const xp = (stats.hands || 0) + (stats.wins || 0) * 5;
  let lv = 1;
  for (let i = XP_LEVELS.length - 1; i >= 0; i--) if (xp >= XP_LEVELS[i]) { lv = i + 1; break; }
  return lv;
}
const FRAMES = {
  none:    { name: '无框',       lv: 1 },
  copper:  { name: '熔岩之心',       lv: 2 },
  silver:  { name: '极地冰晶',       lv: 3 },
  gold:    { name: '日耀之翼',       lv: 5 },
  royal:   { name: '紫电星轨',     lv: 6 },
  supreme: { name: '赤金王冠', wins: 100 },   // 特殊成就：胜场 100
};
const TITLES = {
  '':       { name: '无称号',   lv: 1 },
  新人:     { name: '新人',     lv: 1 },
  常客:     { name: '牌桌常客', lv: 3 },
  神算子:   { name: '神算子',   lv: 4 },
  大赢家:   { name: '大赢家',   lv: 5 },
  赌神:     { name: '赌神',     lv: 7 },
  至尊赌神: { name: '至尊赌神', wins: 100 },     // 特殊成就：胜场 100
};
function unlockedKeys(defs, stats){
  const lv = levelOf(stats || { hands: 0, wins: 0 });
  const s = stats || { hands: 0, wins: 0 };
  return Object.keys(defs).filter(k => {
    const d = defs[k];
    if (d.wins !== undefined) return (s.wins || 0) >= d.wins;  // 成就型（胜场）
    return lv >= d.lv;                                          // 等级型
  });
}
function publicUser(u){
  const now=Date.now();
  const frames=unlockedKeys(FRAMES,u.stats);
  if(jade.eligible(store,u,now)) frames.push('jade');
  const s = u.stats || { hands: 0, wins: 0 };
  const xp = (s.hands || 0) + (s.wins || 0) * 5;
  const lv = levelOf(s);
  const nextAt = XP_LEVELS.find(t => t > xp) || null;
  return {
    id: u.id, name: u.name, avatar: u.avatar || '', bio: u.bio || '',
    frame: jade.currentFrame(store,u,now), title: u.title || '',
    stats: s, level: lv, xp, nextLevelXp: nextAt,
    unlockedFrames: frames,
    jadeUntil: frames.includes('jade') ? store.jadeUntil : null,
    unlockedTitles: unlockedKeys(TITLES, u.stats),
  };
}

/* ============ 牌型评估（与客户端同一套规则） ============ */
const CAT_NAMES = {
  standard: ['高牌', '一对', '两对', '三条', '顺子', '同花', '葫芦', '四条', '同花顺'],
  short:    ['高牌', '一对', '两对', '三条', '顺子', '葫芦', '同花', '四条', '同花顺'], // 自定义规则：顺子 > 三条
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

  const V = shortDeck ? { trips: 3, straight: 4, flush: 6, fh: 5 } // 自定义规则：顺子 > 三条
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
const SB = 10, BB = 20, START_STACK = 5000, MIN_BET = 10;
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
    userId: null,
    avatar: '', frame: 'none', title: '',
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
    maxBet: 500,           // 每手单注上限（0 = 不限，房主可调）
    turnMs: TURN_MS,       // 每步行动限时（房主可调）
    hostSeat: -1,
    players: [],          // 按座位顺序
    deck: [],
    board: [],
    currentBet: 0, minRaise: MIN_BET,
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
  const uu = usersById.get(p.userId);
  return {
    seat: p.idx,
    name: p.name,
    stats: uu ? uu.stats : { hands: 0, wins: 0 },
    level: uu ? levelOf(uu.stats) : 1,
    avatar: p.avatar || '',
    frame: uu ? jade.currentFrame(store,uu) : 'none',
    title: p.title || '',
    stack: p.stack,
    bet: p.bet,
    committed: p.committed,
    folded: p.folded,
    allIn: p.allIn,
    out: p.out,
    connected: !!p.ws || !!p.bot, bot: !!p.bot,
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
    t: 'state', practice: !!room.practice,
    room: room.code,
    mode: room.mode,
    stage: room.stage,
    state: room.state,
    raised100: room.state === 'playing' && !!room.raised100,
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
    raiseLocked: !!me && (me.hasActed || (room.maxBet > 0 && room.currentBet + MIN_BET > room.maxBet)),
    turnEndsAt: room.pending ? room.pending.startedAt + (room.turnMs || TURN_MS) : 0,
    maxBet: room.maxBet,
    minBet: MIN_BET,
    turnMs: room.turnMs || TURN_MS,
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

/* ============ 下注逻辑（记分制：允许负分、永不淘汰、无全下/边池） ============ */
function postBlind(room, p, amt, label){
  p.stack -= amt;        // 分数不足也照扣（记负分）
  p.bet = amt;
  p.committed = amt;
  addLog(room, `${p.name} ${label} ${amt}`);
}
function collectBets(room){
  for (const p of room.players) { p.bet = 0; p.hasActed = false; }
  room.currentBet = 0;
  room.minRaise = MIN_BET;
}
function findNextNeedingAction(room, start){
  const n = room.players.length;
  for (let k = 0; k < n; k++) {
    const i = (start + k) % n;
    const p = room.players[i];
    if (p.out || p.folded) continue;
    // 已行动者只在需要补齐差额时再次行动，加注不重置其他人的行动记录。
    if (!p.hasActed || p.bet < room.currentBet) return i;
  }
  return -1;
}
function legalRaise(room, p, amount){
  return !p.hasActed && Number.isInteger(amount)
    && amount >= room.currentBet + MIN_BET && amount <= (room.maxBet || 1000000000);
}
function applyAction(room, p, act){
  if (act.type==='raise' && !legalRaise(room,p,act.amount)) return;
  room.actor = -1; // 行动后立刻清除，避免旧状态让客户端误以为还在等他
  const toCall = room.currentBet - p.bet; // 记分制：分数不够也照跟（记负分）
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
      p.hasActed = true;
      addLog(room, `${p.name} 跟注 ${toCall}${p.stack < 0 ? '（欠分）' : ''}`);
    }
  } else if (act.type === 'raise') {
    const raiseTo = act.amount;
    const prevBet = room.currentBet;
    const add = raiseTo - p.bet;
    p.stack -= add; p.bet = raiseTo; p.committed += add;
    room.currentBet = raiseTo;
    if (raiseTo >= 100) room.raised100 = true;
    room.minRaise = MIN_BET;
    p.hasActed = true;
    if (prevBet === 0) addLog(room, `${p.name} 下注 ${raiseTo}${p.stack < 0 ? '（欠分）' : ''}`);
    else addLog(room, `${p.name} 加注到 ${raiseTo}${p.stack < 0 ? '（欠分）' : ''}`);
  }
}
function autoAct(room, p){
  const toCall = room.currentBet - p.bet;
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
      addLog(room, `${p.name} 超时，自动${room.currentBet - p.bet > 0 ? "弃牌" : "过牌"}`);
      pending.finish(autoAct(room, p));
    }, room.turnMs || TURN_MS);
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
    if (!['call','check','raise','fold'].includes(a.type)) return;
    if (a.type === 'check' && room.players[seat].bet < room.currentBet) return;
    if (a.type === 'raise' && !legalRaise(room,room.players[seat],a.amount)) {
      safeSend(room.players[seat].ws,{t:'notice',text:room.players[seat].hasActed?'你本轮已行动，只能跟注或弃牌':'请检查本轮下注总额'});
      return;
    }
    pd.finish(a);
  }
}

/* ============ 一手牌流程 ============ */
function canBet(room){
  return room.players.filter(p => !p.out && !p.folded).length >= 2;
}
function alivePlayers(room){
  return room.players.filter(p => !p.out && !p.folded);
}

async function startHand(room){
  if (room.handRunning || room.gameOver || room.players.length < 2 || !connectedCount(room)) return;
  const token = ++room.token;
  room.handRunning = true;
  room.handEnded = false;
  room.raised100 = false;
  room.autoTimer && clearTimeout(room.autoTimer);
  room.autoTimer = null;
  room.pending && room.pending.finish && room.pending.finish(autoAct(room, room.players[room.pending.seat]));
  room.board = [];
  room.actor = -1;
  room.stage = 'preflop';
  room.state = 'playing';
  room.gameOver = false;

  for (const p of room.players) {
    p.hole = [];
    p.bet = 0; p.committed = 0;
    p.folded = p.waiting;
    p.allIn = false;
    p.hasActed = false;
    p.revealed = false;
    p.wonThisHand = false;
    p.wonTotal = 0;
    p.score = 0;
    p.handName = '';
  }
  const seated = room.players.filter(p => !p.waiting); // 记分制：所有人都玩，永不淘汰
  if (seated.length < 2) {
    room.handRunning = false;
    room.state = 'over';
    addLog(room, '能玩的玩家不足 2 人，等待大家就座…');
    broadcast(room);
    return;
  }

  room.handNo++;
  if (room.handNo === 1) room.roundSize = seated.length; // 一轮 = 开赛时在座玩家各当一次小盲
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
  room.minRaise = MIN_BET;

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

    if (p.bot) {
      broadcast(room);
      await sleep(connectedCount(room) ? 750 : 20);
      if (room.token !== token) return;
      const cost = room.currentBet - p.bet;
      const high = Math.max(...p.hole.map(c => c.r));
      const pair = p.hole[0].r === p.hole[1].r;
      const made = room.board.length ? Math.floor(bestHand([...p.hole,...room.board],room.mode)/15**5) : 0;
      const strong = made >= 2 || pair || (!room.board.length && high >= 12);
      const amount = Math.min(room.currentBet+40, room.maxBet || 1000000000);
      const raise = legalRaise(room,p,amount) && Math.random() < (strong ? .34 : .06);
      applyAction(room,p,raise ? { type:'raise',amount } :
        {type:cost ? (!strong && cost>20 && Math.random()<.38 ? 'fold':'call') : 'check'});
      broadcast(room);
      continue;
    }
    if (!p.ws) {
      // 掉线托管
      addLog(room, `${p.name} 掉线，自动${room.currentBet - p.bet > 0 ? "弃牌" : "过牌"}`);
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
  // 记分制：无边池——所有未弃牌玩家比较牌型，赢家平分整个底池
  const alive = room.players.filter(p => !p.out && !p.folded && !p.waiting);
  if (!alive.length) return;
  const pot = totalCommitted(room);
  const best = Math.max(...alive.map(p => p.score));
  const winners = alive.filter(p => p.score === best);
  const share = Math.floor(pot / winners.length);
  let rem = pot - share * winners.length;
  addLog(room, `🏆 底池 ${pot} → ${winners.map(w => w.name).join('、')}（${handName(best, room.mode)}）`);
  for (const w of winners) {
    const gain = share + (rem > 0 ? 1 : 0);
    if (rem > 0) rem--;
    w.stack += gain;
    w.wonTotal += gain;
    w.wonThisHand = true;
  }
}

function finishHand(room){
  room.actor = -1;
  room.currentBet = 0;
  room.handEnded = true;
  // 战绩统计（等待入座者不计）+ 升级提示
  for (const p of room.players) {
    if (p.waiting) continue;
    const u = usersById.get(p.userId);
    if (u && !room.practice) {
      const lvBefore = levelOf(u.stats);
      u.stats.hands++;
      if (p.wonThisHand) u.stats.wins++;
      const lvAfter = levelOf(u.stats);
      if (lvAfter > lvBefore) {
        sendNotice(room, `🎉 ${p.name} 升级到 Lv.${lvAfter}！可能解锁了新装扮，去个人资料看看`);
      }
    }
  }
  if (!room.practice) saveUsers();
  for (const p of room.players) {
    p.bet = 0;
    p.hasActed = false;
  }
  for (const p of room.players) p.waiting = false; // 中途加入者下一手开始生效

  // 记分制：没有淘汰——只按轮数判断比赛是否结束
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
  // 幽灵牌局防护：所有人都断线时暂停自动开局，有人回来再继续
  if (connectedCount(room) === 0) {
    room.stage = 'idle';
    addLog(room, '⏸ 所有人都离开了，房间暂停——有人回来时自动继续');
    return;
  }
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
  room.sbSeat = -1;
  room.bbSeat = -1;
  room.gameOver = false;
  room.log = [];
  addLog(room, `新一局开始！每人 ${START_STACK} 筹码，盲注 ${SB}/${BB}`);
  broadcast(room);
  startHand(room);
}

/* ============ 连接处理 ============ */
function room2Seat(ws){
  const room = rooms.get(ws.roomCode);
  if (!room || ws.seat === undefined) return null;
  return room.players[ws.seat] || null;
}
function joinRoom(ws, room, user){
  // 重连：同一账号直接接管原座位（旧连接若还在则断开）
  const back = room.players.find(p => p.userId === user.id);
  if (back) {
    if (back.ws && back.ws !== ws) { try { back.ws.close(); } catch (e) { /* ignore */ } }
    back.ws = ws;
    back.name = user.name;
    back.avatar = user.avatar || '';
    back.frame = user.frame || 'none';
    back.title = user.title || '';
    ws.seat = back.idx;
    ws.roomCode = room.code;
    addLog(room, `${user.name} 重新连接`);
    safeSend(ws, { t: 'welcome', room: room.code, seat: back.idx, mode: room.mode });
    broadcast(room);
    resumeIfPaused(room);
    return;
  }
  if (room.players.length >= MAX_PLAYERS) {
    safeSend(ws, { t: 'error', text: '房间已满（最多 6 人）' });
    return;
  }
  const idx = room.players.length;
  const p = makeSeat(user.name, idx);
  p.userId = user.id;
  p.avatar = user.avatar || '';
  p.frame = user.frame || 'none';
  p.title = user.title || '';
  p.ws = ws;
  if (room.hostSeat === -1) room.hostSeat = idx;
  // 手牌进行中加入：下一手生效
  if (room.state === 'playing') {
    p.waiting = true;
    p.folded = true;
    p.hasActed = true;
    addLog(room, `${user.name} 加入房间，下一手入座`);
  } else {
    addLog(room, `${user.name} 加入房间`);
  }
  room.players.push(p);
  ws.seat = idx;
  ws.roomCode = room.code;
  safeSend(ws, { t: 'welcome', room: room.code, seat: idx, mode: room.mode });
  broadcast(room);
  resumeIfPaused(room);
}
function resumeIfPaused(room){
  if (room.handRunning || room.state !== 'over' || room.autoTimer || room.gameOver) return;
  const seated = room.players.filter(q => !q.out && !q.waiting);
  if (seated.length >= 2) {
    addLog(room, '▶ 玩家回归，牌局自动继续');
    startHand(room);
  }
}

const wss = new WebSocketServer({ noServer: true, maxPayload: 512 * 1024 });
// Node timers cannot span 30 days in one timeout.
function scheduleJadeExpiry(){
  const remaining=store.jadeUntil-Date.now();
  if (remaining>0) {
    setTimeout(scheduleJadeExpiry,Math.min(remaining,86400000)).unref();
    return;
  }
  for(const ws of wss.clients) {
    if(typeof ws.user?.wearJade==='boolean') safeSend(ws,{t:'jadeExpired',user:publicUser(ws.user)});
  }
  for(const room of rooms.values()) broadcast(room);
}
scheduleJadeExpiry();

function handleRegister(ws, m){
  const account = String(m.account || '').trim();
  const name = String(m.name || '').trim() || account; // 未填昵称时用账号当昵称
  const password = String(m.password || '');
  if (!ACC_RE.test(account)) return safeSend(ws, { t: 'error', text: '账号需 4~16 位字母/数字/下划线' });
  if (!NAME_RE.test(name)) return safeSend(ws, { t: 'error', text: '昵称需 2~12 位（中文/字母/数字/下划线）' });
  if (password.length < 4) return safeSend(ws, { t: 'error', text: '密码至少 4 位' });
  if (store.inviteCode && String(m.invite || '') !== store.inviteCode) return safeSend(ws, { t: 'error', text: '邀请码不正确，请联系房主获取' });
  if (findUserByAccount(account)) return safeSend(ws, { t: 'error', text: '账号已被注册，请切换到登录' });
  if (findUserByName(name)) return safeSend(ws, { t: 'error', text: '昵称已被使用，换一个吧' });
  const salt = crypto.randomBytes(8).toString('hex');
  const u = {
    id: crypto.randomBytes(8).toString('hex'),
    account, name, salt, passHash: hashPassword(password, salt),
    avatar: '', bio: '', frame: 'none', title: '',
    stats: { hands: 0, wins: 0 },
    lastLogin: Date.now(),
    lastSeen: Date.now(),
    created: Date.now(),
  };
  store.users.push(u);
  usersById.set(u.id, u);
  saveUsers();
  const token = newToken();
  sessions.set(token, u.id);
  saveSessions();
  ws.user = u;
  safeSend(ws, { t: 'authOk', token, user: publicUser(u), announce: annFor(u) });
}
function handleLogin(ws, m){
  const account = String(m.account || '').trim();
  const password = String(m.password || '');
  // 支持账号或旧昵称登录
  const u = findUserByAccount(account) || findUserByName(account);
  if (!u || !checkPassword(u, password)) return safeSend(ws, { t: 'error', text: '账号或密码不正确' });
  u.lastLogin = Date.now();
  u.lastSeen = Date.now();
  saveUsers();
  const token = newToken();
  sessions.set(token, u.id);
  saveSessions();
  ws.user = u;
  safeSend(ws, { t: 'authOk', token, user: publicUser(u), announce: annFor(u) });
}

wss.on('connection', (ws, req) => {
  ws.on('message', (raw,binary) => {
    // PCM16 mono, 16 kHz. Only the server assigns the originating seat.
    if (binary) {
      const room=rooms.get(ws.roomCode);
      if (!ws.user || !room || room.players[ws.seat]?.ws!==ws || raw.length!==1280) return;
      const now=Date.now();
      if (!ws.micWindow || now-ws.micWindow>=1000) {
        ws.micWindow=now;
        ws.micCount=0;
      }
      if (++ws.micCount>32) return;
      const packet=Buffer.concat([Buffer.from([ws.seat,0]),raw]);
      for (const p of room.players) {
        if (p.ws && p.ws!==ws && p.ws.readyState===1 && p.ws.bufferedAmount<32768) p.ws.send(packet);
      }
      return;
    }
    let m;
    try { m = JSON.parse(raw.toString()); } catch (e) { return; }
    if (!m || typeof m.t !== 'string') return;

    if (ws.user && ['register','login','auth'].includes(m.t)) return;
    /* ---- 账号：注册 / 登录 / 恢复会话 ---- */
    if (m.t === 'register') return handleRegister(ws, m);
    if (m.t === 'login') return handleLogin(ws, m);
    if (m.t === 'auth') {
      const uid = typeof m.token === 'string' ? sessions.get(m.token) : null;
      const u = uid && usersById.get(uid);
      if (!u) { safeSend(ws, { t: 'authFail', text: '登录已过期，请重新登录' }); return; }
      ws.user = u;
      u.lastSeen = Date.now();
      saveUsers();
      safeSend(ws, { t: 'authOk', token: m.token, user: publicUser(u), announce: annFor(u) });
      return;
    }

    /* ---- 登录守卫：其余所有指令都要求已登录 ---- */
    if (!ws.user) { safeSend(ws, { t: 'error', text: '请先登录' }); return; }

    // 未入座的指令：创建 / 加入
    if (m.t === 'create' || m.t === 'practice') {
      if (m.t === 'practice') {
        for (const old of rooms.values()) {
          if (!old.practice || old.players[0]?.userId !== ws.user.id) continue;
          if (connectedCount(old)) return safeSend(ws,{t:'error',text:'已有陪练房间正在使用'});
          old.token++;
          clearTimeout(old.autoTimer);
          rooms.delete(old.code);
        }
      }
      if (ws.roomCode) return;
      const room = newRoom(m.mode, m.maxRounds);
      room.practice = m.t === 'practice';
      joinRoom(ws, room, ws.user);
      if (room.practice) {
        const count = Math.min(5,Math.max(1,parseInt(m.count,10)||2));
        for (let i=0;i<count;i++) {
          const bot = makeSeat(['阿橘','小满','团子','老周','桃子'][i], i+1);
          bot.bot = true;
          room.players.push(bot);
        }
        startHand(room);
      }
      return;
    }
    if (m.t === 'join') {
      const code = String(m.room || '').trim().toUpperCase();
      const room = rooms.get(code);
      if (ws.roomCode) return;
      if (!room || (room.practice && room.players[0].userId !== ws.user.id)) { safeSend(ws, { t: 'error', text: '房间不存在，请核对房间码' }); return; }
      joinRoom(ws, room, ws.user);
      return;
    }
    if (m.t === 'setProfile') {      const u = ws.user;
      if (typeof m.bio === 'string') u.bio = m.bio.slice(0, 30);
      if (typeof m.avatar === 'string') {
        if (m.avatar === '') u.avatar = '';
        else if (AVATAR_RE.test(m.avatar) && m.avatar.length <= 150000) u.avatar = m.avatar;
        else { safeSend(ws, { t: 'error', text: '头像格式不支持或过大（需小于 110KB）' }); return; }
      }
      if (typeof m.name === 'string') {
        const name = m.name.trim();
        if (name !== u.name) {
          if (!NAME_RE.test(name)) { safeSend(ws, { t: 'error', text: '用户名需 2~12 位（中文/字母/数字/下划线）' }); return; }
          if (findUserByName(name)) { safeSend(ws, { t: 'error', text: '该用户名已被使用' }); return; }
          u.name = name;
        }
      }
      if (m.frame==='jade' && jade.eligible(store,u)) {
        u.wearJade=true;
      } else if (unlockedKeys(FRAMES,u.stats).includes(m.frame)) {
        u.frame=m.frame;
        if (typeof u.wearJade==='boolean') u.wearJade=false;
      }
      if (typeof m.title === 'string' && TITLES[m.title] && unlockedKeys(TITLES, u.stats).includes(m.title)) u.title = m.title;
      saveUsers();
      const p = room2Seat(ws);
      if (p) { p.name = u.name; p.avatar = u.avatar; p.frame = u.frame; p.title = u.title; }
      safeSend(ws, { t: 'profileOk', user: publicUser(u) });
      const room = rooms.get(ws.roomCode);
      if (room) broadcast(room);
      return;
    }
    if (m.t === 'seenAnnounce') {
      if (typeof m.id === 'string' && m.id === announcement.id) {
        ws.user.seenAnnounce = m.id;
        saveUsers();
      }
      return;
    }
    if (m.t === 'getProfile') {
      safeSend(ws, { t: 'profileData', user: publicUser(ws.user) });
      return;
    }

    const room = rooms.get(ws.roomCode);
    if (!room) return;
    const seat = ws.seat;
    if (seat === undefined || room.players[seat]?.ws !== ws) return;

    switch (m.t) {
      case 'start': {
        if (room.hostSeat === seat && room.state !== 'playing' && !room.handRunning) startHand(room);
        break;
      }
      case 'next': {
        if (room.hostSeat === seat && room.state === 'over' && !room.handRunning) {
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
        if (room.hostSeat === seat) {
          if (m.maxBet !== undefined) {
            room.maxBet = Math.max(0, Math.min(1000000, parseInt(m.maxBet, 10) || 0));
            addLog(room, room.maxBet > 0 ? `每手单注上限设为 ${room.maxBet}` : '每手单注上限：不限');
          }
          if (m.turnMs !== undefined) {
            room.turnMs = Math.max(5000, Math.min(120000, parseInt(m.turnMs, 10) || 30000));
            addLog(room, `每步行动限时设为 ${room.turnMs / 1000} 秒`);
          }
          if (m.maxRounds === undefined) { broadcast(room); break; }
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
        const entry = { from: p.name, avatar: p.avatar || '', text, ts: Date.now() };
        room.chat.push(entry);
        if (room.chat.length > 100) room.chat.shift();
        for (const q of room.players) {
          if (q.ws) safeSend(q.ws, { t: 'chat', ...entry });
        }
        break;
      }
      case 'voice': {
        const lang = m.lang === undefined ? 'zh-CN' : m.lang;
        if (!['zh-CN','zh-HK','en-US'].includes(lang)) break;
        const firstClip = lang === 'zh-HK' ? 10 : 0;
        if (!Number.isInteger(m.clip) || m.clip < firstClip || m.clip >= firstClip + 10) break;
        if (Date.now() - (ws.lastVoice||0)<2500) {
          safeSend(ws,{t:'notice',text:'请稍等再发语音'});
          break;
        }
        const audio = m.audio;
        if (audio !== undefined && (typeof audio!=='string' || audio.length>220000 ||
            !/^data:audio\/(mpeg|wav|mp4|ogg|webm|x-wav|x-m4a);base64,[a-zA-Z0-9+/]+=*$/.test(audio))) break;
        ws.lastVoice = Date.now();
        for (const p of room.players) if (p.ws) safeSend(p.ws,{t:'voice',seat,lang,clip:m.clip,audio});
        break;
      }
      case 'emote': {
        // 点击头像投掷：花/蛋/番茄/锤子。频率约 1 秒 1 次，连投 10 次冷却 30 秒
        const EMOJI_OK = ['flower', 'egg', 'tomato', 'hammer'];
        const to = parseInt(m.seat, 10);
        const kind = String(m.kind || '');
        if (!EMOJI_OK.includes(kind)) break;
        if (!(to >= 0 && to < room.players.length) || to === seat) break;
        const target = room.players[to];
        const me_ = room.players[seat];
        if (!target || !me_) break;
        const now = Date.now();
        const st = emoteState.get(ws.user.id) || { count: 0, last: 0, cd: 0 };
        if (now < st.cd) { safeSend(ws, { t: 'notice', text: '投掷太频繁，冷却中…' }); break; }
        if (now - st.last < 1000) { safeSend(ws,{t:'notice',text:'每秒可投掷一次'}); break; }
        if (now - st.last > 1500) st.count = 0;
        st.count++; st.last = now;
        if (st.count >= 10) {
          st.cd = now + 30000; st.count = 0;
          safeSend(ws, { t: 'notice', text: '连续投掷 10 次，冷却 30 秒' });
        }
        emoteState.set(ws.user.id, st);
        for (const q of room.players) {
          if (q.ws) safeSend(q.ws, { t: 'emote', fromSeat: seat, toSeat: to, kind, fromName: me_.name, toName: target.name, ts: now });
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
      addLog(room, `${p.name} 掉线，自动${room.currentBet - p.bet > 0 ? "弃牌" : "过牌"}`);
      room.pending.finish(autoAct(room, p));
    }
    broadcast(room);
    if (connectedCount(room) === 0) {
      room.emptySince = Date.now();
      clearTimeout(room.autoTimer); room.autoTimer=null;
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
const admin = require('./admin')({store,usersById,wss,rooms,saveUsers,sessions,saveSessions,hashPassword,ACC_RE,NAME_RE});
const server = http.createServer((req, res) => {
  const pathname = (req.url || '/').split('?')[0]; // 带 ?v=2 等参数也能正常访问
  const NO_CACHE = {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store, no-cache, must-revalidate',
    'Pragma': 'no-cache',
    'Expires': '0',
  };
  if (pathname === '/favicon.ico') { res.writeHead(204); res.end(); return; }
  if (pathname === '/api/admin') return admin(req,res);
  const assets = new Map([['/admin',['admin.html','text/html; charset=utf-8']],['/table.css',['table.css','text/css']],
    ['/mic.js',['mic.js','text/javascript; charset=utf-8']],
    ['/mic-worklet.js',['mic-worklet.js','text/javascript; charset=utf-8']],
    ['/throws.js',['throws.js','text/javascript; charset=utf-8']],
    ['/harbor.js',['harbor.js','text/javascript; charset=utf-8']],
    ['/bet-controls.js',['bet-controls.js','text/javascript; charset=utf-8']],
    ['/music.js',['music.js','text/javascript; charset=utf-8']],
    ['/bg-default.mp3',['bg-default.mp3','audio/mpeg']],
    ['/bg-raise.mp3',['bg-raise.mp3','audio/mpeg']]]);
  if (/^\/voices\/(?:(?:zh-CN|en-US)-[0-9]|zh-HK-1[0-9])\.mp3$/.test(pathname)) {
    assets.set(pathname,[pathname.slice(1),'audio/mpeg']);
  }
  if (assets.has(pathname)) {
    const [file,type] = assets.get(pathname);
    res.setHeader('X-Content-Type-Options','nosniff');
    const stream = fs.createReadStream(path.join(__dirname,file));
    res.setHeader('Content-Type',type);
    stream.on('error',()=>{res.statusCode=404;res.end()}).pipe(res);
    return;
  }
  if (pathname === '/' || pathname === '/online') {
    res.writeHead(200, NO_CACHE);
    res.end(fs.readFileSync(path.join(__dirname, 'online.html')));
  } else if (pathname === '/single') {
    res.writeHead(200, NO_CACHE);
    res.end(fs.readFileSync(path.join(__dirname, 'index.html')));
  } else if (pathname === '/healthz') {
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

server.listen(PORT, process.env.POKER_HOST || undefined, () => {
  const nets = os.networkInterfaces();
  const ips = [];
  for (const name of Object.keys(nets)) {
    for (const net of nets[name] || []) {
      if (net.family === 'IPv4' && !net.internal) ips.push(net.address);
    }
  }
  console.log('德扑联机服务器已启动，端口 ' + PORT);
  console.log('本机访问:  http://localhost:' + PORT);
  if (!process.env.POKER_HOST) ips.forEach(ip => console.log('局域网访问: http://' + ip + ':' + PORT));
});
