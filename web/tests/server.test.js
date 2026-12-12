'use strict';
/**
 * 《逐鹿中原》联机服务端测试（node:test + node:assert/strict，零依赖）。
 *
 * 运行：node --test D:/桌游设计/逐鹿中原/web/tests/
 *
 * ============================ 设计说明（重要） ============================
 * server.js 由 web-dev 并行开发，导出的启动方式未定，本文件用 bootServer()
 * 兼容以下 5 种形态，任一种成立即可测：
 *
 *   1) module.exports = { start(opts) -> {url, close()} }     （根目录开桌项目的形态）
 *   2) module.exports = { createServer(opts) -> http.Server }
 *   3) module.exports = { createApp(opts)  -> {server, ...} } 或直接 http.Server
 *   4) module.exports = function(opts) -> http.Server
 *   5) 以上都不成立 → spawn 子进程 `node server.js`，用 PORT 环境变量指定端口，
 *      轮询 /api/health（或 /）直到就绪，t.after 里 kill
 *
 * 断言分层：
 *   - 「服务能起来 + 静态首页」为**硬要求**，必测
 *   - 具体路由的字段名/错误码按 task-2 描述里的契约断言，但**每个路由各自独立**
 *     成一个 test，某条路由没实现只红它自己，不连累其他用例
 * ==========================================================================
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const net = require('node:net');
const path = require('node:path');
const { spawn } = require('node:child_process');

const SERVER_PATH = path.join(__dirname, '..', 'server.js');

/* ============================================================
 * 1. 启动适配层
 * ============================================================ */

let serverModule = null;
let serverLoadError = null;
try {
  // eslint-disable-next-line global-require, import/no-dynamic-require
  serverModule = require(SERVER_PATH);
} catch (err) {
  serverLoadError = err;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 找一个空闲端口（给 spawn 子进程模式用） */
function findFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

/** 轮询 HTTP，直到返回任意状态码（说明端口已 listen） */
async function waitForHttp(url, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url, { method: 'GET' });
      await res.text();
      return true;
    } catch (err) {
      lastError = err;
      await sleep(120);
    }
  }
  throw new Error(`等待 ${url} 就绪超时：${lastError && lastError.message}`);
}

/** 等一个 http.Server 真正 listen 完 */
function listenAndGetUrl(server, port = 0, host = '127.0.0.1') {
  return new Promise((resolve, reject) => {
    if (server.listening) {
      const addr = server.address();
      resolve(`http://${host}:${addr.port}`);
      return;
    }
    server.once('error', reject);
    server.listen(port, host, () => {
      const addr = server.address();
      resolve(`http://${host}:${addr.port}`);
    });
  });
}

/**
 * 统一启动入口。返回 { url, close() }。
 * 失败时抛出的错误信息会包含「server.js 导出形态」诊断，便于 web-dev 修正。
 */
