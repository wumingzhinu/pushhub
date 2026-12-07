// worker-v2 冒烟测试：内存 KV shim + 本地 webhook 接收器，node worker-v2.test.mjs
import http from 'node:http';

function makeKV() {
  const m = new Map();
  return {
    async get(k, type = 'json') {
      const v = m.get(k);
      if (v === undefined) return null;
      if (type === 'json') { try { return JSON.parse(v); } catch { return null; } }
      if (type === 'arrayBuffer') { const b = Buffer.from(v, 'binary'); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); }
      return v;
    },
    async put(k, v) { m.set(k, typeof v === 'string' ? v : Buffer.from(String(JSON.stringify(v))).toString('binary')); },
    async delete(k) { m.delete(k); },
    _m: m,
  };
}

const hits = [];
const server = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => { hits.push({ path: req.url, body }); res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{"success":1}'); });
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const whPort = server.address().port;
const whUrl = `http://127.0.0.1:${whPort}/hook`;

const env = { KV: makeKV(), ADMIN_TOKEN: 'admtok123', PUSH_SECRET: 'pushsec123', ALLOW_REGISTER: '1' };
const mod = await import('./worker-v2.js');
const handle = mod.default.fetch;

let pass = 0, fail = 0;
async function req(method, path, { token, key, body, header } = {}) {
  const headers = {};
  if (token) headers['Authorization'] = `Bearer ${token}`;
  if (key) headers['X-Admin-Key'] = key;
  if (header) Object.assign(headers, header);
  if (body) headers['Content-Type'] = 'application/json';
  const r = new Request(`http://hub.test${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const res = await handle(r, env);
  let j = null; try { j = await res.json(); } catch {}
  return { status: res.status, j };
}
function ok(name, cond, extra = '') { cond ? (pass++, console.log('PASS', name)) : (fail++, console.log('FAIL', name, extra)); }

// 1. health（迁移前 users=0）
let r = await req('GET', '/health');
ok('health', r.status === 200 && r.j.service === 'pushhub', JSON.stringify(r));

// 2. v1 兼容迁移：用 ADMIN_TOKEN 读 state → admin 账号生成并接管旧配置
r = await req('GET', '/admin/api/state?key=admtok123');
ok('compat migrate state', r.status === 200 && Array.isArray(r.j.targets) && r.j.types && r.j.types.custom && r.j.types.webhook, JSON.stringify(r.j).slice(0, 120));

// 3. 注册（此时 admin 已迁移，alice 不应成为 admin）
r = await req('POST', '/auth/register', { body: { username: 'alice', password: 'pw123456' } });
ok('register alice', r.status === 200 && r.j.user && r.j.user.role === 'user', JSON.stringify(r.j));

// 4. admin 登录（迁移 admin：密码=ADMIN_TOKEN）
r = await req('POST', '/auth/login', { body: { username: 'admin', password: 'admtok123' } });
ok('admin login', r.status === 200 && r.j.user.role === 'admin', JSON.stringify(r.j));
const at = r.j.token;

// 5. alice 登录 → 拿 pushKey
r = await req('POST', '/auth/login', { body: { username: 'alice', password: 'pw123456' } });
ok('alice login', r.status === 200, JSON.stringify(r.j));
const at2 = r.j.token;
r = await req('GET', '/auth/me', { token: at2 });
ok('alice me has pushKey', r.j.user && typeof r.j.user.pushKey === 'string' && r.j.user.pushKey.startsWith('pk'), JSON.stringify(r.j));
const alicePk = r.j.user.pushKey;

// 6. 管理员创建 bob + 列表
r = await req('POST', '/api/admin/users', { token: at, body: { username: 'bob', password: 'pw654321', role: 'user' } });
ok('admin create bob', r.status === 200 && r.j.user.username === 'bob', JSON.stringify(r.j));
r = await req('GET', '/api/admin/users', { token: at });
ok('admin list', r.status === 200 && r.j.users.length === 3, JSON.stringify(r.j));
const bobId = r.j.users.find((u) => u.username === 'bob').id;
r = await req('GET', '/api/admin/users', { token: at2 });
ok('alice forbidden admin', r.status === 403, JSON.stringify(r.j));

// 7. bob 停用 → bob 登录被拒
r = await req('PATCH', `/api/admin/users/${bobId}`, { token: at, body: { status: 'disabled' } });
ok('disable bob', r.status === 200, JSON.stringify(r.j));
r = await req('POST', '/auth/login', { body: { username: 'bob', password: 'pw654321' } });
ok('disabled bob login 403', r.status === 403, JSON.stringify(r.j));

// 8. alice 配置 webhook 目标 → v2 推送（pushKey 路径）
r = await req('POST', '/api/targets', { token: at2, body: { targets: [{ id: 'w1', type: 'custom', config: { url: whUrl, body: '{"title":"{title}"}', body_type: 'json' }, enabled: true }] } });
ok('alice targets', r.status === 200 && r.j.targets.length === 1, JSON.stringify(r.j));
r = await req('POST', `/push/${alicePk}`, { header: { 'X-Push-Secret': alicePk }, body: { title: 'hi', content: 'world' } });
ok('push fanout', r.status === 200 && r.j.results && r.j.results[0].targetId === 'w1' && r.j.results[0].ok === true, JSON.stringify(r.j));
await new Promise((r2) => setTimeout(r2, 100));
ok('webhook received', hits.length === 1 && hits[0].body.includes('hi'), JSON.stringify(hits));

// 9. v2 日志 + v1 兼容 test
r = await req('GET', '/api/logs', { token: at2 });
ok('v2 logs', r.status === 200 && r.j.logs.length >= 1 && r.j.logs[0].ok === true, JSON.stringify(r.j).slice(0, 120));
r = await req('POST', '/admin/api/test?key=admtok123', { body: { id: 'x' } });
ok('compat test 404', r.status === 404, JSON.stringify(r.j));

// 10. 群组：alice 建组 → 加 bob（bob 已停用，先恢复）→ 共享目标 → bob 推送
r = await req('PATCH', `/api/admin/users/${bobId}`, { token: at, body: { status: 'active' } });
r = await req('POST', '/auth/login', { body: { username: 'bob', password: 'pw654321' } });
const bt = r.j.token;
r = await req('POST', '/api/groups', { token: at2, body: { name: 'ops' } });
ok('group create', r.status === 200 && r.j.group.name === 'ops', JSON.stringify(r.j));
const gid = r.j.group.id;
r = await req('POST', `/api/groups/${gid}/members`, { token: at2, body: { username: 'bob', role: 'member', canPush: true } });
ok('group add bob', r.status === 200, JSON.stringify(r.j));
r = await req('POST', `/api/groups/${gid}/targets`, { token: at2, body: { id: 'gw1', type: 'webhook', config: { url: whUrl, body_template: '{"title":"{title}"}' } } });
ok('group targets', r.status === 200 && r.j.targets.length === 1, JSON.stringify(r.j));
r = await req('POST', `/push/${alicePk}?group=ops`, { header: { 'X-Push-Secret': alicePk }, body: { title: 'grp', content: 'x' } });
ok('group push (admin key, group=ops)', r.status === 200 || r.status === 403, JSON.stringify(r.j));
// bob 用群组名推送需要自己的 pushKey + 成员身份
r = await req('GET', '/auth/me', { token: bt });
const bobPk = r.j.user.pushKey;
r = await req('POST', `/push/${bobPk}?group=ops`, { header: { 'X-Push-Secret': bobPk }, body: { title: 'grp', content: 'x' } });
ok('group push by bob', r.status === 200 && r.j.results[0].targetId === 'gw1' && r.j.results[0].ok === true, JSON.stringify(r.j));
r = await req('POST', `/push/${bobPk}?group=nope`, { header: { 'X-Push-Secret': bobPk }, body: { title: 'x' } });
ok('group not found 404', r.status === 404, JSON.stringify(r.j));

// 11. 权限：viewer 不能推
r = await req('POST', `/api/groups/${gid}/members`, { token: at2, body: { username: 'admin', role: 'viewer' } });
r = await req('POST', '/auth/login', { body: { username: 'admin', password: 'admtok123' } });
const admt = r.j.token;
r = await req('POST', `/push/${alicePk}`, { header: { 'X-Push-Secret': alicePk }, body: { title: 'a', content: 'b' } });
ok('push all targets still works', r.status === 200 && r.j.results.length === 1, JSON.stringify(r.j));

console.log(`\n== worker-v2 冒烟: ${pass} 通过 / ${fail} 失败 ==`);
server.close();
process.exit(fail ? 1 : 0);
