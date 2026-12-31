'use strict';
const crypto = require('crypto');

module.exports = function createAdmin({safeSend,store,usersById,wss,rooms,saveUsers,sessions,saveSessions,hashPassword,ACC_RE,NAME_RE}) {
  const key = process.env.POKER_ADMIN_KEY || '';
  const digest = s => crypto.createHash('sha256').update(s).digest();
  return async function admin(req,res) {
    res.setHeader('Content-Type','application/json; charset=utf-8');
    res.setHeader('Cache-Control','no-store');
    const reply = (status, error) => { res.statusCode=status; res.end(JSON.stringify({error})); };
    if (key.length < 24) return reply(503,'后台未启用，请配置至少 24 位的 POKER_ADMIN_KEY');
    if (!crypto.timingSafeEqual(digest(req.headers.authorization||''),digest('Bearer '+key))) return reply(401,'管理密钥无效');
    if (req.method === 'GET') {
      const online = new Set([...wss.clients].filter(c=>c.user && c.readyState===1).map(c=>c.user.id));
      const users = store.users.map(({id,account,name,bio,stats,created,lastLogin,chickGrantedAt}) =>
        ({id,account,name,bio,stats,created,lastLogin,chickGrantedAt,online:online.has(id)}));
      return res.end(JSON.stringify({online:online.size,rooms:[...rooms.values()].filter(r=>r.players.some(p=>p.ws)).length,users}));
    }
    if (!['POST','PATCH','DELETE'].includes(req.method)) return reply(405,'方法无效');
    let data;
    try {
      let raw='';
      req.setEncoding('utf8');
      for await (const part of req) { raw+=part; if(raw.length>4096) return reply(413,'内容过长'); }
      data=JSON.parse(raw);
      if (!data || typeof data!=='object') throw Error();
    } catch { return reply(400,'请求格式错误'); }
    if (data.action !== undefined) {
      if(req.method!=='PATCH' || data.action!=='grantChick') return reply(400,'无效的授予操作');
      const user=usersById.get(data.id);
      if(!user || !data.account || user.account!==data.account) return reply(409,'账号不匹配，请刷新重试');
      const already=!!user.chickGrantedAt;
      if(!already){
        user.chickGrantedAt=Date.now();
        if(!saveUsers()){
          delete user.chickGrantedAt;
          return reply(500,'保存失败，未发放');
        }
        for(const ws of wss.clients) if(ws.user===user && ws.readyState===1)
          safeSend(ws,{t:'notice',text:'获赠「德州扒鸡」称号和摇头小鸡头像框，打开个人资料即可佩戴'});
      }
      return res.end(JSON.stringify({ok:true,already}));
    }
    const creating = req.method==='POST';
    const u = creating ? {id:crypto.randomBytes(8).toString('hex'),created:Date.now(),stats:{hands:0,wins:0},avatar:'',frame:'none',title:''} : usersById.get(data.id);
    if (!u) return reply(404,'用户不存在');
    if (!creating && ([...wss.clients].some(c=>c.user===u) || [...rooms.values()].some(r=>r.players.some(p=>p.userId===u.id))))
      return reply(409,'用户在线或仍保留牌桌座位，请离线且房间清理后操作');
    const deleting = req.method==='DELETE';
    if (deleting) {
      store.users.splice(store.users.indexOf(u),1);
      usersById.delete(u.id);
    } else {
      const account=creating ? String(data.account||'').trim() : u.account;
      const name=String(data.name??u.name??'').trim();
      if ((creating && !ACC_RE.test(account)) || !NAME_RE.test(name)) return reply(400,'账号或昵称格式不正确');
      if(store.users.some(x=>x!==u && [x.account,x.name].some(v=>v===account||v===name))) return reply(409,'账号或昵称已被占用');
      if(creating || data.password) {
        if(typeof data.password!=='string'||data.password.length<4||data.password.length>32) return reply(400,'密码需 4 到 32 位');
        u.salt=crypto.randomBytes(8).toString('hex');
        u.passHash=hashPassword(data.password,u.salt);
      }
      Object.assign(u,{account,name,bio:String(data.bio??u.bio??'').slice(0,30)});
      if(creating) { store.users.push(u); usersById.set(u.id,u); }
    }
    if(deleting || data.password) {
      for(const [token,id] of sessions) if(id===u.id) sessions.delete(token);
      saveSessions();
    }
    saveUsers();
    res.end('{"ok":true}');
  };
};
