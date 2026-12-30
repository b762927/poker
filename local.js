'use strict';
// 只在本机开放。正式部署使用 npm start，并单独配置密钥。
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const file=path.join(os.homedir(),'.poker-admin-key.txt');
if (!process.env.POKER_ADMIN_KEY) {
  if (!fs.existsSync(file)) fs.writeFileSync(file,crypto.randomBytes(24).toString('hex'),{flag:'wx',mode:0o600});
  process.env.POKER_ADMIN_KEY=fs.readFileSync(file,'utf8').trim();
  console.log('管理密钥保存在 '+file);
}
process.env.POKER_HOST='127.0.0.1';
console.log('本机管理页面 http://127.0.0.1:'+(process.env.PORT || 8090)+'/admin');
require('./server');
