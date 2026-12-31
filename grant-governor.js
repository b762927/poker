'use strict';
// Run from upgrade.sh only after the service stops and users.json is backed up.
const fs=require('fs');
function grant(store,account,name){
  if(!account || !name) throw Error('请指定登录账号和当前昵称');
  const matches=store.users.filter(u=>u.account===account);
  if(matches.length!==1 || matches[0].name!==name) throw Error('账号或昵称不匹配，未修改战绩');
  const u=matches[0];
  if(u.governorGrantedAt) return false;
  u.stats={...u.stats,hands:10000,wins:10000};
  u.title='德州州长';
  u.governorGrantedAt=Date.now();
  return true;
}
if(require.main===module){
  const [file,account,name]=process.argv.slice(2);
  const store=JSON.parse(fs.readFileSync(file,'utf8'));
  if(grant(store,account,name)){
    const temp=file+'.governor-'+process.pid;
    const {uid,gid}=fs.statSync(file);
    fs.writeFileSync(temp,JSON.stringify(store),{mode:0o600,flag:'wx'});
    if(process.platform!=='win32') fs.chownSync(temp,uid,gid);
    fs.renameSync(temp,file);
    console.log('指定账号已更新为 10000 手、10000 胜，已佩戴德州州长');
  }else console.log('该账号已处理，保留当前战绩与装扮');
}
module.exports=grant;
