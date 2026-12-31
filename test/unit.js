/* 单元测试：牌型评估（含短牌规则）与边池分配
 * 直接在虚拟机里加载 index.html 的 <script>，用假 DOM 运行
 */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const code = html.match(/<script>([\s\S]*?)<\/script>/)[1];

const els = {};
function fakeEl(id) {
  if (els[id]) return els[id];
  const el = {
    id, _html: '', textContent: '', value: id === 'oppCount' ? '2' : '',
    style: {}, min: '', max: '', step: 'any',
    classList: {
      add() {}, remove() {},
      toggle(c, force) {}, contains() { return false; },
    },
    addEventListener() {}, setAttribute(name,value){this[name]=value},
    scrollTop: 0, scrollHeight: 0,
    set innerHTML(v) { this._html = v; },
    get innerHTML() { return this._html; },
  };
  els[id] = el;
  return el;
}
const ctx = vm.createContext({
  document: { getElementById: fakeEl },
  console, setTimeout: fn => setTimeout(fn, 0), Math, Date, Promise, Set, Array, Object,
});
vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'bet-controls.js'),'utf8'),ctx);
vm.runInContext(code, ctx);
const run = e => vm.runInContext(e, ctx);

const C = (r, s) => `CARDS[${s * 13 + (r - 2)}]`;
const hand = pairs => '[' + pairs.map(([r, s]) => C(r, s)).join(',') + ']';
let failed = 0;
const assert = (cond, msg) => { if (!cond) { console.error('  ❌ ' + msg); failed++; } };

console.log('== 牌型评估（标准 52 张）==');
const cats = [
  ['皇家同花顺', [[14,0],[13,0],[12,0],[11,0],[10,0]], 8],
  ['同花顺', [[9,1],[8,1],[7,1],[6,1],[5,1]], 8],
  ['轮子同花顺 A2345', [[14,2],[2,2],[3,2],[4,2],[5,2]], 8],
  ['四条', [[9,0],[9,1],[9,2],[9,3],[2,0]], 7],
  ['葫芦', [[8,0],[8,1],[8,2],[4,0],[4,1]], 6],
  ['同花', [[14,3],[11,3],[8,3],[6,3],[2,3]], 5],
  ['顺子 A2345', [[14,0],[2,1],[3,2],[4,3],[5,0]], 4],
  ['顺子 10JQKA', [[10,0],[11,1],[12,2],[13,3],[14,0]], 4],
  ['三条', [[7,0],[7,1],[7,2],[13,0],[2,0]], 3],
  ['两对', [[7,0],[7,1],[5,2],[5,3],[14,0]], 2],
  ['一对', [[7,0],[7,1],[13,2],[9,3],[2,0]], 1],
  ['高牌', [[14,0],[13,1],[9,2],[7,3],[3,0]], 0],
];
for (const [name, cards, cat] of cats) {
  const sc = run(`score5(${hand(cards)})`);
  assert(Math.floor(sc / 759375) === cat, `${name} 牌型权重错误`);
}
const cmp = (a, b) => run(`score5(${hand(a)}) - score5(${hand(b)})`);
assert(cmp([[14,0],[11,0],[8,0],[6,0],[2,0]], [[14,1],[2,2],[3,3],[4,0],[5,1]]) > 0, '同花应大于顺子');
assert(cmp([[14,0],[14,1],[5,2],[5,3],[13,0]], [[14,2],[14,3],[5,0],[5,1],[12,0]]) > 0, '两对踢脚比较失败');
assert(cmp([[8,0],[8,1],[8,2],[14,0],[14,1]], [[8,3],[8,0],[8,1],[4,0],[4,1]]) > 0, '葫芦踢脚比较失败');
const sc7 = run(`bestHand(${hand([[14,0],[14,1],[13,2],[13,3],[13,0],[12,1],[12,2]])})`);
assert(Math.floor(sc7 / 759375) === 6, '7 张选 5 张葫芦识别失败');
assert(run(`handName(${sc7})`) === '葫芦', 'handName 错误');

console.log('== 短牌（6+）规则 ==');
run(`MODE = 'short'`);
assert(run('activeDeck().length') === 36, '短牌牌堆应为 36 张');
assert(run(`activeDeck().every(c => c.r >= 6)`) === true, '短牌不应含 2~5');
const scA6 = run(`score5(${hand([[14,0],[6,1],[7,2],[8,3],[9,0]])})`);
assert(Math.floor(scA6 / 759375) === 4, '短牌 A6789 应为顺子（新规则权重4）');
assert(run(`handName(${scA6})`) === '顺子', '短牌 A6789 名称错误');
const scFlush = run(`score5(${hand([[14,3],[11,3],[8,3],[6,3],[2,3]])})`);
const scFH = run(`score5(${hand([[8,0],[8,1],[8,2],[4,0],[4,1]])})`);
assert(scFlush > scFH, '短牌中同花应大于葫芦');
assert(run(`handName(${scFlush})`) === '同花', '短牌同花名称错误');
assert(run(`handName(${scFH})`) === '葫芦', '短牌葫芦名称错误');
const scTrip = run(`score5(${hand([[7,0],[7,1],[7,2],[13,0],[9,0]])})`);
const scStr = run(`score5(${hand([[6,0],[7,1],[8,2],[9,3],[10,0]])})`);
assert(scStr > scTrip, '短牌中顺子应大于三条（自定义规则）');
assert(run(`handName(${scTrip})`) === '三条', '短牌三条名称错误');
assert(run(`handName(${scStr})`) === '顺子', '短牌顺子名称错误');
const scA5 = run(`score5(${hand([[14,0],[2,1],[3,2],[4,3],[5,0]])})`);
assert(Math.floor(scA5 / 759375) !== 3, '短牌中 A2345 不应是顺子');
assert(run(`score5(${hand([[9,0],[9,1],[9,2],[9,3],[6,0]])})`) > scFlush, '短牌中四条应大于同花');
run(`MODE = 'standard'`);
assert(run('activeDeck().length') === 52, '标准牌堆应为 52 张');

