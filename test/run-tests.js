/* 测试入口：npm test
 * 1) 单元测试（无需网络）
 * 2) 自动拉起测试服务器（端口 8099）→ 跑端到端与轮数结算测试 → 关闭
 */
'use strict';
const { spawn } = require('child_process');
const path = require('path');
const http = require('http');

function runNode(file, env, timeoutMs = 120000) {
  return new Promise((resolve, reject) => {
    const p = spawn(process.execPath, [file], {
      stdio: 'inherit',
      env: Object.assign({}, process.env, env || {}),
      cwd: path.join(__dirname, '..'),
    });
    const timer = setTimeout(() => { p.kill('SIGKILL'); reject(new Error(`${file} 超时被强制结束`)); }, timeoutMs);
    p.on('exit', code => { clearTimeout(timer); (code === 0 ? resolve() : reject(new Error(`${file} 退出码 ${code}`))); });
    p.on('error', e => { clearTimeout(timer); reject(e); });
  });
}

function waitHealth(port, tries = 30) {
  return new Promise((resolve, reject) => {
    const tick = n => {
      http.get({ host: '127.0.0.1', port, path: '/healthz', timeout: 1000 }, res => {
        res.resume();
        if (res.statusCode === 200) resolve();
        else retry(n);
      }).on('error', () => retry(n));
    };
    const retry = n => {
      if (n <= 0) return reject(new Error('测试服务器启动失败'));
      setTimeout(() => tick(n - 1), 500);
    };
    tick(tries);
  });
}

(async () => {
  console.log('== 1/3 单元测试 ==');
  await runNode(path.join(__dirname, 'unit.js'));

  console.log('== 2/3 启动测试服务器（8099）==');
  const fk = spawn('fuser', ['-k', '8099/tcp'], { stdio: 'ignore' });
  fk.on('error', () => {}); // 机器上没有 fuser 时忽略（端口通常本来就空闲）
  const server = spawn(process.execPath, ['server.js', '8099'], {
    stdio: 'ignore',
    cwd: path.join(__dirname, '..'),
  });
  try {
    await waitHealth(8099);
    console.log('== 3/3 端到端与轮数测试 ==');
    await runNode(path.join(__dirname, 'match.js'), { TEST_URL: 'ws://localhost:8099' });
    await runNode(path.join(__dirname, 'e2e.js'), { TEST_URL: 'ws://localhost:8099' });
    console.log('\n🎉 全部测试通过');
  } finally {
    server.kill('SIGKILL');
  }
})().catch(e => { console.error('\n❌ ' + e.message); process.exit(1); });
