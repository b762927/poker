'use strict';

// A missing wearJade field means this account was created after the grant.
// Keep the player's permanent frame intact while the temporary one is equipped.
function grantJade(store, now=Date.now()){
  if (Object.prototype.hasOwnProperty.call(store,'jadeUntil')) return false;
  store.jadeUntil=now+30*86400000;
  for(const user of store.users) user.wearJade=true;
  return true;
}
function eligible(store,user,now=Date.now()){
  return typeof user.wearJade==='boolean' && now<store.jadeUntil;
}
function currentFrame(store,user,now=Date.now()){
  return user.wearJade && eligible(store,user,now) ? 'jade' : user.frame || 'none';
}
module.exports={grantJade,eligible,currentFrame};