console.log('== 摊牌结算（记分制：无边池，赢家平分底池）==');
const sidepot = run(`(() => {
  G.players = [makePlayer('你',true,0), makePlayer('B',false,1), makePlayer('C',false,2)];
  G.players[0].committed = 100; G.players[0].stack = 0;
  G.players[1].committed = 300; G.players[1].stack = 700;
  G.players[2].committed = 300; G.players[2].stack = 700;
  const c = (r,s)=>CARDS[s*13+(r-2)];
  G.players[0].hole = [c(14,0), c(14,1)];
  G.players[1].hole = [c(13,0), c(13,1)];
  G.players[2].hole = [c(12,0), c(12,1)];
  G.board = [c(2,3), c(7,2), c(9,0), c(11,1), c(3,3)];
  G.log = [];
  distributeShowdown();
  return G.players.map(p=>p.stack).join(',');
})()`);
assert(sidepot === '700,700,700', `摊牌结算错误: ${sidepot}（期望 700,700,700，AA 赢 700 底池）`);

assert(run(`(() => {
  renderSeats();
  return G.players.every(p=>p.revealed && p.handName) &&
    (aiRow.innerHTML.match(/class="tag hand"/g)||[]).length===2;
})()`), '两名未获胜的对手都应显示牌型');

const splitPot = run(`(() => {
  G.players = [makePlayer('你',true,0), makePlayer('B',false,1), makePlayer('C',false,2)];
  G.players[0].committed = 500; G.players[0].stack = 500;
  G.players[1].committed = 300; G.players[1].stack = 700;
  G.players[2].committed = 50;  G.players[2].stack = 950; G.players[2].folded = true;
  const c = (r,s)=>CARDS[s*13+(r-2)];
  G.players[0].hole = [c(14,0), c(14,1)];
  G.players[1].hole = [c(14,2), c(14,3)];
  G.board = [c(13,0), c(12,1), c(11,2), c(10,3), c(9,0)];
  G.log = [];
  distributeShowdown();
  return G.players.map(p=>p.stack).join(',');
})()`);
assert(run(`!G.players[2].revealed && !G.players[2].handName`), '弃牌玩家不亮牌');
assert(splitPot === '925,1125,950', `平分底池错误: ${splitPot}（期望 925,1125,950）`);

assert(run(`(() => {
  const a=makePlayer('你',true,0), b=makePlayer('B',false,1);
  G.players=[a,b];
  collectBets();
  applyAction(a,{type:'raise',amount:100});
  applyAction(b,{type:'raise',amount:200});
  if(G.currentBet!==200 || b.bet!==200 || !a.hasActed) return false;
  applyAction(a,{type:'raise',amount:300});
  if(G.currentBet!==200 || a.bet!==100) return false;
  applyAction(a,{type:'call'});
  if(a.bet!==200) return false;
  collectBets();
  applyAction(a,{type:'check'});
  applyAction(b,{type:'raise',amount:100});
  applyAction(a,{type:'raise',amount:200});
  if(G.currentBet!==200 || a.bet!==200 || !a.hasRaised) return false;
  applyAction(b,{type:'call'});
  collectBets();
  G.currentBet=20;
  applyAction(a,{type:'call'});
  applyAction(b,{type:'raise',amount:50});
  applyAction(a,{type:'raise',amount:100});
  if(a.bet!==100 || G.currentBet!==100) return false;
  collectBets();
  applyAction(b,{type:'raise',amount:10});
  return b.hasActed && b.bet===10 && G.currentBet===10;
})()`), '每阶段每人可主动加注一次，过牌和跟注不消耗机会');

const jade=require('../jade');
const accounts={users:[{frame:'gold'},{frame:'none'}]};
assert(jade.grantJade(accounts,1000),'首次发放');
const end=1000+30*86400000;
const saved=JSON.parse(JSON.stringify(accounts));
const [a,b]=saved.users;
assert(saved.jadeUntil===end && saved.users.every(u=>jade.currentFrame(saved,u,end-1)==='jade'),'全员补偿 30 天');
b.wearJade=false;
const newcomer={frame:'none'};
saved.users.push(newcomer);
assert(!jade.grantJade(saved,2000) && saved.jadeUntil===end,'重启不续期');
assert(!jade.eligible(saved,newcomer,2000),'新账号不补发');
assert(jade.eligible(saved,b,2000) && jade.currentFrame(saved,b,2000)==='none','可自由换下');
assert(!jade.grantJade(saved,end+1) && !jade.eligible(saved,a,end) && jade.currentFrame(saved,a,end)==='gold','到期恢复原框且不重复发放');

if (failed) { console.error(`\n单元测试失败 ${failed} 项`); process.exit(1); }
console.log('单元测试全部通过 ✅');