async function bootServer() {
  assert.ok(
    serverModule,
    'server.js 无法加载：' +
      (serverLoadError && serverLoadError.message) +
      '\n（服务端尚未就绪时本文件用例会失败，这是预期行为）'
  );

  const mod = serverModule;
  const describe = () =>
    `server.js 的导出形态不被识别：typeof=${typeof mod}，keys=${
      mod && typeof mod === 'object' ? Object.keys(mod).join(', ') || '(空)' : '-'
    }\n期望导出 start(opts) / createServer(opts) / createApp(opts) / 一个函数，` +
    `或至少有可执行的 server.js 能被 spawn。`;

  /** 不管 start() 返回什么形状，都能拿到 http.Server 并优雅关闭 */
  const makeCloser = (app) => async () => {
    if (!app) return;
    if (typeof app.close === 'function') return app.close();
    const srv = app.server && typeof app.server.close === 'function'
      ? app.server
      : typeof app.listen === 'function'
        ? app
        : null;
    if (!srv) return;
    await new Promise((resolve) => {
      srv.close(() => resolve());
      // SSE 长连接会让 close() 一直等下去，测试收尾时强制断开
      if (typeof srv.closeAllConnections === 'function') setTimeout(() => srv.closeAllConnections(), 0);
    });
  };

  const urlOf = (app) => {
    if (app && typeof app.url === 'string') return app.url;
    const srv = app && (app.server || app);
    const addr = srv && typeof srv.address === 'function' ? srv.address() : null;
    if (addr && addr.port) return `http://127.0.0.1:${addr.port}`;
    return null;
  };

  // 形态 1：{ start(opts) -> { server, host, port, url } }
  if (mod && typeof mod.start === 'function') {
    const app = await mod.start({ port: 0, host: '127.0.0.1' });
    const url = urlOf(app);
    if (url) return { url, close: makeCloser(app) };
    throw new Error(`start(opts) 的返回值无法识别：${JSON.stringify(Object.keys(app || {}))}\n${describe()}`);
  }

  // 形态 2/3：createServer / createApp
  for (const name of ['createServer', 'createApp', 'create', 'makeServer']) {
    if (typeof mod[name] === 'function') {
      const made = await mod[name]({ port: 0, host: '127.0.0.1' });
      if (made && typeof made.close === 'function' && made.url) {
        return { url: made.url, close: async () => made.close() };
      }
      const server = made && typeof made.listen === 'function' ? made : made && made.server;
      if (server && typeof server.listen === 'function') {
        const url = await listenAndGetUrl(server, 0);
        return { url, close: async () => new Promise((r) => server.close(() => r())) };
      }
      throw new Error(`${name}(opts) 的返回值无法识别：${JSON.stringify(Object.keys(made || {}))}\n${describe()}`);
    }
  }

  // 形态 4：导出的就是一个函数
  if (typeof mod === 'function') {
    const made = await mod({ port: 0, host: '127.0.0.1' });
    if (made && typeof made.close === 'function' && made.url) {
      return { url: made.url, close: async () => made.close() };
    }
    if (made && typeof made.listen === 'function') {
      const url = await listenAndGetUrl(made, 0);
      return { url, close: async () => new Promise((r) => made.close(() => r())) };
    }
    throw new Error(`导出的函数返回值无法识别\n${describe()}`);
  }

  // 形态 5：spawn 子进程
  const port = await findFreePort();
  const child = spawn(process.execPath, [SERVER_PATH], {
    cwd: path.join(__dirname, '..'),
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1' },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk) => {
    stdout += chunk.toString();
  });
  child.stderr.on('data', (chunk) => {
    stderr += chunk.toString();
  });
  let exited = null;
  child.on('exit', (code, signal) => {
    exited = { code, signal };
  });

  const url = `http://127.0.0.1:${port}`;
  try {
    await waitForHttp(`${url}/api/health`, 15000).catch(() => waitForHttp(`${url}/`, 8000));
  } catch (err) {
    child.kill();
    throw new Error(
      `spawn 方式启动 server.js 失败（端口 ${port}）。\nstdout:\n${stdout}\nstderr:\n${stderr}\nexit:${JSON.stringify(exited)}\n${err.message}`
    );
  }

  return {
    url,
    close: async () => {
      if (exited) return;
      child.kill();
      // 给它 3s 优雅退出，超时就硬杀
      for (let i = 0; i < 30 && !exited; i += 1) await sleep(100);
      if (!exited) {
        try {
          child.kill('SIGKILL');
        } catch (err) {
          /* 忽略 */
        }
      }
    },
  };
}

/** 起服务并在测试结束后自动关闭 */
async function createApp(t) {
  const app = await bootServer();
  t.after(async () => {
    try {
      await app.close();
    } catch (err) {
      /* 关闭失败不掩盖测试结论 */
    }
  });
  return app;
}

/* ============================================================
 * 2. HTTP 请求辅助
 * ============================================================ */

