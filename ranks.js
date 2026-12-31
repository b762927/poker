'use strict';

const XP_LEVELS = [0, 100, 300, 600, 1200, 2000, 4000, 8000]; // Lv.1~Lv.8 所需经验
function levelOf(stats){
  const xp = (stats.hands || 0) + (stats.wins || 0) * 5;
  let lv = 1;
  for (let i = XP_LEVELS.length - 1; i >= 0; i--) if (xp >= XP_LEVELS[i]) { lv = i + 1; break; }
  return lv;
}
// One requirement per pair. Players can equip unlocked items independently.
const ranks=[
  {title:'新人',frame:'none',name:'无框',lv:1},
  {title:'常客',frame:'copper',name:'熔岩之心',lv:3},
  {title:'神算子',frame:'silver',name:'极地冰晶',lv:4},
  {title:'大赢家',frame:'gold',name:'日耀之翼',lv:5},
  {title:'赌神',frame:'royal',name:'紫电星轨',lv:7},
  {title:'至尊赌神',frame:'supreme',name:'赤金王冠',lv:8,wins:1000},
  {title:'德州州长',frame:'governor',name:'州长金印',wins:10000},
  {title:'德州扒鸡',frame:'chick',name:'摇头小鸡',manual:true},
];
function unlocked(stats,user){
  const lv=levelOf(stats||{});
  return ranks.filter(r=>r.manual ? !!user?.chickGrantedAt : (!r.lv || lv>=r.lv) && (!r.wins || (stats?.wins||0)>=r.wins));
}
function visibleTitle(user){
  return user?.title && unlocked(user.stats,user).some(r=>r.title===user.title) ? user.title : '';
}
function visibleFrame(user,frame){
  return frame==='jade'||unlocked(user.stats,user).some(r=>r.frame===frame) ? frame : 'none';
}
module.exports={XP_LEVELS,levelOf,ranks,unlocked,visibleTitle,visibleFrame};