async function request(app, method, pathname, options = {}) {
  const { token, body, rawBody, headers = {} } = options;
  const init = { method, headers: { ...headers } };
  if (token) init.headers.Authorization = `Bearer ${token}`;
  if (rawBody !== undefined) {
    init.headers['Content-Type'] = 'application/json';
    init.body = rawBody;
  } else if (body !== undefined) {
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const res = await fetch(app.url + pathname, init);
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch (err) {
    data = text;
  }
  return { status: res.status, data, text, headers: res.headers };
}

/** 创建会话，断言拿到 token */
async function newSession(app, name) {
  const res = await request(app, 'POST', '/api/session', { body: { name } });
  assert.equal(
    res.status,
    200,
    `POST /api/session 应返回 200，实际 ${res.status}：${res.text}`
  );
  assert.ok(res.data && typeof res.data === 'object', `会话响应应是 JSON 对象，实际：${res.text}`);
  assert.equal(typeof res.data.token, 'string', `会话响应应含 token 字符串，实际：${res.text}`);
  assert.ok(res.data.token.length > 0, 'token 不能为空');
  assert.ok(res.data.player && typeof res.data.player === 'object', `应含 player 对象，实际：${res.text}`);
  return res.data;
}

/** 建房，返回 room 对象（兼容 {room} 与直接返回 room 两种） */
async function createRoom(app, session, options = {}) {
  const res = await request(app, 'POST', '/api/rooms', {
    token: session.token,
    body: { name: options.name || '测试房', trigger: options.trigger, ...options.body },
  });
  assert.equal(res.status, 200, `POST /api/rooms 应返回 200，实际 ${res.status}：${res.text}`);
  const room = res.data && res.data.room ? res.data.room : res.data;
  assert.ok(room && typeof room === 'object', `建房响应应含 room，实际：${res.text}`);
  assert.equal(typeof room.code, 'string', `room 应含 6 位房间码，实际：${res.text}`);
  return room;
}

async function joinRoom(app, session, code, extra = {}) {
  return request(app, 'POST', `/api/rooms/${code}/join`, { token: session.token, body: extra });
}

async function startRoom(app, session, code) {
  return request(app, 'POST', `/api/rooms/${code}/start`, { token: session.token });
}

async function sendAction(app, session, code, action) {
  return request(app, 'POST', `/api/rooms/${code}/action`, {
    token: session.token,
    body: { action },
  });
}

async function getState(app, session, code) {
  const url = `/api/rooms/${code}/state?token=${encodeURIComponent(session.token)}`;
  return request(app, 'GET', url);
}

/* ---------------- SSE 客户端 ---------------- */

function parseSseFrame(raw) {
  const event = { event: 'message', data: '' };
  for (const line of raw.split('\n')) {
    if (line.startsWith('event:')) event.event = line.slice(6).trim();
    else if (line.startsWith('data:')) event.data += line.slice(5);
  }
  try {
    event.json = JSON.parse(event.data);
  } catch (err) {
    event.json = null;
  }
  return event;
}

async function openSse(app, code, token) {
  const controller = new AbortController();
  const url = `${app.url}/api/rooms/${code}/stream?token=${encodeURIComponent(token)}`;
  const res = await fetch(url, { headers: { Accept: 'text/event-stream' }, signal: controller.signal });
  if (!res.ok) {
    const text = await res.text();
    controller.abort();
    const err = new Error(`SSE 连接失败：${res.status} ${text}`);
    err.status = res.status;
    throw err;
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  const client = {
    controller,
    buffer: '',
    queue: [],
    ended: false,
    abort() {
      try {
        reader.cancel().catch(() => {});
      } catch (err) {
        /* 忽略 */
      }
      try {
        controller.abort();
      } catch (err) {
        /* 忽略 */
      }
    },
    async pull() {
      try {
        const chunk = await reader.read();
        if (chunk.done) {
          client.ended = true;
          return;
        }
        client.buffer += decoder.decode(chunk.value, { stream: true });
        let index;
        while ((index = client.buffer.indexOf('\n\n')) >= 0) {
          const raw = client.buffer.slice(0, index);
          client.buffer = client.buffer.slice(index + 2);
          const frame = parseSseFrame(raw);
          if (frame.data === '' && frame.event === 'message') continue; // 心跳注释行
          client.queue.push(frame);
        }
      } catch (err) {
        client.ended = true;
        throw err;
      }
    },
    /** 取下一个事件，跳过心跳（ping）与握手（hello）帧 */
    async nextEvent(timeoutMs = 8000, { skip = ['ping', 'hello'] } = {}) {
      const deadline = Date.now() + timeoutMs;
      for (;;) {
        while (client.queue.length > 0) {
          const frame = client.queue.shift();
          if (skip.includes(frame.event)) continue;
          return frame;
        }
        const remain = deadline - Date.now();
        if (remain <= 0) throw new Error('等待 SSE 事件超时');
        let timer = null;
        const timeout = new Promise((resolve) => {
          timer = setTimeout(() => resolve('timeout'), remain);
        });
        const outcome = await Promise.race([client.pull().then(() => 'data'), timeout]);
        if (timer) clearTimeout(timer);
        if (outcome === 'timeout') throw new Error('等待 SSE 事件超时');
        if (client.ended && client.queue.length === 0) {
          throw new Error('SSE 流已结束，未收到预期事件');
        }
      }
    },
  };
  return client;
}

/* ============================================================
 * 3. 测试：静态资源与首页
 * ============================================================ */

test('服务能启动：GET / 返回 200 且是 HTML', async (t) => {
  const app = await createApp(t);
  const res = await fetch(`${app.url}/`);
  assert.equal(res.status, 200, `GET / 应返回 200，实际 ${res.status}`);
  const type = res.headers.get('content-type') || '';
  assert.match(type, /text\/html/i, `GET / 的 Content-Type 应是 text/html，实际「${type}」`);
  const html = await res.text();
  assert.ok(html.length > 0, '首页不能为空');
  assert.match(html, /<html|<!doctype/i, '首页应是完整的 HTML 文档');
});

test('静态资源：/app.js 与 /style.css 可取（若已提供）', async (t) => {
  const app = await createApp(t);
  // 首页里引用的静态文件都应能取到；取不到说明前端没接上
  const index = await fetch(`${app.url}/`);
  const html = await index.text();
  const refs = [];
  for (const match of html.matchAll(/(?:src|href)\s*=\s*["']([^"']+)["']/gi)) {
    const ref = match[1];
    if (ref.startsWith('http') || ref.startsWith('//') || ref.startsWith('#') || ref.startsWith('data:')) continue;
    refs.push(ref.startsWith('/') ? ref : `/${ref}`);
  }
  // 首页至少应引用一个脚本，否则前端无逻辑
  assert.ok(
    refs.some((r) => r.endsWith('.js')),
    `首页应引用至少一个 .js（这是纯前端应用，没有脚本就没法玩）。首页引用的资源：${JSON.stringify(refs)}`
  );

  for (const ref of refs) {
    const res = await fetch(`${app.url}${ref}`);
    assert.equal(res.status, 200, `首页引用的静态资源 ${ref} 应可取，实际 ${res.status}`);
    await res.text();
  }
});

test('未知路径返回 404 而不是崩溃', async (t) => {
  const app = await createApp(t);
  const res = await fetch(`${app.url}/no-such-file-qa.txt`);
  assert.equal(res.status, 404, `未知静态路径应返回 404，实际 ${res.status}`);
  await res.text();

  const api = await request(app, 'GET', '/api/no-such-endpoint');
  assert.ok(
    api.status === 404 || api.status === 405,
    `未知 API 应返回 404/405，实际 ${api.status}：${api.text}`
  );
});

/* ============================================================
 * 4. 测试：会话
 * ============================================================ */

test('POST /api/session：返回 token 与 player，昵称被 trim', async (t) => {
  const app = await createApp(t);
  const session = await newSession(app, '  张三  ');
  assert.equal(
    session.player.name,
    '张三',
    `昵称应被 trim，实际「${session.player.name}」`
  );
  assert.ok(session.player.id, 'player 应有 id');

  // 两个会话的 token 必须不同
  const other = await newSession(app, '李四');
  assert.notEqual(other.token, session.token, '不同会话的 token 必须不同');
});

test('POST /api/session：昵称长度限制 1–16 字符', async (t) => {
  const app = await createApp(t);
  // 17 个汉字：要么拒绝（4xx），要么截断到 16 字，都不能原样接受
  const tooLong = await request(app, 'POST', '/api/session', {
    body: { name: '一'.repeat(17) },
  });
  if (tooLong.status === 200 && tooLong.data && tooLong.data.player) {
    const accepted = tooLong.data.player.name;
    assert.ok(
      Array.from(accepted).length <= 16,
      `17 字昵称若被接受应截断到 16 字，实际「${accepted}」(${Array.from(accepted).length} 字)`
    );
  } else {
    assert.ok(
      tooLong.status >= 400 && tooLong.status < 500,
      `超长昵称应返回 4xx，实际 ${tooLong.status}：${tooLong.text}`
    );
  }

  // 空昵称：允许 4xx 拒绝，或分配默认名（「玩家####」）
  const empty = await request(app, 'POST', '/api/session', { body: { name: '   ' } });
  if (empty.status === 200) {
    const name = empty.data && empty.data.player && empty.data.player.name;
    assert.equal(typeof name, 'string', `空昵称若被接受应分配默认名，实际：${empty.text}`);
    assert.ok(name.trim().length >= 1, `默认名不能为空，实际「${name}」`);
  } else {
    assert.ok(
      empty.status >= 400 && empty.status < 500,
      `空昵称应返回 4xx 或分配默认名，实际 ${empty.status}：${empty.text}`
    );
  }
});

/* ============================================================
 * 5. 测试：鉴权
 * ============================================================ */

test('鉴权：无 token / 伪造 token 一律拒绝', async (t) => {
  const app = await createApp(t);

  // 无 token 建房
  const noToken = await request(app, 'POST', '/api/rooms', { body: { name: '黑房' } });
  assert.ok(
    noToken.status === 401 || noToken.status === 403,
    `无 token 建房应被拒绝（401/403），实际 ${noToken.status}：${noToken.text}`
  );

  // 伪造 token
  const fakeToken = 'deadbeef'.repeat(4);
  const fake = await request(app, 'POST', '/api/rooms', {
    token: fakeToken,
    body: { name: '黑房' },
  });
  assert.ok(
    fake.status === 401 || fake.status === 403,
    `伪造 token 建房应被拒绝（401/403），实际 ${fake.status}：${fake.text}`
  );

  // 伪造 token 读房间列表
  const fakeList = await request(app, 'GET', '/api/rooms', { token: fakeToken });
  assert.ok(
    fakeList.status === 401 || fakeList.status === 403 || fakeList.status === 200,
    `伪造 token 读列表不应 5xx，实际 ${fakeList.status}`
  );

  // 任何鉴权失败都必须是 4xx，不能是 5xx
  for (const res of [noToken, fake]) {
    assert.ok(res.status < 500, `鉴权失败不应返回 5xx，实际 ${res.status}：${res.text}`);
  }
});

/* ============================================================
 * 6. 测试：房间生命周期
 * ============================================================ */

test('建房：房间码 6 位且字符集正确，房主是创建者', async (t) => {
  const app = await createApp(t);
  const host = await newSession(app, '房主');
  const room = await createRoom(app, host, { name: '逐鹿局', trigger: 7 });

  assert.match(
    room.code,
    /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$/,
    `房间码应是 6 位、字符集 ABCDEFGHJKLMNPQRSTUVWXYZ23456789（不含 I/O/0/1），实际「${room.code}」`
  );

  // 公开房间列表应能看到
  const list = await request(app, 'GET', '/api/rooms', { token: host.token });
  assert.equal(list.status, 200, `GET /api/rooms 应返回 200，实际 ${list.status}：${list.text}`);
  const rooms = list.data && Array.isArray(list.data.rooms) ? list.data.rooms : Array.isArray(list.data) ? list.data : null;
  assert.ok(rooms, `房间列表响应应含 rooms 数组，实际：${list.text.slice(0, 300)}`);
  assert.ok(
    rooms.some((entry) => entry && entry.code === room.code),
    `刚建的公开房间应出现在列表里，实际列表：${JSON.stringify(rooms.map((r) => r && r.code))}`
  );
});

test('加入房间：第二个玩家加入后 state 里能看到两人', async (t) => {
  const app = await createApp(t);
  const host = await newSession(app, '房主');
  const guest = await newSession(app, '客人');
  const room = await createRoom(app, host);
  const joined = await joinRoom(app, guest, room.code);
  assert.equal(joined.status, 200, `加入房间应返回 200，实际 ${joined.status}：${joined.text}`);

  const state = await getState(app, host, room.code);
  assert.equal(state.status, 200, `GET state 应返回 200，实际 ${state.status}：${state.text}`);
  const payload = state.data && state.data.room ? state.data.room : state.data;
  assert.ok(payload, `state 响应应有内容，实际：${state.text}`);
  const text = JSON.stringify(payload);
  assert.ok(text.includes('房主'), `state 里应能看到房主昵称：${text.slice(0, 400)}`);
  assert.ok(text.includes('客人'), `state 里应能看到客人昵称：${text.slice(0, 400)}`);
});

test('开始对局：房主可开始，非房主被拒', async (t) => {
  const app = await createApp(t);
  const host = await newSession(app, '房主');
  const room = await createRoom(app, host);

  // 凑满 3 人（说明书 3–6 人）
  const others = [];
  for (let i = 0; i < 2; i += 1) {
    const p = await newSession(app, `玩家${i + 2}`);
    const j = await joinRoom(app, p, room.code);
    assert.equal(j.status, 200, `玩家${i + 2} 加入失败（${j.status}）：${j.text}`);
    others.push(p);
  }

  // 非房主开始 → 拒绝
  const notHost = await startRoom(app, others[0], room.code);
  assert.ok(
    notHost.status === 403 || notHost.status === 400,
    `非房主开始对局应被拒绝（403/400），实际 ${notHost.status}：${notHost.text}`
  );
  assert.ok(notHost.status < 500, `非房主开始不应 5xx，实际 ${notHost.status}`);

  // 房主开始 → 成功
  const started = await startRoom(app, host, room.code);
  assert.equal(started.status, 200, `房主开始对局应返回 200，实际 ${started.status}：${started.text}`);

  const state = await getState(app, host, room.code);
  assert.equal(state.status, 200, `开局后读 state 应 200，实际 ${state.status}：${state.text}`);
  const payload = state.data && state.data.room ? state.data.room : state.data;
  const text = JSON.stringify(payload);
  // 开局后应出现对局字段：回合、州郡、手牌
  assert.ok(
    /turnSeat|"round"|board|州郡/.test(text),
    `开局后 state 应含对局信息（turnSeat/board 等），实际：${text.slice(0, 600)}`
  );
});

test('人数不足时不能开始对局（3 人下限）', async (t) => {
  const app = await createApp(t);
  const host = await newSession(app, '孤单房主');
  const room = await createRoom(app, host);
  const res = await startRoom(app, host, room.code);
  assert.ok(
    res.status >= 400 && res.status < 500,
    `只有 1 人时应拒绝开始（图纸要求 3–6 人），实际 ${res.status}：${res.text}`
  );
});

test('action：转发给引擎，非法 action 返回 4xx 而非 500', async (t) => {
  const app = await createApp(t);
  const host = await newSession(app, '房主');
  const room = await createRoom(app, host);
  // 座位按加入顺序分配：host=0，下面的玩家=1、2
  const bySeat = { 0: host };
  for (let i = 0; i < 2; i += 1) {
    const p = await newSession(app, `玩家${i + 2}`);
    const j = await joinRoom(app, p, room.code);
    assert.equal(j.status, 200, `玩家${i + 2} 加入失败（${j.status}）：${j.text}`);
    bySeat[i + 1] = p;
  }
  const started = await startRoom(app, host, room.code);
  assert.equal(started.status, 200, `开始时失败：${started.text}`);

  // 找出当前该谁行动（引擎随机起始玩家，不能假设是座位 0）
  const stateRes = await getState(app, host, room.code);
  const payload = stateRes.data && stateRes.data.room ? stateRes.data.room : stateRes.data;
  const gameView = payload && (payload.gameView || payload.view);
  assert.ok(gameView, `开局后应有 gameView，实际：${JSON.stringify(payload).slice(0, 400)}`);
  const turnSeat = gameView.turnSeat;
  assert.ok(Number.isInteger(turnSeat) && turnSeat >= 0, `gameView.turnSeat 应是合法座位，实际 ${turnSeat}`);
  const actor = bySeat[turnSeat];
  assert.ok(actor, `找不到座位 ${turnSeat} 对应的会话（bySeat 键：${Object.keys(bySeat)}）`);

  // 合法动作：结束回合 → 200
  const ok = await sendAction(app, actor, room.code, { type: 'endTurn' });
  assert.equal(ok.status, 200, `合法 action（endTurn）应返回 200，实际 ${ok.status}：${ok.text}`);

  // 非当前回合的座位做主动行动 → 引擎拒绝 → 服务端应透传 4xx
  // 注意：上面 endTurn 已推进回合，必须重新读取当前 turnSeat
  const after = await getState(app, host, room.code);
  const afterPayload = after.data && after.data.room ? after.data.room : after.data;
  const afterView = afterPayload && (afterPayload.gameView || afterPayload.view);
  assert.ok(afterView, `endTurn 后应有 gameView，实际：${JSON.stringify(afterPayload).slice(0, 400)}`);
  const nowTurn = afterView.turnSeat;
  const wrongSeat = (nowTurn + 1) % 3;
  const wrongActor = bySeat[wrongSeat];
  const wrong = await sendAction(app, wrongActor, room.code, { type: 'endTurn' });
  assert.ok(
    wrong.status >= 400 && wrong.status < 500,
    `非当前回合的 action（活动座位 ${nowTurn}，冒名 ${wrongSeat}）应返回 4xx，实际 ${wrong.status}：${wrong.text}`
  );

  // 非法 action 类型：必须 4xx，绝不能 5xx（引擎返回 error 应被规范转成 400）
  const invalid = await sendAction(app, actor, room.code, { type: '完全不存在的动作类型' });
  assert.ok(
    invalid.status >= 400 && invalid.status < 500,
    `引擎拒绝的 action 应转成 4xx，实际 ${invalid.status}：${invalid.text}`
  );

  // 缺 type 的 action → 4xx BAD_ACTION
  const noType = await sendAction(app, actor, room.code, { foo: 1 });
  assert.ok(
    noType.status >= 400 && noType.status < 500,
    `缺 type 的 action 应返回 4xx，实际 ${noType.status}：${noType.text}`
  );
});

test('action：不存在的房间返回 404', async (t) => {
  const app = await createApp(t);
  const host = await newSession(app, '房主');
  const res = await sendAction(app, host, 'ZZZZZZ', { type: 'endTurn' });
  assert.equal(res.status, 404, `不存在的房间应返回 404，实际 ${res.status}：${res.text}`);
});

test('state：无 token 访问被拒绝', async (t) => {
  const app = await createApp(t);
  const host = await newSession(app, '房主');
  const room = await createRoom(app, host);

  const res = await request(app, 'GET', `/api/rooms/${room.code}/state`);
  assert.ok(
    res.status === 401 || res.status === 403,
    `无 token 读 state 应被拒绝（401/403），实际 ${res.status}：${res.text}`
  );
});

test('chat：能发消息，非法文本被拒', async (t) => {
  const app = await createApp(t);
  const host = await newSession(app, '房主');
  const room = await createRoom(app, host);

  const ok = await request(app, 'POST', `/api/rooms/${room.code}/chat`, {
    token: host.token,
    body: { text: '你好' },
  });
  if (ok.status === 404) {
    // 聊天接口可选，未实现时跳过（但要说明）
    assert.fail(`chat 接口未实现：${ok.text}`);
  }
  assert.equal(ok.status, 200, `发聊天应返回 200，实际 ${ok.status}：${ok.text}`);

  const empty = await request(app, 'POST', `/api/rooms/${room.code}/chat`, {
    token: host.token,
    body: { text: '   ' },
  });
  assert.ok(
    empty.status >= 400 && empty.status < 500,
    `空聊天文本应返回 4xx，实际 ${empty.status}：${empty.text}`
  );
});

/* ============================================================
 * 7. 测试：SSE
 * ============================================================ */

test('SSE：连上后能收到首帧 room 事件', async (t) => {
  const app = await createApp(t);
  const host = await newSession(app, '房主');
  const room = await createRoom(app, host);

  const sse = await openSse(app, room.code, host.token);
  t.after(() => sse.abort());

  const first = await sse.nextEvent(8000);
  assert.equal(
    first.event,
    'room',
    `SSE 首帧应为 room 事件，实际「${first.event}」，data：${first.data.slice(0, 300)}`
  );
  assert.ok(first.json && typeof first.json === 'object', `room 事件 data 应是 JSON，实际：${first.data.slice(0, 300)}`);
  const text = JSON.stringify(first.json);
  assert.ok(
    text.includes(room.code),
    `首帧应含房间码 ${room.code}，实际：${text.slice(0, 400)}`
  );
});

test('SSE：房间状态变化会推送新的 room 事件', async (t) => {
  const app = await createApp(t);
  const host = await newSession(app, '房主');
  const guest = await newSession(app, '客人');
  const room = await createRoom(app, host);

  const sse = await openSse(app, room.code, host.token);
  t.after(() => sse.abort());

  const first = await sse.nextEvent(8000);
  assert.equal(first.event, 'room', 'SSE 首帧应为 room 事件');

  // 触发变化：别人加入
  const joined = await joinRoom(app, guest, room.code);
  assert.equal(joined.status, 200, `加入房间失败：${joined.text}`);

  const next = await sse.nextEvent(8000);
  assert.equal(next.event, 'room', `状态变化应推送 room 事件，实际「${next.event}」`);
  assert.ok(next.json, 'push 的事件 data 应是 JSON');
  assert.ok(
    JSON.stringify(next.json).includes('客人'),
    `推送内容应包含新加入的玩家昵称，实际：${JSON.stringify(next.json).slice(0, 400)}`
  );
});

test('SSE：伪造 token 建流被拒绝', async (t) => {
  const app = await createApp(t);
  const host = await newSession(app, '房主');
  const room = await createRoom(app, host);

  const res = await fetch(
    `${app.url}/api/rooms/${room.code}/stream?token=${encodeURIComponent('deadbeef'.repeat(4))}`
  );
  await res.text();
  assert.ok(
    res.status === 401 || res.status === 403,
    `伪造 token 的 SSE 应被拒绝（401/403），实际 ${res.status}`
  );
});

/* ============================================================
 * 8. 测试：健壮性
 * ============================================================ */

test('健壮性：非法 JSON / 超大 body / 路径穿越都不崩', async (t) => {
  const app = await createApp(t);
  const host = await newSession(app, '房主');

  // 非法 JSON
  const badJson = await request(app, 'POST', '/api/rooms', {
    token: host.token,
    rawBody: '{not valid json',
  });
  assert.ok(
    badJson.status >= 400 && badJson.status < 500,
    `非法 JSON 应返回 4xx，实际 ${badJson.status}：${badJson.text}`
  );

  // 路径穿越不能读到工作区外的文件
  for (const traversal of ['/%2e%2e/package.json', '/..%2Fpackage.json', '/%2e%2e%2fserver.js']) {
    const res = await fetch(`${app.url}${traversal}`);
    const body = await res.text();
    assert.ok(res.status < 500, `路径穿越 ${traversal} 不应 5xx，实际 ${res.status}`);
    assert.ok(
      !body.includes('"dependencies"') && !body.includes('module.exports'),
      `路径穿越 ${traversal} 泄漏了源码文件内容`
    );
  }

  // 服务仍然存活
  const health = await request(app, 'GET', '/api/rooms', { token: host.token });
  assert.ok(health.status < 500, `经过异常输入后服务应仍可用，实际 ${health.status}`);
});

/* ============================================================
 * 观战：不占座、不能操作、能入座、有人数上限
 * ============================================================ */

function roomOf(res) {
  return res.data && res.data.room ? res.data.room : res.data;
}

test('观战：加入后不占座（playerCount 不变、isSpectator=true、cut 在观战名单里）', async (t) => {
  const app = await createApp(t);
  const host = await newSession(app, '房主');
  const fan = await newSession(app, '看客');
  const room = await createRoom(app, host);

  const before = roomOf(await getState(app, host, room.code));
  const joined = await joinRoom(app, fan, room.code, { asSpectator: true });
  assert.equal(joined.status, 200, `观战加入应 200，实际 ${joined.status}：${joined.text}`);
  assert.equal(joined.data.spectator, true, `响应应标明 spectator=true：${joined.text}`);
  const jr = roomOf(joined);
  assert.equal(jr.me.isSpectator, true, '观战者 me.isSpectator 应为 true');
  assert.equal(jr.me.seat, -1, '观战者不应占座位（seat 为 -1）');

  const after = roomOf(await getState(app, host, room.code));
  assert.equal(after.config.playerCount, before.config.playerCount, '观战者不该让玩家人数 +1');
  assert.equal(after.config.spectatorCount, before.config.spectatorCount + 1, '观战人数应 +1');
  const spec = (after.members || []).find((m) => m.name === '看客');
  assert.ok(spec && spec.isSpectator === true, `成员表里应有观战身份：${JSON.stringify(after.members)}`);
});

test('观战：不能出牌/结束回合（403 SPECTATOR）', async (t) => {
  const app = await createApp(t);
  const host = await newSession(app, '房主');
  const room = await createRoom(app, host);
  for (let i = 0; i < 2; i += 1) {
    const p = await newSession(app, `玩家${i + 2}`);
    assert.equal((await joinRoom(app, p, room.code)).status, 200);
  }
  const fan = await newSession(app, '看客');
  await joinRoom(app, fan, room.code, { asSpectator: true });
  assert.equal((await startRoom(app, host, room.code)).status, 200, '开局应成功');

  for (const action of [{ type: 'endTurn' }, { type: 'discard', cardIds: [] }, { type: 'draw' }]) {
    const res = await sendAction(app, fan, room.code, action);
    assert.equal(res.status, 403, `观战者执行 ${action.type} 应 403，实际 ${res.status}：${res.text}`);
    assert.equal(res.data.code, 'SPECTATOR', `错误码应是 SPECTATOR：${res.text}`);
  }

  // 但发言是允许的：观战者能聊，只是不能动牌
  const chat = await request(app, 'POST', `/api/rooms/${room.code}/chat`, {
    token: fan.token,
    body: { text: '打得漂亮' },
  });
  assert.equal(chat.status, 200, `观战者发言应 200，实际 ${chat.status}：${chat.text}`);
});

test('观战：大厅里能「入座」，入座后拿到真实座位并成为玩家', async (t) => {
  const app = await createApp(t);
  const host = await newSession(app, '房主');
  const fan = await newSession(app, '看客');
  const room = await createRoom(app, host);
  await joinRoom(app, fan, room.code, { asSpectator: true });

  const sat = await request(app, 'POST', `/api/rooms/${room.code}/sit`, { token: fan.token });
  assert.equal(sat.status, 200, `观战入座应 200，实际 ${sat.status}：${sat.text}`);
  const r = roomOf(sat);
  assert.equal(r.me.isSpectator, false, '入座后 isSpectator 应为 false');
  assert.ok(Number.isInteger(r.me.seat) && r.me.seat >= 0, `入座后应有合法座位，实际 ${r.me.seat}`);
  assert.equal(r.config.playerCount, 2, '玩家人数应变成 2');
  assert.equal(r.config.spectatorCount, 0, '观战人数应回归 0');

  // 幂等：再点一次不报错、也不多占座
  const again = await request(app, 'POST', `/api/rooms/${room.code}/sit`, { token: fan.token });
  assert.equal(again.status, 200, `已在座再入座应仍 200，实际 ${again.status}：${again.text}`);
  assert.equal(roomOf(again).config.playerCount, 2, '重复入座不该多出玩家');
});

test('观战：对局开始后不能再入座（NOT_LOBBY）', async (t) => {
  const app = await createApp(t);
  const host = await newSession(app, '房主');
  const room = await createRoom(app, host);
  for (let i = 0; i < 2; i += 1) {
    const p = await newSession(app, `玩家${i + 2}`);
    await joinRoom(app, p, room.code);
  }
  const fan = await newSession(app, '看客');
  await joinRoom(app, fan, room.code, { asSpectator: true });
  await startRoom(app, host, room.code);

  const sat = await request(app, 'POST', `/api/rooms/${room.code}/sit`, { token: fan.token });
  assert.equal(sat.status, 400, `对局中入座应 400，实际 ${sat.status}：${sat.text}`);
  assert.equal(sat.data.code, 'NOT_LOBBY', `错误码应是 NOT_LOBBY：${sat.text}`);
});

test('观战：最多 10 人，第 11 个进不来（ROOM_FULL）', async (t) => {
  const app = await createApp(t);
  const host = await newSession(app, '房主');
  const room = await createRoom(app, host);
  for (let i = 1; i <= 10; i += 1) {
    const s = await newSession(app, `看客${i}`);
    const j = await joinRoom(app, s, room.code, { asSpectator: true });
    assert.equal(j.status, 200, `第 ${i} 个观战者应能进，实际 ${j.status}：${j.text}`);
  }
  const extra = await newSession(app, '第十一位');
  const j = await joinRoom(app, extra, room.code, { asSpectator: true });
  assert.equal(j.status, 400, `第 11 个观战者应被拒，实际 ${j.status}：${j.text}`);
  assert.equal(j.data.code, 'ROOM_FULL', `错误码应是 ROOM_FULL：${j.text}`);
});
