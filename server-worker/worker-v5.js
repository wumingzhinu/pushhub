const DEFAULT_TITLE = '推送通知';
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type,Authorization,X-Admin-Key',
};

const json = (data, status = 200, extra = {}) =>
  new Response(JSON.stringify(data, null, 2), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS, ...extra },
  });

const text = (s, status = 200, extra = {}) =>
  new Response(s, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', ...CORS, ...extra } });

function b64(bytes) {
  let s = '';
  const CH = 0x8000;
  for (let i = 0; i < bytes.length; i += CH) {
    s += String.fromCharCode.apply(null, bytes.subarray(i, i + CH));
  }
  return btoa(s);
}

function b64FromArrayBuffer(buf) {
  return b64(new Uint8Array(buf));
}

async function hmacSha256B64(keyStr, dataStr) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw', enc.encode(keyStr), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(dataStr));
  return b64FromArrayBuffer(sig);
}

/** 纯 JS MD5（企业微信 image 消息必须带 md5，WebCrypto 不支持 MD5） */
function md5(bytes) {
  const S = [
    7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
    5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
    4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
    6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
  ];
  const K = new Uint32Array(64);
  for (let i = 0; i < 64; i++) K[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 4294967296) >>> 0;

  const len = bytes.length;
  const bitLen = len * 8;
  const total = (((len + 8) >> 6) + 1) << 6;
  const padded = new Uint8Array(total);
  padded.set(bytes);
  padded[len] = 0x80;
  const dv = new DataView(padded.buffer);
  dv.setUint32(total - 8, bitLen >>> 0, true);
  dv.setUint32(total - 4, Math.floor(bitLen / 4294967296), true);

  let a0 = 0x67452301, b0 = 0xefcdab89, c0 = 0x98badcfe, d0 = 0x10325476;
  const w = new Uint32Array(16);
  for (let off = 0; off < total; off += 64) {
    const v = new DataView(padded.buffer, off, 64);
    for (let i = 0; i < 16; i++) w[i] = v.getUint32(i * 4, true);
    let A = a0, B = b0, C = c0, D = d0;
    for (let i = 0; i < 64; i++) {
      let F, g;
      if (i < 16) { F = (B & C) | (~B & D); g = i; }
      else if (i < 32) { F = (D & B) | (~D & C); g = (5 * i + 1) % 16; }
      else if (i < 48) { F = B ^ C ^ D; g = (3 * i + 5) % 16; }
      else { F = C ^ (B | ~D); g = (7 * i) % 16; }
      F = (F + A + K[i] + w[g]) >>> 0;
      A = D; D = C; C = B;
      B = (B + (((F << S[i]) | (F >>> (32 - S[i]))) >>> 0)) >>> 0;
    }
    a0 = (a0 + A) >>> 0; b0 = (b0 + B) >>> 0; c0 = (c0 + C) >>> 0; d0 = (d0 + D) >>> 0;
  }
  const out = new Uint8Array(16);
  const ov = new DataView(out.buffer);
  ov.setUint32(0, a0, true); ov.setUint32(4, b0, true);
  ov.setUint32(8, c0, true); ov.setUint32(12, d0, true);
  return [...out].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function postJson(url, obj, headers = {}, method = 'POST') {
  const r = await fetch(url, {
    method,
    headers: { 'Content-Type': 'application/json', ...headers },
    body: method === 'GET' ? undefined : JSON.stringify(obj),
  });
  const body = await r.text();
  return { status: r.status, ok: r.ok, body };
}

async function postForm(url, obj, method = 'POST') {
  const fd = new FormData();
  for (const [k, v] of Object.entries(obj)) if (v !== undefined && v !== null) fd.append(k, String(v));
  const r = await fetch(url, { method, body: fd });
  const body = await r.text();
  return { status: r.status, ok: r.ok, body };
}

function clip(s, n = 300) {
  s = String(s ?? '').replace(/\s+/g, ' ').trim();
  return s.length > n ? s.slice(0, n) + '...' : s;
}

// Uint8Array -> base64（分块避免 apply 参数过多导致栈溢出）
function bytesToBase64(bytes) {
  let bin = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK));
  }
  return btoa(bin);
}

// ============================ 平台适配器 ============================

/**
 * 每个适配器：
 *   label    界面显示名
 *   fields   配置字段定义（管理界面据此渲染表单）
 *   image    'native' | 'url' | false  —— 图片支持方式
 *   send(cfg, msg, ctx) -> {ok, detail}
 *     msg: {title, content, text, image:{bytes,mime,filename}|null}
 *     ctx: {origin, hostImage(bytes,mime)->url|null}
 */
const ADAPTERS = {
  wecom_bot: {
    label: '企业微信机器人',
    image: 'native',
    fields: [
      { key: 'webhook', label: 'Webhook 地址', required: true, ph: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=xxx' },
    ],
    async send(cfg, msg) {
      const r1 = await postJson(cfg.webhook, { msgtype: 'markdown', markdown: { content: msg.text } });
      const j1 = safeJson(r1.body);
      if (j1 && j1.errcode !== 0) return { ok: false, detail: '文本 ' + clip(r1.body) };
      if (msg.image) {
        const r2 = await postJson(cfg.webhook, {
          msgtype: 'image',
          image: { base64: b64(msg.image.bytes), md5: md5(msg.image.bytes) },
        });
        const j2 = safeJson(r2.body);
        if (j2 && j2.errcode !== 0) return { ok: false, detail: '文本OK / 图片 ' + clip(r2.body) };
        return { ok: true, detail: '文本+图片' };
      }
      return { ok: true, detail: '文本' };
    },
  },

  wecom_app: {
    label: '企业微信应用',
    image: 'native',
    fields: [
      { key: 'corpid', label: '企业 ID (corpid)', required: true },
      { key: 'corpsecret', label: '应用密钥 (corpsecret)', required: true },
      { key: 'agentid', label: '应用 AgentId', required: true },
      { key: 'touser', label: '接收人', ph: '@all 或 用户账号，多个用 | 分隔', def: '@all' },
    ],
    async send(cfg, msg) {
      const tk = safeJson((await fetch(
        `https://qyapi.weixin.qq.com/cgi-bin/gettoken?corpid=${encodeURIComponent(cfg.corpid)}&corpsecret=${encodeURIComponent(cfg.corpsecret)}`
      ).then((r) => r.text())));
      if (!tk || !tk.access_token) return { ok: false, detail: '取 token 失败 ' + clip(JSON.stringify(tk)) };
      const at = tk.access_token;
      const r1 = await postJson(`https://qyapi.weixin.qq.com/cgi-bin/message/send?access_token=${at}`, {
        touser: cfg.touser || '@all', msgtype: 'text', agentid: Number(cfg.agentid), text: { content: msg.text },
      });
      const j1 = safeJson(r1.body);
      if (j1 && j1.errcode !== 0) return { ok: false, detail: clip(r1.body) };
      if (msg.image) {
        const fd = new FormData();
        fd.append('media', new Blob([msg.image.bytes], { type: msg.image.mime }), msg.image.filename);
        const up = safeJson(await (await fetch(
          `https://qyapi.weixin.qq.com/cgi-bin/media/upload?access_token=${at}&type=image`,
          { method: 'POST', body: fd }
        )).text());
        if (!up || !up.media_id) return { ok: true, detail: '文本OK / 图片上传失败' };
        const r2 = await postJson(`https://qyapi.weixin.qq.com/cgi-bin/message/send?access_token=${at}`, {
          touser: cfg.touser || '@all', msgtype: 'image', agentid: Number(cfg.agentid), image: { media_id: up.media_id },
        });
        const j2 = safeJson(r2.body);
        if (j2 && j2.errcode !== 0) return { ok: true, detail: '文本OK / 图片 ' + clip(r2.body) };
        return { ok: true, detail: '文本+图片' };
      }
      return { ok: true, detail: '文本' };
    },
  },

  qq_official: {
    label: 'QQ 机器人（官方 API 私聊）',
    image: false,
    fields: [
      { key: 'appid', label: '机器人 AppID', required: true },
      { key: 'client_secret', label: '机器人 ClientSecret', required: true },
      { key: 'openid', label: '接收人 openid（私聊）', required: true, ph: '用户在该机器人下的 openid，从机器人收到的事件里取' },
    ],
    async send(cfg, msg) {
      // 与三月七小助手 QqBotNotifier 的做法一致：先换 token，再发 C2C 主动消息，
      // 不带 msg_id/msg_seq（主动消息不需要被动回复字段）；正文上限 2000 字。
      const appid = String(cfg.appid || '').trim();
      const clientSecret = String(cfg.client_secret || '').trim();
      const openid = String(cfg.openid || '').trim();
      if (!appid || !clientSecret || !openid) return { ok: false, detail: '缺少 appid / client_secret / openid' };
      const tk = await postJson('https://bots.qq.com/app/getAppAccessToken', { appId: appid, clientSecret });
      const tj = safeJson(tk.body);
      if (!tj || !tj.access_token) return { ok: false, detail: '取 token 失败 ' + clip(tk.body) };
      let content = msg.text || '';
      if (content.length > 2000) content = content.slice(0, 1999) + '…';
      const r = await postJson(
        `https://api.sgroup.qq.com/v2/users/${encodeURIComponent(openid)}/messages`,
        { content, msg_type: 0 },
        { Authorization: `QQBot ${tj.access_token}` }
      );
      const j = safeJson(r.body);
      // 业务错误可能随 HTTP 200 返回（响应体带 code），与取 token 时同理按 code 判失败
      if (!r.ok || (j && j.code)) return { ok: false, detail: clip(r.body) };
      return { ok: true, detail: '文本' };
    },
  },

  dingtalk_bot: {
    label: '钉钉机器人',
    image: 'url',
    fields: [
      { key: 'webhook', label: 'Webhook 地址', required: true, ph: 'https://oapi.dingtalk.com/robot/send?access_token=xxx' },
      { key: 'secret', label: '加签密钥', ph: '安全设置选「加签」时填，其余留空' },
    ],
    async send(cfg, msg, ctx) {
      let url = cfg.webhook;
      if (cfg.secret) {
        const ts = Date.now();
        const sign = await hmacSha256B64(cfg.secret, `${ts}\n${cfg.secret}`);
        url += `&timestamp=${ts}&sign=${encodeURIComponent(sign)}`;
      }
      let md = msg.text;
      if (msg.image) {
        const u = await ctx.hostImage(msg.image.bytes, msg.image.mime);
        if (u) md += `\n\n![](${u})`;
      }
      const r = await postJson(url, { msgtype: 'markdown', markdown: { title: msg.title || DEFAULT_TITLE, text: md } });
      const j = safeJson(r.body);
      if (j && j.errcode !== 0) return { ok: false, detail: clip(r.body) };
      return { ok: true, detail: msg.image ? 'markdown(含图片链接)' : 'markdown' };
    },
  },

  feishu_bot: {
    label: '飞书机器人',
    image: false,
    fields: [
      { key: 'webhook', label: 'Webhook 地址', required: true, ph: 'https://open.feishu.cn/open-apis/bot/v2/hook/xxx' },
      { key: 'secret', label: '签名校验密钥', ph: '开启「签名校验」时填，否则留空' },
    ],
    async send(cfg, msg) {
      const body = { msg_type: 'text', content: { text: msg.text } };
      if (cfg.secret) {
        const ts = Math.floor(Date.now() / 1000);
        body.timestamp = String(ts);
        body.sign = await hmacSha256B64(`${ts}\n${cfg.secret}`, '');
      }
      const r = await postJson(cfg.webhook, body);
      const j = safeJson(r.body);
      if (j && j.code !== 0 && j.StatusCode !== 0) return { ok: false, detail: clip(r.body) };
      return { ok: true, detail: '文本' };
    },
  },

  telegram: {
    label: 'Telegram',
    image: 'native',
    fields: [
      { key: 'token', label: 'Bot Token', required: true, ph: '123456:ABC-DEF...' },
      { key: 'chat_id', label: 'Chat / 用户 / 群组 ID', required: true },
      { key: 'thread_id', label: 'Topics 群组 thread_id（可选）' },
    ],
    async send(cfg, msg) {
      const base = `https://api.telegram.org/bot${cfg.token}`;
      const r1 = await postJson(`${base}/sendMessage`, {
        chat_id: cfg.chat_id, text: msg.text, disable_web_page_preview: true,
        ...(cfg.thread_id ? { message_thread_id: Number(cfg.thread_id) } : {}),
      });
      const j1 = safeJson(r1.body);
      if (j1 && j1.ok === false) return { ok: false, detail: clip(r1.body) };
      if (msg.image) {
        const fd = new FormData();
        fd.append('chat_id', String(cfg.chat_id));
        if (cfg.thread_id) fd.append('message_thread_id', String(cfg.thread_id));
        fd.append('photo', new Blob([msg.image.bytes], { type: msg.image.mime }), msg.image.filename);
        const r2 = await fetch(`${base}/sendPhoto`, { method: 'POST', body: fd });
        const j2 = safeJson(await r2.text());
        if (j2 && j2.ok === false) return { ok: true, detail: '文本OK / 图片失败' };
        return { ok: true, detail: '文本+图片' };
      }
      return { ok: true, detail: '文本' };
    },
  },

  bark: {
    label: 'Bark (iOS)',
    image: 'url',
    fields: [
      { key: 'key', label: 'device key', required: true },
      { key: 'base_url', label: '自建服务地址（可选）', ph: '默认 https://api.day.app' },
      { key: 'group', label: '分组名（可选）', def: DEFAULT_TITLE },
      { key: 'sound', label: '铃声（可选）' },
      { key: 'level', label: '中断级别（可选）', ph: 'active / timeSensitive / critical' },
    ],
    async send(cfg, msg, ctx) {
      const base = (cfg.base_url || 'https://api.day.app').replace(/\/+$/, '');
      const body = { device_key: cfg.key, title: msg.title || DEFAULT_TITLE, body: msg.content || '' };
      if (cfg.group) body.group = cfg.group;
      if (cfg.sound) body.sound = cfg.sound;
      if (cfg.level) body.level = cfg.level;
      if (msg.image) {
        const u = await ctx.hostImage(msg.image.bytes, msg.image.mime);
        if (u) body.image = u;
      }
      const r = await postJson(`${base}/push`, body);
      const j = safeJson(r.body);
      if (j && j.code !== 200) return { ok: false, detail: clip(r.body) };
      return { ok: true, detail: body.image ? '文本+图片' : '文本' };
    },
  },

  serverchan: {
    label: 'Server酱·Turbo',
    image: false,
    fields: [{ key: 'sendkey', label: 'SendKey', required: true, ph: 'SCT...' }],
    async send(cfg, msg) {
      const r = await postForm(`https://sctapi.ftqq.com/${cfg.sendkey}.send`, {
        title: msg.title || DEFAULT_TITLE, desp: msg.content || '',
      });
      const j = safeJson(r.body);
      if (j && j.code !== 0) return { ok: false, detail: clip(r.body) };
      return { ok: true, detail: '文本' };
    },
  },

  serverchan3: {
    label: 'Server酱³',
    image: false,
    fields: [
      { key: 'url', label: '发送地址', required: true, ph: 'https://<uid>.push.ft07.com/send/<sendkey>.send' },
    ],
    async send(cfg, msg) {
      const r = await postForm(cfg.url, { title: msg.title || DEFAULT_TITLE, desp: msg.content || '' });
      const j = safeJson(r.body);
      if (j && j.code !== 0) return { ok: false, detail: clip(r.body) };
      return { ok: true, detail: '文本' };
    },
  },

  pushplus: {
    label: 'PushPlus',
    image: false,
    fields: [
      { key: 'token', label: 'Token', required: true },
      { key: 'topic', label: '群组编码（可选）' },
      { key: 'template', label: '模板', def: 'markdown', ph: 'html / txt / markdown' },
    ],
    async send(cfg, msg) {
      const body = {
        token: cfg.token, title: msg.title || DEFAULT_TITLE,
        content: msg.content || msg.text, template: cfg.template || 'markdown',
      };
      if (cfg.topic) body.topic = cfg.topic;
      const r = await postJson('https://www.pushplus.plus/send', body);
      const j = safeJson(r.body);
      if (j && j.code !== 200) return { ok: false, detail: clip(r.body) };
      return { ok: true, detail: '文本' };
    },
  },

  pushdeer: {
    label: 'PushDeer',
    image: false,
    fields: [
      { key: 'pushkey', label: 'PushKey', required: true },
      { key: 'url', label: '自建服务地址（可选）', ph: '默认 https://api2.pushdeer.com' },
    ],
    async send(cfg, msg) {
      const base = (cfg.url || 'https://api2.pushdeer.com').replace(/\/+$/, '');
      const r = await postForm(`${base}/message/push`, {
        pushkey: cfg.pushkey, text: msg.title || DEFAULT_TITLE, desp: msg.content || '',
      });
      const j = safeJson(r.body);
      if (j && j.code !== 0) return { ok: false, detail: clip(r.body) };
      return { ok: true, detail: '文本' };
    },
  },

  gotify: {
    label: 'Gotify',
    image: false,
    fields: [
      { key: 'url', label: '服务地址', required: true, ph: 'https://gotify.example.com' },
      { key: 'token', label: '应用 Token', required: true },
      { key: 'priority', label: '优先级 1-10', def: '5' },
    ],
    async send(cfg, msg) {
      const base = cfg.url.replace(/\/+$/, '');
      const r = await postJson(`${base}/message?token=${encodeURIComponent(cfg.token)}`, {
        title: msg.title || DEFAULT_TITLE, message: msg.content || '',
        priority: Number(cfg.priority || 5),
      });
      if (!r.ok) return { ok: false, detail: clip(r.body) };
      return { ok: true, detail: '文本' };
    },
  },

  discord: {
    label: 'Discord',
    image: 'native',
    fields: [
      { key: 'webhook', label: 'Webhook URL', required: true, ph: 'https://discord.com/api/webhooks/...' },
      { key: 'username', label: '自定义用户名（可选）' },
    ],
    async send(cfg, msg) {
      if (msg.image) {
        const fd = new FormData();
        fd.append('payload_json', JSON.stringify({
          content: msg.text,
          ...(cfg.username ? { username: cfg.username } : {}),
        }));
        fd.append('files[0]', new Blob([msg.image.bytes], { type: msg.image.mime }), msg.image.filename);
        const r = await fetch(cfg.webhook, { method: 'POST', body: fd });
        if (!r.ok) return { ok: false, detail: clip(await r.text()) };
        return { ok: true, detail: '文本+图片' };
      }
      const r = await postJson(cfg.webhook, {
        content: msg.text, ...(cfg.username ? { username: cfg.username } : {}),
      });
      if (!r.ok) return { ok: false, detail: clip(r.body) };
      return { ok: true, detail: '文本' };
    },
  },

  ntfy: {
    label: 'ntfy',
    image: 'url',
    fields: [
      { key: 'url', label: '服务地址', required: true, def: 'https://ntfy.sh' },
      { key: 'topic', label: 'Topic', required: true },
      { key: 'token', label: '访问令牌（可选，私有 Topic）' },
    ],
    async send(cfg, msg, ctx) {
      const base = cfg.url.replace(/\/+$/, '');
      const headers = {
        Title: encodeURIComponent(msg.title || DEFAULT_TITLE),
        'Content-Type': 'text/plain; charset=utf-8',
      };
      if (cfg.token) headers.Authorization = `Bearer ${cfg.token}`;
      if (msg.image) {
        const u = await ctx.hostImage(msg.image.bytes, msg.image.mime);
        if (u) headers.Attach = u;
      }
      const r = await fetch(`${base}/${encodeURIComponent(cfg.topic)}`, {
        method: 'POST', headers, body: msg.text,
      });
      if (!r.ok) return { ok: false, detail: clip(await r.text()) };
      return { ok: true, detail: '文本' };
    },
  },

  wxpusher: {
    label: 'WxPusher',
    image: false,
    fields: [
      { key: 'appToken', label: 'appToken', required: true, ph: 'AT_xxx' },
      { key: 'uids', label: 'UID', required: true, ph: 'UID_xxx，多个用英文逗号分隔' },
    ],
    async send(cfg, msg) {
      const uids = cfg.uids.split(',').map((s) => s.trim()).filter(Boolean);
      const r = await postJson('https://wxpusher.zjiecode.com/api/send/message', {
        appToken: cfg.appToken, content: msg.text, summary: msg.title || DEFAULT_TITLE,
        contentType: 1, uids,
      });
      const j = safeJson(r.body);
      if (j && j.code !== 1000) return { ok: false, detail: clip(r.body) };
      return { ok: true, detail: '文本' };
    },
  },

  custom: {
    label: '通用转发（自定义 HTTP）',
    image: 'url',
    fields: [
      { key: 'url', label: '目标地址', required: true },
      { key: 'method', label: '请求方法', def: 'POST', ph: 'GET / POST / PUT' },
      { key: 'headers', label: 'Headers (JSON)', ph: '{"Authorization":"Bearer xxx"}' },
      { key: 'body', label: 'Body 模板', ph: '{"msg":"{title}: {content}","img":"{image}"}  占位符：{title} {content} {text} {image} {image_base64} {image_name}，留空则发 {title,content}' },
      { key: 'body_type', label: 'Body 类型', def: 'json', ph: 'json / text' },
      { key: 'with_image', label: '默认载荷附带图片链接', def: '1', ph: 'Body 模板留空时生效：1 附带 image_url，0 关闭' },
    ],
    async send(cfg, msg, ctx) {
      const method = (cfg.method || 'POST').toUpperCase();
      const img = msg.image || null;
      const rawBody = String(cfg.body || '');

      // 惰性转换：只有模板里真的用到对应占位符时才做（base64 对大图开销显著）
      let imgUrl = '';
      if (img && rawBody.includes('{image}') && ctx) {
        imgUrl = (await ctx.hostImage(img.bytes, img.mime)) || '';
      }
      const imgB64 = (img && rawBody.includes('{image_base64}')) ? bytesToBase64(img.bytes) : '';

      const tpl = (s) => String(s)
        .split('{title}').join(msg.title || '')
        .split('{content}').join(msg.content || '')
        .split('{text}').join(msg.text || '')
        .split('{image_base64}').join(imgB64)
        .split('{image_name}').join((img && img.filename) || '')
        .split('{image}').join(imgUrl);

      let headers = {};
      if (cfg.headers) { try { headers = JSON.parse(tpl(cfg.headers)); } catch { headers = {}; } }

      if (!cfg.body) {
        const payload = { title: msg.title, content: msg.content };
        let extra = '';
        if (img && String(cfg.with_image ?? '1') !== '0' && ctx) {
          const u = await ctx.hostImage(img.bytes, img.mime);
          if (u) { payload.image_url = u; extra = ' · 含图片链接'; }
        }
        if ((cfg.body_type || 'json') === 'text') {
          let textBody = tpl('{title}\n{content}');
          if (payload.image_url) textBody += '\n' + payload.image_url;
          // GET 不能带 body，否则 Workers 的 fetch 会直接抛异常
          const r = await fetch(cfg.url, {
            method,
            headers: { 'Content-Type': 'text/plain; charset=utf-8', ...headers },
            body: method === 'GET' ? undefined : textBody,
          });
          if (!r.ok) return { ok: false, detail: clip(await r.text()) };
          return { ok: true, detail: 'text' + extra };
        }
        const r = await postJson(cfg.url, payload, headers, method);
        if (!r.ok) return { ok: false, detail: clip(r.body) };
        return { ok: true, detail: 'json · ' + clip(r.body, 160) + extra };
      }

      const rendered = tpl(rawBody);
      const isJson = (cfg.body_type || 'json') === 'json';
      // 预校验：标题/正文里的引号或换行会把 JSON 模板渲染坏。与其把非法载荷
      // 发给目标再收到一个含糊的 400，不如在这里给出可执行的提示。
      if (isJson && rendered.trim() && safeJson(rendered) === null) {
        return {
          ok: false,
          detail: 'Body 模板渲染后不是合法 JSON（{title}/{content} 里可能含引号或换行）；'
            + '可改用 body_type=text，或去掉模板里的 {text}',
        };
      }
      const r = await fetch(cfg.url, {
        method,
        headers: isJson ? { 'Content-Type': 'application/json', ...headers } : headers,
        body: method === 'GET' ? undefined : rendered,
      });
      if (!r.ok) return { ok: false, detail: clip(await r.text()) };
      return { ok: true, detail: 'custom · ' + clip(await r.text(), 160) };
    },
  },
};

function safeJson(s) {
  try { return JSON.parse(s); } catch { return null; }
}

// ============================ 配置与日志 ============================

const KEY_CONFIG = 'config';
const KEY_LOGS = 'logs';

const DEFAULT_SETTINGS = { hostImage: true, imageTtl: 3600, maxLogs: 50 };

async function loadConfig(env) {
  let cfg = null;
  if (env.KV) {
    cfg = await env.KV.get(KEY_CONFIG, 'json');
  }
  if (!cfg && env.TARGETS) {
    try { cfg = { targets: JSON.parse(env.TARGETS), settings: {} }; } catch { /* ignore */ }
  }
  cfg = cfg || { targets: [], settings: {} };
  cfg.targets = Array.isArray(cfg.targets) ? cfg.targets : [];
  cfg.settings = { ...DEFAULT_SETTINGS, ...(cfg.settings || {}) };
  return cfg;
}

async function saveConfig(env, cfg) {
  if (!env.KV) throw new Error('未绑定 KV 命名空间，无法保存配置（请改用 TARGETS 环境变量）');
  await env.KV.put(KEY_CONFIG, JSON.stringify(cfg));
}

async function appendLog(env, record) {
  if (!env.KV) return;
  const cfg = await loadConfig(env);
  const logs = (await env.KV.get(KEY_LOGS, 'json')) || [];
  logs.unshift(record);
  await env.KV.put(KEY_LOGS, JSON.stringify(logs.slice(0, cfg.settings.maxLogs || 50)));
}

// ============================ 载荷解析 ============================

/**
 * 把入站请求归一化成 {title, content, text, image}
 * 兼容：JSON / multipart / urlencoded / GET query
 */
async function parseIncoming(request) {
  const url = new URL(request.url);
  const ct = (request.headers.get('Content-Type') || '').toLowerCase();
  let title = '', content = '', image = null;
  let extraTargets = null, extraGroups = null;

  const fromBase64 = (s, mime) => {
    try {
      const bin = atob(String(s).replace(/^data:[^,]+,/, '').replace(/\s+/g, ''));
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      if (!bytes.length) return null;
      const m = /^data:(image\/[a-z0-9.+-]+)/i.exec(String(s)) || [];
      return { bytes, mime: mime || m[1] || 'image/png', filename: 'image.png' };
    } catch { return null; }
  };

  const normContent = (v) => Array.isArray(v) ? v.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join('\n') : (v == null ? '' : String(v));

  if (request.method === 'GET') {
    title = url.searchParams.get('title') || url.searchParams.get('text') || '';
    content = url.searchParams.get('content') || url.searchParams.get('desp') || '';
  } else if (ct.includes('multipart/form-data') || ct.includes('application/x-www-form-urlencoded')) {
    const fd = await request.formData();
    title = normContent(fd.get('title'));
    content = normContent(fd.get('content'));
    const f = fd.get('image') || fd.get('img') || fd.get('file');
    if (f && typeof f === 'object' && typeof f.arrayBuffer === 'function') {
      const buf = await f.arrayBuffer();
      if (buf.byteLength) {
        image = {
          bytes: new Uint8Array(buf),
          mime: f.type || 'image/png',
          filename: f.name || 'image.png',
        };
      }
    }
    if (!title && !content) {
      const alt = fd.get('message') || fd.get('text') || fd.get('msg');
      if (alt) content = normContent(alt);
    }
  } else {
    const raw = await request.text();
    let data = safeJson(raw);
    if (data === null) {
      // 不是 JSON，当纯文本处理
      title = '';
      content = raw;
    } else {
      if (typeof data === 'string' || Array.isArray(data)) {
        content = normContent(data);
      } else {
        if (Array.isArray(data.targets)) extraTargets = data.targets.map(String);
        if (Array.isArray(data.targetGroups)) extraGroups = data.targetGroups.map(String);
        title = normContent(data.title ?? data.Title ?? data.subject ?? data.msg_title ?? '');
        content = normContent(data.content ?? data.Content ?? data.desp ?? data.message ?? data.body ?? data.msg ?? '');
        if (!title && !content && data.text != null) content = normContent(data.text);
        if (!title && !content) {
          // 未识别出任何已知字段时，只有原始载荷里确实含字面内容才回落到原文。
          // 否则空对象 {} 或纯结构字符会被当成一条消息推出去。
          const stripped = String(raw).replace(/[{}\[\]",:\s]/g, '');
          if (stripped.length > 0) content = String(raw).trim();
        }
        const imgField = data.image ?? data.Image ?? data.img ?? data.image_base64;
        if (typeof imgField === 'string' && imgField.length > 32) {
          image = fromBase64(imgField, data.image_mime);
        }
      }
    }
    if (!title && !content) {
      const q = url.searchParams;
      title = q.get('title') || '';
      content = q.get('content') || '';
    }
  }

  const text = [title, content].filter((s) => s && s.trim()).join('\n');
  return { title, content, text, image, targets: extraTargets, targetGroups: extraGroups };
}

// ============================ 扇出 ============================

async function fanOut(env, msg, origin) {
  const cfg = await loadConfig(env);
  const targets = cfg.targets.filter((t) => t.enabled !== false);
  const hosted = [];

  // 发送端未提供标题时统一兜底。放在扇出入口而不是逐个适配器里，是为了让
  // 「通用转发」的默认载荷也能带上标题（它不做 title 兜底，会原样发出空串）。
  // 刻意不重算 msg.text —— 正文保持发送端原样，不会凭空多出一行标题。
  if (!msg.title) msg.title = DEFAULT_TITLE;

  const ctx = {
    origin,
    async hostImage(bytes, mime) {
      if (!cfg.settings.hostImage || !env.KV) return null;
      try {
        const id = crypto.randomUUID().replace(/-/g, '').slice(0, 20);
        const ext = (mime.split('/')[1] || 'png').replace('jpeg', 'jpg').split('+')[0];
        const key = `img:${id}.${ext}`;
        await env.KV.put(key, bytes, { expirationTtl: Math.max(60, cfg.settings.imageTtl || 3600) });
        hosted.push(key);
        return `${origin}/i/${id}.${ext}`;
      } catch { return null; }
    },
  };

  const results = await Promise.allSettled(
    targets.map(async (t) => {
      const ad = ADAPTERS[t.type];
      if (!ad) return { name: t.name, type: t.type, ok: false, detail: '未知类型 ' + t.type };
      try {
        const r = await ad.send(t.config || {}, msg, ctx);
        return { name: t.name || ad.label, type: t.type, ok: !!r.ok, detail: r.detail || '' };
      } catch (e) {
        return { name: t.name || ad.label, type: t.type, ok: false, detail: '异常 ' + String(e && e.message || e) };
      }
    })
  );

  const out = results.map((r) => (r.status === 'fulfilled' ? r.value : { ok: false, detail: 'rejected ' + String(r.reason) }));
  const okCount = out.filter((r) => r.ok).length;

  return {
    out,
    summary: { total: out.length, ok: okCount, failed: out.length - okCount },
    hosted,
  };
}

// ============================ v2 多账号运行时 ============================


// ============================ v2 多账号运行时 ============================
// KV 键设计（docs/ARCHITECTURE.md §6）：
//   meta / user:{id} / uname:{username小写} / upk:{pushKey} / uck:{compatKey}
//   config:{userId} / log:{userId} / sess:{sha256(token)} / useridx
//   group:{id} / gm:{groupId} / gt:{groupId} / gidx
// 注：EdgeOne KV key 仅允许字母数字下划线，适配层把 ':' 改写为 '_'（见 kvKey）。

ADAPTERS.webhook = ADAPTERS.custom; // 别名：自建/Rust 导出的 generic webhook 目标（type=webhook）在 Worker 上直接可用

const PBKDF2_ITER = 50000; // EdgeOne 边缘函数 CPU 限制（50-200ms 口径不一）下的折衷，登记为已知取舍

function kvKey(k) { return k.replace(/:/g, '_'); }
async function kvGet(env, key, type = 'json') { if (!env.KV) return null; return env.KV.get(kvKey(key), type); }
async function kvPut(env, key, val) { if (env.KV) await env.KV.put(kvKey(key), typeof val === 'string' ? val : JSON.stringify(val)); }
async function kvDel(env, key) { if (env.KV) await env.KV.delete(kvKey(key)); }

function hexToBytes(h) { const a = new Uint8Array(h.length / 2); for (let i = 0; i < a.length; i++) a[i] = parseInt(h.substr(i * 2, 2), 16); return a; }
function bytesToHex(b) { return Array.from(b).map((x) => x.toString(16).padStart(2, '0')).join(''); }
function randHex(nBytes) { const b = new Uint8Array(nBytes); crypto.getRandomValues(b); return bytesToHex(b); }
async function sha256Hex(s) { const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)); return bytesToHex(new Uint8Array(d)); }
async function hashPassword(password, saltHex) {
  const km = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: hexToBytes(saltHex), iterations: PBKDF2_ITER }, km, 256);
  return bytesToHex(new Uint8Array(bits));
}

// ---- 用户 ----
async function userById(env, id) { return kvGet(env, 'user:' + id); }
async function userByName(env, name) { const id = await kvGet(env, 'uname:' + name.toLowerCase(), 'text'); return id ? userById(env, id) : null; }
async function userByPushKey(env, k) { const id = await kvGet(env, 'upk:' + k, 'text'); return id ? userById(env, id) : null; }
async function userByCompatKey(env, k) { const id = await kvGet(env, 'uck:' + k, 'text'); return id ? userById(env, id) : null; }
async function saveUser(env, u) {
  await kvPut(env, 'user:' + u.id, u);
  await kvPut(env, 'uname:' + u.username.toLowerCase(), u.id);
  if (u.pushKey) await kvPut(env, 'upk:' + u.pushKey, u.id);
  if (u.compatKey) await kvPut(env, 'uck:' + u.compatKey, u.id);
  const idx = (await kvGet(env, 'useridx')) || [];
  if (!idx.includes(u.id)) { idx.push(u.id); await kvPut(env, 'useridx', idx); }
}
async function listUsers(env) { const idx = (await kvGet(env, 'useridx')) || []; const out = []; for (const id of idx) { const u = await userById(env, id); if (u) out.push(u); } return out; }

function publicUser(u) { return { id: u.id, username: u.username, role: u.role, status: u.status, createdAt: u.createdAt, pushKeyTail: (u.pushKey || '').slice(-4) }; }

// ---- v1 单密钥向下兼容迁移 ----
async function ensureAdmin(env) {
  const t = env.ADMIN_TOKEN;
  if (!t) return null;
  let u = await userByCompatKey(env, t);
  if (u) return u;
  u = await userByName(env, 'admin');
  if (u) { if (!u.compatKey) { u.compatKey = t; await saveUser(env, u); } return u; }
  const legacy = await loadConfig(env); // v1 全局配置迁入 admin 账号
  u = { id: 'u' + randHex(8), username: 'admin', passHash: null, salt: null, role: 'admin', status: 'active',
        pushKey: env.PUSH_SECRET || ('pk' + randHex(16)), compatKey: t, createdAt: Date.now() };
  await saveUser(env, u);
  await kvPut(env, 'config:' + u.id, legacy);
  await kvPut(env, 'meta', { migrated: true, at: Date.now() });
  return u;
}

// ---- 会话 ----
// ---- v6：自包含签名会话（免查新写的 KV 会话键，抗跨节点最终一致延迟）----
let SRV_SECRET = null;
async function serverSecret(env) {
  if (SRV_SECRET) return SRV_SECRET;
  const s = await kvGet(env, 'srvsecret');
  if (s && s.k) { SRV_SECRET = s.k; return SRV_SECRET; }
  const k = randHex(32);
  await kvPut(env, 'srvsecret', { k });
  SRV_SECRET = k;
  return k;
}
async function hmacHex(keyHex, msg) {
  const km = await crypto.subtle.importKey('raw', hexToBytes(keyHex), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', km, new TextEncoder().encode(msg));
  return bytesToHex(new Uint8Array(sig));
}
function parseSessionToken(t) {
  const p = String(t || '').split('.');
  return (p.length === 3 && /^u[0-9a-f]{16}$/.test(p[0]) && /^\d{13,16}$/.test(p[1]) && /^[0-9a-f]{64}$/.test(p[2])) ? p : null;
}
async function authSession(env, request) {
  let h = (request.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '').trim();
  if (!h) {
    const m = (request.headers.get('Cookie') || '').match(/(?:^|;\s*)phs=([A-Za-z0-9._-]+)/);
    if (m) h = m[1];
  }
  if (!h) return null;
  const sp = parseSessionToken(h);
  if (sp) {
    if (Number(sp[1]) < Date.now()) return null;
    const want = await hmacHex(await serverSecret(env), 'phs1.' + sp[0] + '.' + sp[1]);
    if (want !== sp[2]) return null;
    return userById(env, sp[0]);
  }
  const s = await kvGet(env, 'sess:' + await sha256Hex(h));
  if (!s || s.exp < Date.now()) return null;
  return userById(env, s.uid);
}
class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
async function requireUser(env, request) {
  const u = await authSession(env, request);
  if (!u) throw new HttpError(401, 'unauthorized');
  if (u.status !== 'active') throw new HttpError(403, 'account disabled');
  return u;
}

// ---- 账号数据 ----
async function loadUserConfig(env, uid) {
  return (await kvGet(env, 'config:' + uid)) || { targets: [], settings: { ...DEFAULT_SETTINGS } };
}
async function saveUserConfig(env, uid, cfg) { await kvPut(env, 'config:' + uid, cfg); }
async function appendUserLog(env, uid, record) {
  const cfg = await loadUserConfig(env, uid);
  const logs = (await kvGet(env, 'log:' + uid)) || [];
  logs.unshift(record);
  await kvPut(env, 'log:' + uid, logs.slice(0, (cfg.settings && cfg.settings.maxLogs) || 50));
}
async function appendMsg(env, uid, record) {
  const msgs = (await kvGet(env, 'msg:' + uid)) || [];
  msgs.unshift(record);
  await kvPut(env, 'msg:' + uid, msgs.slice(0, 200));
}

/* LLM 智能总结：优先 Workers AI 绑定（变量名 AI，免费额度，无需任何 API key）。
   绑定不存在时返回引导性错误，不影响消息收发主流程。 */
async function llmRun(env, prompt) {
  if (!env.AI) return { ok: false, error: '未配置 LLM：需在 Cloudflare Workers 设置里为本 Worker 添加 Workers AI 绑定（变量名 AI，模型选任意默认即可）。收发消息不受影响；绑定后智能总结立即可用。' };
  const models = ['@cf/openai/gpt-oss-20b', '@cf/meta/llama-3.3-70b-instruct-fp8-fast', '@cf/mistralai/mistral-small-3.1-24b-instruct', '@cf/meta/llama-3.1-8b-instruct-fp8'];
  let lastErr = '';
  for (const model of models) {
    try {
      const out = await env.AI.run(model, { messages: [ { role: 'system', content: '你是推送消息助手。用简体中文输出简洁摘要（不超过300字），绝不复述密钥、令牌、密码或链接中的凭据。' }, { role: 'user', content: prompt } ], max_tokens: 512 });
      const text = out && typeof out.response === 'string' ? out.response : (out && typeof out.result === 'string' ? out.result : '');
      if (text && text.trim()) return { ok: true, summary: text.trim(), model };
      lastErr = '模型返回为空';
    } catch (e) { lastErr = String((e && e.message) || e); }
  }
  return { ok: false, error: 'LLM 调用失败：' + lastErr };
}

async function doLLMSummary(env, u, body) {
  const msgs = (await kvGet(env, 'msg:' + u.id)) || [];
  let picked = [];
  const scope = body && body.scope === 'single' ? 'single' : 'today';
  if (scope === 'single') {
    const m = msgs.find((x) => x.id === body.id);
    if (!m) return { ok: false, error: 'message not found' };
    picked = [m];
  } else {
    const since = Date.now() - 24 * 3600 * 1000;
    picked = msgs.filter((x) => (x.ts || 0) >= since).slice(0, 30);
  }
  if (!picked.length) return { ok: true, summary: '近 24 小时没有推送消息，暂无可总结的内容。', count: 0 };
  let digest = '';
  picked.forEach((m, i) => {
    const rs = m.results || [];
    const okn = rs.filter((r) => r.ok).length;
    digest += '\n[' + (i + 1) + '] ' + new Date(m.ts).toISOString().slice(0, 16).replace('T', ' ') + ' 标题：' + (m.title || '(无标题)') + ' 内容：' + clip(m.content || '(无内容)', 240) + '（投递 ' + okn + '/' + rs.length + ' 成功）';
  });
  const prompt = '以下是用户 PushHub 近24小时收到的推送消息记录，请用简体中文输出简明摘要：先用要点列出值得注意的内容，再用一句话总体概括。不要输出密钥、令牌、密码或链接中的凭据等敏感信息。\n' + digest;
  const r = await llmRun(env, prompt);
  if (!r.ok) return r;
  return { ok: true, summary: r.summary, model: r.model || '', count: picked.length };
}

async function sendAndRecord(env, u, origin, title, content, targetIds, targetGroups) {
  const cfgAll = await loadUserConfig(env, u.id);
  let targets = (cfgAll.targets || []).filter((t) => t.enabled !== false);
  if (Array.isArray(targetIds) && targetIds.length) {
    const wanted = {}; targetIds.forEach((x) => { wanted[x] = 1; });
    targets = targets.filter((t) => wanted[t.id]);
  } else if (Array.isArray(targetGroups) && targetGroups.length) {
    const wg = {}; targetGroups.forEach((x) => { wg[String(x)] = 1; });
    targets = targets.filter((t) => wg[String(t.group || '')]);
  }
  const msg = { title: title || DEFAULT_TITLE, content: content || '', text: (title || DEFAULT_TITLE) + '\n' + (content || ''), image: null };
  const results = await fanOutAccount(env, u, msg, origin, targets);
  await appendMsg(env, u.id, { id: 'm' + Date.now().toString(36) + randHex(3), ts: Date.now(), kind: 'msg', title: clip(msg.title, 200), content: clip(msg.content, 3000), results: results.slice(0, 30) });
  return results;
}

async function fanOutAccount(env, user, msg, origin, targets) {
  const results = [];
  for (const t of targets) {
    const ad = ADAPTERS[t.type];
    let r;
    try { r = ad ? await ad.send(t.config || {}, msg, { origin, hostImage: async () => null }) : { ok: false, detail: 'unknown type: ' + t.type }; }
    catch (e) { r = { ok: false, detail: String((e && e.message) || e) }; }
    results.push({ targetId: t.id, type: t.type, ok: !!r.ok, detail: r.detail || '' });
    await appendUserLog(env, user.id, { id: 'l' + Date.now().toString(36) + randHex(3), ts: Date.now(), targetId: t.id, targetType: t.type, ok: !!r.ok, detail: clip(r.detail || '', 300) });
  }
  const wsubs = await wSubs(env, user.id); // 浏览器订阅：网页控制台也是一个推送目标
  for (const s of wsubs) {
    let r;
    try { r = await sendWebPush(env, s, msg.title || DEFAULT_TITLE, msg.content || msg.body || ''); }
    catch (e) { r = { ok: false, detail: String((e && e.message) || e) }; }
    results.push({ targetId: s.id, type: 'webpush', ok: !!r.ok, detail: r.detail || '' });
    await appendUserLog(env, user.id, { id: 'l' + Date.now().toString(36) + randHex(3), ts: Date.now(), targetId: s.id, targetType: 'webpush', ok: !!r.ok, detail: clip(r.detail || '', 300) });
  }
  return results;
}


// ---- 群组 ----
async function groupById(env, gid) { return kvGet(env, 'group:' + gid); }
async function groupMembers(env, gid) { return (await kvGet(env, 'gm:' + gid)) || []; }
async function groupTargets(env, gid) { return (await kvGet(env, 'gt:' + gid)) || []; }
async function myGroups(env, uid) {
  const gids = (await kvGet(env, 'gidx')) || [];
  const out = [];
  for (const gid of gids) {
    const g = await groupById(env, gid);
    if (!g) continue;
    const m = (await groupMembers(env, gid)).find((x) => x.userId === uid);
    if (g.owner === uid || m) out.push({ id: g.id, name: g.name, owner: g.owner, createdAt: g.createdAt,
      myRole: g.owner === uid ? 'owner' : m.role, canPush: g.owner === uid ? true : !!(m && m.canPush), canManage: g.owner === uid ? true : !!(m && m.canManage) });
  }
  return out;
}

// ---- 路由处理 ----
async function readJson(request) { try { return await request.json(); } catch (_) { return {}; } }
async function handleAuth(env, request, url) {
  const p = url.pathname;
  if (p === '/auth/register' && request.method === 'POST') {
    if (env.ALLOW_REGISTER !== '1') return json({ error: 'registration disabled' }, 403);
    if (env.ADMIN_TOKEN) await ensureAdmin(env); // 先迁移 v1 密钥，避免首个注册者误升 admin
    const b = await readJson(request);
    const username = String(b.username || '').trim(), password = String(b.password || '');
    if (username.length < 2 || password.length < 6) return json({ error: 'username ≥2 字符，password ≥6 字符' }, 400);
    if (await userByName(env, username)) return json({ error: 'username taken' }, 409);
    const idx = (await kvGet(env, 'useridx')) || [];
    const salt = randHex(16);
    const u = { id: 'u' + randHex(8), username, passHash: await hashPassword(password, salt), salt,
      role: idx.length === 0 ? 'admin' : 'user', status: 'active', pushKey: 'pk' + randHex(16), compatKey: null, createdAt: Date.now() };
    await saveUser(env, u);
    return json({ ok: true, user: { id: u.id, username: u.username, role: u.role } });
  }
  if (p === '/auth/login' && request.method === 'POST') {
    const b = await readJson(request);
    let u = await userByName(env, String(b.username || '').trim());
    if (u && !u.passHash && env.ADMIN_TOKEN && String(b.password) === env.ADMIN_TOKEN) { /* 迁移 admin 免密登录 */ }
    else if (!u || !u.passHash || !(await hashPassword(String(b.password || ''), u.salt) === u.passHash)) {
      return json({ error: 'bad credentials' }, 401);
    }
    if (u.status !== 'active') return json({ error: 'account disabled' }, 403);
    const exp = Date.now() + 30 * 86400000;
    const secret = await serverSecret(env);
    const token = u.id + '.' + exp + '.' + await hmacHex(secret, 'phs1.' + u.id + '.' + exp);
    await kvPut(env, 'sess:' + await sha256Hex(token), { uid: u.id, exp }); // 兼容旧会话面
    return json({ ok: true, token, user: { id: u.id, username: u.username, role: u.role, pushKey: u.pushKey } }, 200,
      { 'Set-Cookie': 'phs=' + token + '; HttpOnly; Secure; Path=/; SameSite=Lax; Max-Age=2592000' });
  }
  if (p === '/auth/logout' && request.method === 'POST') {
    const h = (request.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '').trim();
    if (h) await kvDel(env, 'sess:' + await sha256Hex(h));
    return json({ ok: true }, 200, { 'Set-Cookie': 'phs=; HttpOnly; Secure; Path=/; Max-Age=0' });
  }
  if (p === '/auth/me' && request.method === 'GET') {
    const u = await requireUser(env, request);
    return json({ ok: true, user: { ...publicUser(u), pushKey: u.pushKey, hasPassword: !!u.passHash } }); // 本人可见完整 pushKey
  }
  if (p === '/auth/password' && request.method === 'POST') {
    const u = await requireUser(env, request);
    const b = await readJson(request);
    const cur = String(b.currentPassword || ''), nw = String(b.newPassword || '');
    if (nw.length < 6) return json({ error: '新密码至少 6 位' }, 400);
    if (u.passHash) { if (await hashPassword(cur, u.salt) !== u.passHash) return json({ error: '当前密码不正确' }, 401); }
    else if (!env.ADMIN_TOKEN || cur !== env.ADMIN_TOKEN) return json({ error: '当前密码不正确' }, 401);
    u.salt = randHex(16);
    u.passHash = await hashPassword(nw, u.salt);
    await saveUser(env, u);
    return json({ ok: true });
  }
  return null;
}

async function handleAccountData(env, request, url, u) {
  const p = url.pathname;
  const cfg = await loadUserConfig(env, u.id);
  if (p === '/api/state' && request.method === 'GET') {
    const types = {};
    for (const k of Object.keys(ADAPTERS)) types[k] = { label: ADAPTERS[k].label, fields: ADAPTERS[k].fields, image: ADAPTERS[k].image };
    return json({ ok: true, targets: cfg.targets, settings: cfg.settings, types, logs: (await kvGet(env, 'log:' + u.id)) || [], pushPath: '/push/' + (u.pushKey || '').slice(0, 4) + '…' });
  }
  if (p === '/api/targets' && request.method === 'POST') {
    const b = await readJson(request);
    cfg.targets = Array.isArray(b.targets) ? b.targets : cfg.targets;
    await saveUserConfig(env, u.id, cfg);
    return json({ ok: true, targets: cfg.targets });
  }
  if (p === '/api/settings' && request.method === 'POST') {
    const b = await readJson(request);
    cfg.settings = { ...cfg.settings, ...b };
    await saveUserConfig(env, u.id, cfg);
    return json({ ok: true, settings: cfg.settings });
  }
  if (p === '/api/test' && request.method === 'POST') {
    const b = await readJson(request);
    const t = (cfg.targets || []).find((x) => x.id === b.id);
    if (!t) return json({ error: 'target not found' }, 404);
    const msg = { title: DEFAULT_TITLE, content: '这是一条测试消息', text: DEFAULT_TITLE + '\n这是一条测试消息', image: null };
    const results = await fanOutAccount(env, u, msg, url.origin, [t]);
    return json({ ok: results[0].ok, detail: results[0].detail });
  }
  if (p === '/api/messages' && request.method === 'GET') return json({ ok: true, messages: (await kvGet(env, 'msg:' + u.id)) || [] });
  if (p === '/api/messages' && request.method === 'DELETE') { await kvDel(env, 'msg:' + u.id); return json({ ok: true }); }
  if (p === '/api/send' && request.method === 'POST') {
    const b = await readJson(request);
    if (!String(b.content || '').trim()) return json({ error: '内容不能为空' }, 400);
    const results = await sendAndRecord(env, u, url.origin, clip(String(b.title || '').trim(), 200), clip(String(b.content || ''), 3000), b.targets, b.groups);
    return json({ ok: true, results });
  }
  if (p === '/api/messages/resend' && request.method === 'POST') {
    const b = await readJson(request);
    const msgs = (await kvGet(env, 'msg:' + u.id)) || [];
    const m = msgs.find((x) => x.id === b.id);
    if (!m) return json({ error: 'message not found' }, 404);
    const results = await sendAndRecord(env, u, url.origin, m.title || '', m.content || '', b.targets);
    return json({ ok: true, results });
  }
  if (p === '/api/summary' && request.method === 'POST') {
    const b = await readJson(request).catch(() => ({}));
    return json(await doLLMSummary(env, u, b));
  }
  if (p === '/api/logs' && request.method === 'GET') return json({ ok: true, logs: (await kvGet(env, 'log:' + u.id)) || [] });
  if (p === '/api/logs' && request.method === 'DELETE') { await kvDel(env, 'log:' + u.id); return json({ ok: true }); }
  if (p === '/api/cleartargets' && request.method === 'POST') { cfg.targets = []; await saveUserConfig(env, u.id, cfg); return json({ ok: true }); }
  if (p === '/api/pushkey/regenerate' && request.method === 'POST') {
    if (u.pushKey) await kvDel(env, 'upk:' + u.pushKey);
    u.pushKey = 'pk' + randHex(16);
    await saveUser(env, u);
    return json({ ok: true, pushKey: u.pushKey, pushPath: '/push/' + u.pushKey });
  }
  if (p === '/api/compatkey' && request.method === 'GET') {
    if (u.role !== 'admin' || !u.compatKey) return json({ error: 'admin only' }, 403);
    return json({ ok: true, key: u.compatKey });
  }
  if (p === '/api/compatkey/rotate' && request.method === 'POST') {
    if (u.role !== 'admin' || !u.compatKey) return json({ error: 'admin only' }, 403);
    const nk = randHex(16);
    // 1) 先同步 CF 环境变量（失败则整体中止，保持 KV 与 env 一致）
    const dep = await kvGet(env, 'cfdeploy');
    let envOk = false, envError = '';
    if (dep && dep.token && dep.account && dep.script) {
      try {
        const r = await fetch(`https://api.cloudflare.com/client/v4/accounts/${dep.account}/workers/scripts/${dep.script}/secrets`, {
          method: 'PUT',
          headers: { Authorization: `Bearer ${dep.token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: 'ADMIN_TOKEN', text: nk, type: 'secret_text' }),
        });
        const j = await r.json().catch(() => null);
        envOk = !!(j && j.success);
        if (!envOk) envError = 'HTTP ' + r.status + (j && j.errors && j.errors[0] ? ' ' + (j.errors[0].message || '') : '');
      } catch (e) { envError = String((e && e.message) || e); }
    } else envError = '缺少部署凭据（KV cfdeploy）';
    if (!envOk) return json({ ok: false, error: '环境变量同步失败，未做任何更改：' + envError }, 502);
    // 2) 环境变量已更新 → 更新 KV（旧密钥立即失效：uck 旧索引删除，兼容面鉴权先查 KV）
    const oldKey = u.compatKey;
    u.compatKey = nk;
    await saveUser(env, u); // saveUser 会写入 uck:{新密钥} 索引
    await kvDel(env, 'uck:' + oldKey);
    await appendUserLog(env, u.id, { id: 'l' + Date.now().toString(36) + randHex(3), ts: Date.now(), targetId: 'compat', targetType: 'compatkey', ok: true, detail: 'ADMIN_TOKEN 已重新生成（环境变量+KV 已同步）' });
    return json({ ok: true, key: nk, env: true });
  }
  return null;
}

async function handleAdmin(env, request, url, me) {
  const p = url.pathname;
  if (me.role !== 'admin') return json({ error: 'admin only' }, 403);
  if (p === '/api/admin/users' && request.method === 'GET') {
    const users = await listUsers(env);
    return json({ ok: true, users: users.map(publicUser) });
  }
  if (p === '/api/admin/users' && request.method === 'POST') {
    const b = await readJson(request);
    const username = String(b.username || '').trim(), password = String(b.password || '');
    const role = b.role === 'admin' ? 'admin' : 'user';
    if (username.length < 2 || password.length < 6) return json({ error: 'username ≥2、password ≥6' }, 400);
    if (await userByName(env, username)) return json({ error: 'username taken' }, 409);
    const salt = randHex(16);
    const u = { id: 'u' + randHex(8), username, passHash: await hashPassword(password, salt), salt, role, status: 'active', pushKey: 'pk' + randHex(16), compatKey: null, createdAt: Date.now() };
    await saveUser(env, u);
    return json({ ok: true, user: publicUser(u) });
  }
  const m = p.match(/^\/api\/admin\/users\/([^/]+)$/);
  if (m) {
    const u = await userById(env, m[1]);
    if (!u) return json({ error: 'user not found' }, 404);
    if (request.method === 'PATCH') {
      const b = await readJson(request);
      if (b.status && !['active', 'disabled'].includes(b.status)) return json({ error: 'status ∈ active|disabled' }, 400);
      if (b.role && !['admin', 'user'].includes(b.role)) return json({ error: 'role ∈ admin|user' }, 400);
      if (u.id === me.id && b.role === 'user') return json({ error: '不能降级自己' }, 400);
      if (b.password && String(b.password).length < 6) return json({ error: 'password ≥6' }, 400);
      if (u.role === 'admin' && (b.status === 'disabled' || b.role === 'user')) {
        const users = await listUsers(env);
        if (users.filter((x) => x.role === 'admin' && x.status === 'active').length <= 1) return json({ error: '至少保留一个启用中的管理员' }, 400);
      }
      if (b.status) u.status = b.status;
      if (b.role) u.role = b.role;
      if (b.password) { u.salt = randHex(16); u.passHash = await hashPassword(String(b.password), u.salt); }
      await saveUser(env, u);
      return json({ ok: true, user: publicUser(u) });
    }
    if (request.method === 'DELETE') {
      if (u.id === me.id) return json({ error: '不能删除自己' }, 400);
      if (u.role === 'admin') {
        const users = await listUsers(env);
        if (users.filter((x) => x.role === 'admin' && x.status === 'active').length <= 1) return json({ error: '至少保留一个管理员' }, 400);
      }
      await kvDel(env, 'user:' + u.id);
      await kvDel(env, 'uname:' + u.username.toLowerCase());
      if (u.pushKey) await kvDel(env, 'upk:' + u.pushKey);
      if (u.compatKey) await kvDel(env, 'uck:' + u.compatKey);
      await kvPut(env, 'useridx', ((await kvGet(env, 'useridx')) || []).filter((x) => x !== u.id));
      return json({ ok: true });
    }
  }
  return null;
}

async function handleGroups(env, request, url, u) {
  const p = url.pathname;
  if (p === '/api/groups' && request.method === 'GET') return json({ ok: true, groups: await myGroups(env, u.id) });
  if (p === '/api/groups' && request.method === 'POST') {
    const b = await readJson(request);
    const name = String(b.name || '').trim();
    if (!name) return json({ error: 'name required' }, 400);
    const g = { id: 'g' + randHex(8), name, owner: u.id, createdAt: Date.now() };
    await kvPut(env, 'group:' + g.id, g);
    await kvPut(env, 'gm:' + g.id, [{ userId: u.id, role: 'owner', canPush: true, canManage: true }]);
    await kvPut(env, 'gidx', [...((await kvGet(env, 'gidx')) || []), g.id]);
    return json({ ok: true, group: g });
  }
  const m = p.match(/^\/api\/groups\/([^/]+)(\/.*)?$/);
  if (!m) return null;
  const gid = m[1], sub = m[2] || '';
  const g = await groupById(env, gid);
  if (!g) return json({ error: 'group not found' }, 404);
  const members = await groupMembers(env, gid);
  const meM = members.find((x) => x.userId === u.id);
  const isOwner = g.owner === u.id;
  if (!isOwner && !meM) return json({ error: 'not a member' }, 403);
  if (sub === '' && request.method === 'DELETE') {
    if (!isOwner) return json({ error: 'owner only' }, 403);
    await kvDel(env, 'group:' + gid); await kvDel(env, 'gm:' + gid); await kvDel(env, 'gt:' + gid);
    await kvPut(env, 'gidx', ((await kvGet(env, 'gidx')) || []).filter((x) => x !== gid));
    return json({ ok: true });
  }
  if (sub === '/members' && request.method === 'POST') {
    if (!isOwner && !(meM.role === 'member' && meM.canManage)) return json({ error: 'owner or canManage member only' }, 403);
    const b = await readJson(request);
    const target = await userByName(env, String(b.username || '').trim());
    if (!target) return json({ error: 'user not found' }, 404);
    const role = b.role === 'viewer' ? 'viewer' : 'member';
    members.push({ userId: target.id, role, canPush: b.canPush === undefined ? role === 'member' : !!b.canPush, canManage: !!b.canManage });
    await kvPut(env, 'gm:' + gid, members);
    return json({ ok: true });
  }
  const mm = sub.match(/^\/members\/([^/]+)$/);
  if (mm) {
    if (!isOwner && !(request.method === 'DELETE' && u.id === mm[1])) return json({ error: 'owner only（成员可自行退出）' }, 403);
    if (request.method === 'PATCH') {
      if (!isOwner) return json({ error: 'owner only' }, 403);
      const b = await readJson(request);
      const mem = members.find((x) => x.userId === mm[1]);
      if (!mem) return json({ error: 'member not found' }, 404);
      if (b.role) mem.role = b.role;
      if (b.canPush !== undefined) mem.canPush = !!b.canPush;
      if (b.canManage !== undefined) mem.canManage = !!b.canManage;
      await kvPut(env, 'gm:' + gid, members);
      return json({ ok: true });
    }
    if (request.method === 'DELETE') {
      await kvPut(env, 'gm:' + gid, members.filter((x) => x.userId !== mm[1]));
      return json({ ok: true });
    }
  }
  if (sub === '/targets' && request.method === 'GET') return json({ ok: true, targets: await groupTargets(env, gid) });
  if (sub === '/targets' && request.method === 'POST') {
    if (!isOwner && !(meM.role === 'member' && meM.canManage)) return json({ error: 'owner or canManage member only' }, 403);
    const b = await readJson(request);
    if (!ADAPTERS[b.type]) return json({ error: 'unknown type' }, 400);
    const targets = await groupTargets(env, gid);
    const t = { id: b.id || 'gt' + randHex(4), type: b.type, config: b.config || {}, enabled: b.enabled !== false };
    targets.push(t);
    await kvPut(env, 'gt:' + gid, targets);
    return json({ ok: true, targets });
  }
  if (sub === '/test' && request.method === 'POST') {
    if (!(meM && meM.canPush) && !isOwner) return json({ error: 'canPush=false' }, 403);
    const b = await readJson(request);
    const t = (await groupTargets(env, gid)).find((x) => x.id === b.id);
    if (!t) return json({ error: 'target not found' }, 404);
    const msg = { title: 'PushHub 群组测试', content: '这是一条群组测试消息', text: 'PushHub 群组测试\n这是一条群组测试消息', image: null };
    const results = await fanOutAccount(env, u, msg, url.origin, [t]);
    return json({ ok: results[0].ok, detail: results[0].detail });
  }
  return null;
}

// v1 兼容面：key → compatKey（ADMIN_TOKEN 迁移后即 admin 账号）
async function compatUser(env, request, url) {
  const k = url.searchParams.get('key') || request.headers.get('X-Admin-Key') || '';
  if (!k) throw new HttpError(401, 'unauthorized');
  let u = await userByCompatKey(env, k);
  if (!u && k === env.ADMIN_TOKEN) u = await ensureAdmin(env);
  if (!u) throw new HttpError(401, 'unauthorized');
  if (u.status !== 'active') throw new HttpError(403, 'account disabled');
  return u;
}

async function handleCompat(env, request, url) {
  const u = await compatUser(env, request, url);
  const p = url.pathname;
  const cfg = await loadUserConfig(env, u.id);
  if (p === '/admin/api/state' && request.method === 'GET') {
    const types = {};
    for (const k of Object.keys(ADAPTERS)) types[k] = { label: ADAPTERS[k].label, fields: ADAPTERS[k].fields, image: ADAPTERS[k].image };
    const legacyLogs = env.KV ? ((await env.KV.get(kvKey('logs'), 'json')) || []) : [];
    const logs = (await kvGet(env, 'log:' + u.id)) || (Array.isArray(legacyLogs) ? legacyLogs : []);
    return json({ targets: cfg.targets, settings: cfg.settings, types, logs, pushPath: `/push/${env.PUSH_SECRET || '<未设置密钥>'}` });
  }
  if (p === '/admin/api/targets' && request.method === 'POST') {
    const b = await readJson(request);
    cfg.targets = Array.isArray(b.targets) ? b.targets : cfg.targets;
    await saveUserConfig(env, u.id, cfg);
    return json({ ok: true, targets: cfg.targets });
  }
  if (p === '/admin/api/settings' && request.method === 'POST') {
    const b = await readJson(request);
    cfg.settings = { ...cfg.settings, ...b };
    await saveUserConfig(env, u.id, cfg);
    return json({ ok: true, settings: cfg.settings });
  }
  if (p === '/admin/api/test' && request.method === 'POST') {
    const b = await readJson(request);
    const t = (cfg.targets || []).find((x) => x.id === b.id);
    if (!t) return json({ error: 'target not found' }, 404);
    const msg = { title: DEFAULT_TITLE, content: '这是一条测试消息', text: DEFAULT_TITLE + '\n这是一条测试消息', image: null };
    const results = await fanOutAccount(env, u, msg, url.origin, [t]);
    return json({ ok: results[0].ok, detail: results[0].detail });
  }
  if (p === '/admin/api/messages' && request.method === 'GET') return json({ ok: true, messages: (await kvGet(env, 'msg:' + u.id)) || [] });
  if (p === '/admin/api/messages' && request.method === 'DELETE') { await kvDel(env, 'msg:' + u.id); return json({ ok: true }); }
  if (p === '/admin/api/send' && request.method === 'POST') {
    const b = await readJson(request);
    if (!String(b.content || '').trim()) return json({ error: '内容不能为空' }, 400);
    const results = await sendAndRecord(env, u, url.origin, clip(String(b.title || '').trim(), 200), clip(String(b.content || ''), 3000), b.targets, b.groups);
    return json({ ok: true, results });
  }
  if (p === '/admin/api/messages/resend' && request.method === 'POST') {
    const b = await readJson(request);
    const msgs = (await kvGet(env, 'msg:' + u.id)) || [];
    const m = msgs.find((x) => x.id === b.id);
    if (!m) return json({ error: 'message not found' }, 404);
    const results = await sendAndRecord(env, u, url.origin, m.title || '', m.content || '', b.targets);
    return json({ ok: true, results });
  }
  if (p === '/admin/api/summary' && request.method === 'POST') {
    const b = await readJson(request).catch(() => ({}));
    return json(await doLLMSummary(env, u, b));
  }
  if (p === '/admin/api/logs' && request.method === 'GET') return json((await kvGet(env, 'log:' + u.id)) || []);
  if (p === '/admin/api/logs' && request.method === 'DELETE') { await kvDel(env, 'log:' + u.id); await kvDel(env, 'logs'); return json({ ok: true }); }
  if (p === '/admin/api/cleartargets' && request.method === 'POST') { cfg.targets = []; await saveUserConfig(env, u.id, cfg); return json({ ok: true }); }
  return null;
}

// 登录页（暗色，与控制台同血统）
const APP_HTML = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="color-scheme" content="light">
<title>PushHub 控制台</title>
<link rel="icon" href="data:,">
<style>
:root{
  --bg:#F1F3F8; --surface:#FFFFFF; --surface2:#EEF1F6; --line:#E3E8F0;
  --fg:#1A2233; --muted:#57657C; --accent:#4361EC; --ok:#16A34A; --err:#E5484D;
  --radius:14px;
}
@media (prefers-color-scheme: light){
  :root{ --bg:#F6F7FA; --surface:#FFFFFF; --surface2:#EEF1F6; --line:#D9DFE8; --fg:#1A2233; --muted:#5D6B82; }
}
*{box-sizing:border-box}
body{background:var(--bg);color:var(--fg);font-family:system-ui,-apple-system,'Segoe UI',Roboto,'PingFang SC','Microsoft YaHei',sans-serif;margin:0;min-height:100vh;font-size:15px;line-height:1.55}
a{color:#60A5FA}
button{font:inherit;cursor:pointer;border-radius:10px;padding:10px 16px;min-height:44px;border:1px solid transparent}
button.primary{background:var(--accent);color:#FFFFFF;font-weight:600}
button.ghost{background:transparent;color:var(--fg);border-color:var(--line)}
button.danger{background:transparent;color:var(--err);border-color:var(--err)}
button:disabled{opacity:.5;cursor:default}
button:focus-visible,input:focus-visible,select:focus-visible{outline:2px solid var(--accent);outline-offset:1px}
input,select,textarea{font:inherit;background:var(--surface);color:var(--fg);border:1px solid var(--line);border-radius:10px;padding:11px 12px;width:100%}
header{display:flex;align-items:center;gap:12px;padding:14px 18px;border-bottom:1px solid var(--line);position:sticky;top:0;background:var(--bg);z-index:5;flex-wrap:wrap}
header h1{font-size:17px;margin:0;flex:1;min-width:120px}
.chip{font-size:13px;color:var(--muted);border:1px solid var(--line);border-radius:999px;padding:4px 12px}
main{max-width:880px;margin:0 auto;padding:18px;display:none}
section{margin-bottom:22px}
h2{font-size:15px;margin:0 0 10px;color:var(--muted);font-weight:600}
.card{background:var(--surface);border:1px solid var(--line);border-radius:var(--radius);padding:16px}
.empty{color:var(--muted);font-size:14px;padding:8px 2px}
.mono{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
.banner{display:none;background:var(--surface);border:1px solid var(--err);border-radius:var(--radius);padding:12px 14px;margin-bottom:16px;align-items:center;gap:10px;color:var(--err);font-size:14px}
.banner.show{display:flex}
.banner span{flex:1}
.row{display:flex;gap:10px;flex-wrap:wrap;align-items:center}
/* 登录视图 */
#loginView{max-width:380px;margin:9vh auto;padding:0 18px}
#loginView .card{border-left:4px solid var(--accent)}
#loginView h1{font-size:22px;margin:0 0 4px;color:var(--accent)}
#loginView p.sub{color:var(--muted);font-size:13px;margin:0 0 18px}
#loginView label{display:block;font-size:13px;color:var(--muted);margin:12px 0 4px}
#loginView button{width:100%;margin-top:16px}
.msg{min-height:20px;font-size:13px;margin-top:10px}
.msg.err{color:var(--err)} .msg.ok{color:var(--ok)}
/* 接口卡 */
.url{display:flex;gap:10px;align-items:center;margin-top:6px}
.url .mono{flex:1;background:var(--surface2);border:1px solid var(--line);border-radius:10px;padding:12px;font-size:14px;word-break:break-all}
.hint{color:var(--muted);font-size:13px;margin-top:10px}
/* 目标列表 */
.t{display:flex;gap:12px;align-items:flex-start;padding:14px 4px;border-bottom:1px solid var(--line)}
.t:last-child{border-bottom:0}
.led{width:10px;height:10px;border-radius:50%;background:var(--ok);margin-top:7px;flex:none}
.t.bad .led{background:var(--err)} .t.off .led{background:var(--muted)} .t.testing .led{background:var(--accent);animation:pulse 1s infinite}
@keyframes pulse{50%{opacity:.3}}
.t .body{flex:1;min-width:0}
.t .name{font-weight:600}
.t .tag{display:inline-block;font-size:12px;color:var(--muted);border:1px solid var(--line);border-radius:999px;padding:1px 8px;margin-left:8px;vertical-align:1px}
.t .meta{color:var(--muted);font-size:13px;margin-top:2px;word-break:break-all}
.t .actions{display:flex;gap:6px;flex:none;flex-wrap:wrap;justify-content:flex-end}
.t .actions button{min-height:36px;padding:6px 12px;font-size:13px}
.ok{color:var(--ok)} .err{color:var(--err)}
.count{font-size:13px;color:var(--muted);font-weight:400}
/* 表格（用户管理） */
table{width:100%;border-collapse:collapse;font-size:14px}
th,td{text-align:left;padding:8px 6px;border-bottom:1px solid var(--line);vertical-align:top}
th{color:var(--muted);font-weight:500;font-size:13px}
td button{min-height:32px;padding:4px 10px;font-size:13px}
/* 弹窗 */
dialog{border:1px solid var(--line);border-radius:var(--radius);background:var(--surface);color:var(--fg);max-width:560px;width:92vw;padding:0}
dialog::backdrop{background:rgba(0,0,0,.55)}
.dlg-h{font-weight:600;padding:16px 18px;border-bottom:1px solid var(--line)}
.dlg-b{padding:16px 18px;max-height:60vh;overflow:auto}
.dlg-f{display:flex;justify-content:flex-end;gap:10px;padding:14px 18px;border-top:1px solid var(--line)}
.fgrid{display:grid;gap:12px}
.fgrid.two{grid-template-columns:1fr 1fr}
@media (max-width:560px){.fgrid.two{grid-template-columns:1fr}}
.fgrid label,.fgrid>div>label{display:block;font-size:13px;color:var(--muted);margin-bottom:4px}
.fgrid label.req::after{content:' *';color:var(--err)}
.ferr{color:var(--err);font-size:13px;min-height:18px;margin-top:8px}
.fhint{color:var(--muted);font-size:13px;margin-top:8px}
details summary{cursor:pointer;font-weight:600}
details .inner{margin-top:12px}
.setrow{display:flex;align-items:center;justify-content:space-between;gap:14px;padding:8px 0}
.setrow .note{display:block;font-size:12px;color:var(--muted)}
.setrow input[type=number]{width:120px}
.switch{position:relative;display:inline-block;width:44px;height:26px;flex:none}
.switch input{opacity:0;width:0;height:0}
.switch i{position:absolute;inset:0;background:var(--line);border-radius:999px;transition:.2s}
.switch i::before{content:'';position:absolute;width:20px;height:20px;border-radius:50%;background:#fff;top:3px;left:3px;transition:.2s}
.switch input:checked+i{background:var(--ok)}
.switch input:checked+i::before{transform:translateX(18px)}
.chip2{display:inline-block;font-size:12px;border:1px solid var(--line);border-radius:999px;padding:1px 8px;margin-right:4px}
.chip2.ok{color:var(--ok);border-color:var(--ok)} .chip2.err{color:var(--err);border-color:var(--err)}
.log{border-bottom:1px solid var(--line);padding:10px 2px}
.log:last-child{border-bottom:0}
.log .when{color:var(--muted);font-size:12px;margin-left:8px}
.log .content{color:var(--muted);font-size:13px;margin-top:4px;white-space:pre-wrap;word-break:break-all}
#toast{position:fixed;bottom:18px;left:50%;transform:translateX(-50%);z-index:20;display:flex;flex-direction:column;gap:8px;align-items:center;pointer-events:none}
#toast div{background:var(--surface2);border:1px solid var(--line);border-radius:999px;padding:8px 18px;font-size:13px;box-shadow:0 4px 16px rgba(0,0,0,.25)}
@media (prefers-reduced-motion: reduce){*{animation:none!important;transition:none!important}}

/* pushplus 风格改版 */
main{max-width:640px;padding:14px}
.hero{background:linear-gradient(135deg,#4A6CF7 0%,#6A5AE0 100%);border-radius:18px;padding:22px 18px;color:#fff;margin-bottom:6px;box-shadow:0 8px 24px rgba(74,108,247,.22)}
.hero-top{display:flex;align-items:center;gap:14px}
.avatar{width:58px;height:58px;border-radius:50%;background:rgba(255,255,255,.25);border:2px solid rgba(255,255,255,.65);display:flex;align-items:center;justify-content:center;font-size:26px;font-weight:700;flex:none;color:#fff}
.hero-name{font-size:20px;font-weight:700;line-height:1.3}
.hero-sub{font-size:13px;opacity:.88;margin-top:3px;word-break:break-all}
.hero-btns{display:flex;gap:12px;margin-top:18px}
.hbtn{flex:1;min-height:44px;border-radius:999px;font-weight:600;border:0;font-size:15px}
.hbtn.ghosted{background:rgba(255,255,255,.22);color:#fff;border:1px solid rgba(255,255,255,.55)}
.hbtn.solid{background:#FFD98E;color:#7A4E00}
.mlabel{color:var(--muted);font-size:13px;font-weight:600;margin:18px 4px 8px}
.menucard{background:var(--surface);border:1px solid var(--line);border-radius:16px;padding:4px 16px}
.mrow{display:flex;align-items:center;gap:14px;padding:15px 2px;border-bottom:1px solid var(--line);cursor:pointer}
.mrow:last-child{border-bottom:0}
.mrow .mic{width:22px;height:22px;color:#4A6CF7;flex:none}
.mrow .mt{flex:1;font-size:16px;font-weight:500}
.mrow .chev{color:var(--muted);transition:transform .18s;font-size:13px}
.mrow.open .chev{transform:rotate(180deg)}
.mgrid{display:none;padding:4px 0 14px}
.mrow.open + .mgrid{display:grid;grid-template-columns:1fr 1fr;gap:10px}
.tile{display:flex;align-items:center;gap:9px;background:#F3F6FC;border:1px solid #E3E8F0;border-radius:12px;padding:12px 14px;font-size:14px;min-height:44px;cursor:pointer;color:var(--fg)}
html{scroll-padding-top:88px;-webkit-text-size-adjust:100%}.tile:active{background:#E8EEFA}
.ptabs{display:flex;flex-wrap:wrap;gap:6px;margin:8px 0}
.ptab{min-height:36px;padding:6px 12px;border:1px solid var(--line);border-radius:18px;background:#fff;color:var(--muted);font-size:13px;cursor:pointer}
.ptab.on{background:var(--accent);border-color:var(--accent);color:#fff}
.doctitle{font-weight:600;font-size:15px;margin-bottom:8px;color:var(--fg)}
.docbox{font-size:13px;line-height:1.6;color:var(--fg);overflow-x:auto}
.warnbar{margin-top:10px;padding:8px 10px;border-radius:8px;background:#FFF4E5;color:#8A4B00;font-size:12px;line-height:1.5}
.dtable{width:100%;border-collapse:collapse;font-size:12px;margin-top:8px}
.dtable th{background:var(--accent);color:#fff;text-align:left;padding:8px 10px;white-space:nowrap}
.dtable td{border-bottom:1px solid var(--line);padding:8px 10px;vertical-align:top;word-break:break-word}
.dtable tr:nth-child(even) td{background:#F7F9FD}
.dcode{background:#1E2430;color:#E6EDF7;border-radius:8px;padding:12px;font-family:monospace;font-size:12px;line-height:1.55;white-space:pre-wrap;word-break:break-all;margin:8px 0}
.readonly{background:#F5F7FB;border:1px solid var(--line);border-radius:8px;padding:10px;min-height:44px;font-size:12px;white-space:pre-wrap;word-break:break-word}
.pager{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-top:10px;font-size:12px;color:var(--muted)}
.pager button{min-height:32px;padding:4px 10px;border:1px solid var(--line);border-radius:6px;background:#fff;color:var(--accent);cursor:pointer}
.pager button.on{background:var(--accent);color:#fff}
.apiex{margin-top:12px;border:1px solid var(--line);border-radius:10px;padding:10px 12px;background:#F8FAFF}.apiex .exrow{display:flex;align-items:center;gap:8px;font-size:13px;color:var(--fg)}.exbtn{margin-left:auto}.excode{margin:8px 0 6px;white-space:pre-wrap;word-break:break-all;font-family:monospace;font-size:12px;line-height:1.5;color:var(--fg);background:transparent}.exnote{font-size:12px;color:var(--muted);line-height:1.5}.tgtbox{display:flex;flex-wrap:wrap;gap:6px 12px;margin-top:8px}.tgchk{display:inline-flex;align-items:center;gap:6px;font-size:13px;color:var(--fg);min-height:28px}.ptile:active,.mrow:active{background:#F3F6FC}.tile:active{background:#DCE5F6}.tile,.ptile,.mrow,.hbtn,button,.diag{transition:background-color .15s ease,color .15s ease,transform .06s ease}.hbtn:active{transform:scale(.97)}button:active{transform:scale(.98)}.panel{animation:phIn .18s ease}@keyframes phIn{from{opacity:0;transform:translateY(6px)}to{opacity:1;transform:none}}
.tile .dot{width:6px;height:6px;border-radius:50%;background:#4A6CF7;flex:none}
.pgrid{display:grid;grid-template-columns:repeat(3,1fr);gap:18px 8px;padding:18px 6px}
.ptile{display:flex;flex-direction:column;align-items:center;gap:8px;font-size:13px;cursor:pointer;color:var(--fg)}
.ptile .pic{width:24px;height:24px;color:#4A6CF7}
.logoutbtn{width:100%;min-height:50px;border-radius:14px;background:var(--surface);border:1px solid var(--line);color:#E5484D;font-size:16px;font-weight:600;margin-top:20px}
section.panel{display:none}
</style>
</head>
<body><noscript><div style="margin:24px;padding:12px;border:1px solid #d33;border-radius:8px;color:#d33">此控制台需要启用 JavaScript 才能登录。请检查浏览器设置（或隐私/安全类扩展），启用后刷新重试。</div></noscript>

<!-- 登录视图 -->
<div id="loginView">
  <div class="card">
    <h1>PushHub</h1>
    <p class="sub">多账号推送中心 · 请先登录</p>
    <form id="loginForm" novalidate>
      <label for="lu">用户名</label>
      <input id="lu" autocomplete="username">
      <label for="lp">密码</label>
      <input id="lp" type="password" autocomplete="current-password">
      <button type="submit" class="primary" id="loginBtn">登 录</button>
    </form>
    <div id="loginMsg" class="msg" aria-live="polite"></div>
  </div>
</div>

<!-- 控制台视图 -->
<header id="appHeader" style="display:none">
  <h1>PushHub 控制台</h1>
  <span class="chip" id="whoami"></span>
  <button class="ghost" onclick="doLogout()">退出</button>
</header>
<main id="appMain">
  <div id="banner" class="banner" role="alert"><span id="bannerText"></span><button class="ghost" onclick="hideBanner()">知道了</button></div>

  <div class="hero"><div class="hero-top"><div class="avatar" id="heroAvatar">P</div><div class="hero-info"><div class="hero-name" id="heroName">…</div><div class="hero-sub" id="heroStats"></div></div></div><div class="hero-btns"><button class="hbtn ghosted" onclick="navSend()">发送推送</button><button class="hbtn solid" onclick="doLogout()">退出登录</button></div></div><div class="mlabel">主菜单</div><div class="menucard"><div class="mrow open" onclick="toggleMenu(this)"><svg class="mic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 2L11 13"/><path d="M22 2l-7 20-4-9-9-4 20-7"/></svg><span class="mt">发送消息</span><span class="chev">▾</span></div><div class="mgrid"><div class="tile" onclick="openSec('sec-send1','s1_title')"><span class="dot"></span>一对一消息</div><div class="tile" onclick="navSend()"><span class="dot"></span>一对多消息</div><div class="tile" onclick="navMsgs()"><span class="dot"></span>消息列表</div><div class="tile" onclick="doToday()"><span class="dot"></span>AI 总结（今日）</div><div class="tile" onclick="openSec('sec-targets');testAll()"><span class="dot"></span>测试推送</div><div class="tile" onclick="navApi()"><span class="dot"></span>推送地址</div><div class="tile" onclick="openSec('sec-wpush')"><span class="dot"></span>浏览器通知</div><div class="tile" onclick="navAccount()"><span class="dot"></span>账号与密钥</div><div class="tile" onclick="openSec('sec-doc')"><span class="dot"></span>接口文档</div></div></div><div class="mlabel">个人中心</div><div class="menucard"><div class="pgrid"><div class="ptile" onclick="navTargets()"><svg class="pic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="4"/><path d="M12 1v4M12 19v4M1 12h4M19 12h4"/></svg><span>推送目标</span></div><div class="ptile" onclick="openSec('sec-logs')"><svg class="pic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6M8 13h8M8 17h8"/></svg><span>投递日志</span></div><div class="ptile" onclick="navSettings()"><svg class="pic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3"/><path d="M1 14h6M9 8h6M17 16h6"/></svg><span>推送设置</span></div><div class="ptile" onclick="openSec('sec-wpush')"><svg class="pic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 8a6 6 0 1 0-12 0c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.7 21a2 2 0 0 1-3.4 0"/></svg><span>浏览器订阅</span></div><div class="ptile" id="tile-admin" style="display:none" onclick="openSec('sec-admin')"><svg class="pic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg><span>用户管理</span></div></div></div><button class="logoutbtn" onclick="doLogout()">退出登录</button>

  <section id="sec-api" class="panel">
    <h2>推送接口</h2>
    <div class="card">
      <div class="url">
        <div id="pushurl" class="mono">加载中…</div>
        <button class="primary" onclick="copyUrl()">复制</button>
        <button class="ghost" onclick="regenKey()">重新生成</button>
      </div>
      <div class="hint">POST/GET 这个地址即可推送（也接受 /notify、/webhook 前缀）。支持 JSON / 表单 / multipart / 纯文本，可加 ?group=群组名 定向协作空间。重新生成后旧地址立即失效。</div>
    </div>
  </section>

  <section id="sec-doc" class="panel">
    <h2>接口文档 <span class="count">按 pushplus 一对多消息页结构整理</span></h2>
    <div class="card">
      <div class="doctitle">用户 Token <span class="count">兼容密钥 · 泄露会导致账号被冒用来发送消息</span></div>
      <div id="doc_token" class="docbox"></div>
      <div class="warnbar">⚠ 泄露 token 会导致账号被冒用来发送消息！请勿把完整密钥发给他人或提交到公开仓库。</div>
    </div>
    <div class="card" style="margin-top:14px">
      <div class="doctitle">消息 Token <span class="count">推送地址 · 用户 token 与消息 token 均可用于发送消息</span></div>
      <div id="doc_msgtoken" class="docbox"></div>
    </div>
    <div class="card" style="margin-top:14px">
      <div class="doctitle">群组管理 <span class="count">目标分组 / 标签</span></div>
      <div class="ptabs"><button class="ptab on" data-gtab="mine" onclick="docGroupTab('mine')">创建的群组</button><button class="ptab" data-gtab="joined" onclick="docGroupTab('joined')">加入的群组</button></div>
      <div class="row" style="margin-top:10px"><button class="primary" onclick="navTargets()">新增群组</button><button class="ghost" onclick="renderDoc()">刷新列表</button></div>
      <div id="doc_groups" class="docbox"></div>
      <div class="warnbar">⚠ 群组仅对「按组定向」发送生效；未分组的目标仍会收到广播消息。</div>
    </div>
    <div class="card" style="margin-top:14px">
      <div class="doctitle">试一试 <span class="count">一对一 / 一对多发送</span></div>
      <div class="docbox">在上方「一对一消息」「一对多消息」面板填写并发送；消息示例可从内容框旁的下拉选择，发送前可点「预览消息」确认。</div>
    </div>
    <div class="card" style="margin-top:14px">
      <div class="doctitle">发送结果查询 <span class="count">按消息流水号查投递结果</span></div>
      <label for="doc_qid">消息流水号（多个用逗号隔开）</label>
      <input id="doc_qid" placeholder="请输入消息流水号，多个用逗号隔开">
      <div class="row" style="margin-top:10px"><button class="primary" onclick="docQueryResult()">查询结果</button></div>
      <div id="doc_result" class="readonly" style="margin-top:10px">暂无查询结果</div>
    </div>
    <div class="card" style="margin-top:14px">
      <div class="doctitle">调用方式 <span class="count">更多使用方式见下方参数表与枚举</span></div>
      <div class="ptabs"><button class="ptab on" data-apitab="send" onclick="docApiTab('send')">发消息接口</button><button class="ptab" data-apitab="multi" onclick="docApiTab('multi')">多渠道发送接口</button><button class="ptab" data-apitab="mail" onclick="docApiTab('mail')">邮件推送</button></div>
      <div class="ptabs" style="margin-top:8px"><button class="ptab on" data-method="GET" onclick="docMethod('GET')">GET</button><button class="ptab" data-method="POST" onclick="docMethod('POST')">POST</button><button class="ptab" data-method="PUT" onclick="docMethod('PUT')">PUT</button><button class="ptab" data-method="DELETE" onclick="docMethod('DELETE')">DELETE</button></div>
      <div id="doc_api" class="docbox"></div>
    </div>
    <div class="card" style="margin-top:14px">
      <div class="doctitle">模板枚举 <span class="count">消息格式</span></div>
      <div id="doc_tpl" class="docbox"></div>
    </div>
    <div class="card" style="margin-top:14px">
      <div class="doctitle">发送渠道枚举 <span class="count">PushHub 已接入渠道</span></div>
      <div id="doc_chn" class="docbox"></div>
    </div>
    <div class="card" style="margin-top:14px">
      <div class="doctitle">返回码说明 <span class="count">PushHub 接口返回码</span></div>
      <div id="doc_codes" class="docbox"></div>
    </div>
  </section>

  <section id="sec-wpush" class="panel">
    <h2>浏览器订阅（Web Push）</h2>
    <div class="card">
      <div class="row" style="margin-bottom:10px">
        <button class="primary" onclick="wpSubscribe()">开启浏览器通知</button>
        <button class="ghost" onclick="wpTest()">发送测试通知</button>
        <button class="ghost" onclick="wpUnsubscribe()">取消订阅</button>
      </div>
      <div class="hint" id="wpStatus">检测浏览器支持中…</div>
    </div>
  </section>

  <section id="sec-targets" class="panel">
    <h2>推送目标 <span id="cnt" class="count"></span></h2>
    <div class="card">
      <div id="targets" aria-live="polite"></div>
      <div class="row" style="margin-top:14px">
        <button class="primary" onclick="openAdd()">添加目标</button>
        <button class="ghost" id="testAllBtn" onclick="testAll()">全部测试</button>
        <button class="danger" onclick="clearTargets()">清空目标</button>
      </div>
    </div>
  </section>

  <section id="sec-settings" class="panel">
    <details class="card">
      <summary>推送设置</summary>
      <div class="inner">
        <div class="setrow">
          <label for="s_hostImage">托管图片<span class="note">开启后，推送携带的图片先存到本服务再以链接发给平台（KV 有效期见下方 TTL）</span></label>
          <span class="switch"><input type="checkbox" id="s_hostImage"><i aria-hidden="true"></i></span>
        </div>
        <div class="setrow">
          <label for="s_imageTtl">图片保留时长（秒）</label>
          <input type="number" id="s_imageTtl" min="60" inputmode="numeric">
        </div>
        <div class="setrow">
          <label for="s_maxLogs">记录保留条数</label>
          <input type="number" id="s_maxLogs" min="1" inputmode="numeric">
        </div>
        <div class="row" style="margin-top:12px"><button class="primary" id="saveSetBtn" onclick="saveSettings()">保存设置</button></div>
      </div>
    </details>
  </section>

  <section id="sec-send1" class="panel">
    <h2>一对一消息 <span class="count">发送给单个目标</span></h2>
    <div class="card">
      <select id="s1_target" style="width:100%"></select>
      <input id="s1_title" placeholder="标题（可留空，默认「推送通知」）" style="margin-top:8px">
      <textarea id="s1_content" rows="3" placeholder="内容（必填）" style="margin-top:8px"></textarea>
      <div class="row" style="margin-top:10px"><button class="primary" onclick="sendOne()">发送给该目标</button></div>
      <div id="s1_apiex" class="apiex"></div>
    </div>
  </section>
  <section id="sec-msgs" class="panel">
    <h2>消息 <span id="msgcnt" class="count"></span></h2>
    <div class="card">
      <select id="m_group" onchange="renderSendTargets()" style="width:auto;min-width:130px"><option value="">全部分组（广播）</option></select>
      <div id="m_targets" class="tgtbox"></div>
      <input id="m_title" placeholder="标题（可留空，默认「推送通知」）" style="margin-top:8px">
      <textarea id="m_content" rows="3" placeholder="内容（必填）" style="margin-top:8px"></textarea>
      <div class="row" style="margin-top:10px">
        <button class="primary" onclick="sendMsg()">发送推送</button>
        <button class="ghost" onclick="summarizeMsgs()">今日消息总结（AI）</button>
      </div>
      <div class="row" style="margin-top:10px">
        <select id="m_filter" onchange="renderMsgs()" style="width:auto;min-width:110px"><option value="all">全部状态</option><option value="ok">全部成功</option><option value="fail">有失败</option></select>
        <input id="m_search" placeholder="搜索标题/内容" style="flex:1;min-width:150px" oninput="renderMsgs()">
      </div>
      <div id="m_apiex" class="apiex"></div>
      <div id="m_sum" class="msg" style="display:none;white-space:pre-wrap"></div>
      <div id="msgs" style="margin-top:12px"></div>
    </div>
  </section>

  <section id="sec-logs" class="panel">
    <h2>推送记录 <span id="logcnt" class="count"></span></h2>
    <div class="card">
      <div class="row" style="margin-bottom:10px">
        <button class="ghost" onclick="loadLogs()">刷新</button>
        <button class="danger" onclick="clearLogs()">清空记录</button>
      </div>
      <div id="logs"></div>
    </div>
  </section>

  <section id="sec-account" class="panel">
    <h2>账号</h2>
    <div class="card">
      <div class="fgrid two">
        <div><label for="pw_cur">当前密码</label><input id="pw_cur" type="password" autocomplete="current-password"></div>
        <div><label for="pw_new">新密码（至少 6 位）</label><input id="pw_new" type="password" autocomplete="new-password"></div>
      </div>
      <div class="hint" id="pwHint">首次设置密码时，「当前密码」填管理员初始密钥。设置后请用新密码重新登录。</div>
      <div class="row" style="margin-top:12px"><button class="primary" id="pwBtn" onclick="changePw()">保存新密码</button></div>
      <div id="pwMsg" class="msg" aria-live="polite"></div>
    </div>
    <div id="ckSec" style="display:none">
      <div class="card" style="margin-top:14px">
        <div style="font-weight:600;margin-bottom:8px">兼容密钥（ADMIN_TOKEN）<span class="count">仅管理员可见</span></div>
        <div class="hint">v1 兼容控制台（/admin）与旧客户端使用的密钥。重新生成后旧密钥立即失效，所有还在用旧密钥的客户端都需要换成新密钥；环境变量会同步更新，无需去 Cloudflare 后台操作。</div>
        <div style="margin-top:10px"><label for="ck_val">当前密钥</label><input id="ck_val" type="password" readonly autocomplete="off" spellcheck="false"></div>
        <div class="row" style="margin-top:12px">
          <button class="ghost" id="ckEye" onclick="ckToggle()">显示</button>
          <button class="ghost" id="ckCopyBtn" onclick="ckCopy()" style="display:none">复制</button>
          <button class="primary" onclick="ckRotate()">重新生成</button>
        </div>
        <div id="ckMsg" class="msg" aria-live="polite"></div>
      </div>
    </div>
  </section>

  <section id="sec-admin" class="panel" style="display:none">
    <h2>用户管理 <span class="count">仅管理员可见</span></h2>
    <div class="card">
      <div class="fgrid" style="grid-template-columns:1fr 1fr auto;gap:10px;align-items:end" id="addUserRow">
        <div><label for="au_name">用户名</label><input id="au_name"></div>
        <div><label for="au_pass">初始密码（≥6 位）</label><input id="au_pass"></div>
        <div><label for="au_role">角色</label><select id="au_role"><option value="user">user</option><option value="admin">admin</option></select></div>
      </div>
      <div class="row" style="margin-top:10px"><button class="primary" onclick="addUser()">创建用户</button><button class="ghost" onclick="loadUsers()">刷新列表</button></div>
      <div id="auMsg" class="msg" aria-live="polite"></div>
      <div style="margin-top:12px;overflow-x:auto"><table id="userTable"></table></div>
    </div>
  </section>
</main>

<dialog id="dlg">
  <div class="dlg-h" id="dlgTitle">添加目标</div>
  <form id="dlgForm" novalidate>
    <div class="dlg-b">
      <div class="fgrid two">
        <div><label for="f_name">名称</label><input id="f_name" placeholder="例如：我的企微群">
        <input id="f_group" placeholder="分组/标签（可选，如：家人、工作）"></div>
        <div><label for="f_type">类型</label><select id="f_type" onchange="renderFields()"></select></div>
        <div><label for="f_enabled">状态</label><select id="f_enabled"><option value="1">启用</option><option value="0">停用</option></select></div>
      </div>
      <div id="f_fields" style="margin-top:14px"></div>
      <label style="display:flex;align-items:center;gap:8px;margin-top:12px;font-size:13px"><input type="checkbox" id="f_adv" onchange="fadvToggle()"> 高级模式（手写 JSON 配置）</label>
      <textarea id="f_json" rows="8" style="display:none;margin-top:8px;width:100%;font-family:monospace;font-size:12px" placeholder='JSON 对象，例如 {"token":"..."} 或 {"url":"...","method":"POST"}'></textarea>
      <div class="ferr" id="f_err" role="alert"></div>
    </div>
    <div class="dlg-f">
      <button type="button" class="ghost" onclick="dlg.close()">取消</button>
      <button type="submit" class="primary">保存</button>
    </div>
  </form>
</dialog>

<div id="toast" aria-live="polite"></div>

<script>
var _LS={},LSOK=(function(){try{localStorage.setItem('__phst','1');localStorage.removeItem('__phst');return true}catch(e){return false}})();
function lsGet(k){try{return LSOK?localStorage.getItem(k):(_LS[k]||null)}catch(e){return null}}
function lsSet(k,v){try{if(LSOK)localStorage.setItem(k,v);else _LS[k]=v}catch(e){_LS[k]=v}}
function lsDel(k){try{if(LSOK)localStorage.removeItem(k);else if(_LS[k])delete _LS[k]}catch(e){}}
var TOKEN=lsGet('pushhub_token')||'', STATE=null, EDIT=null, ME=null;
function h(s){return String(s==null?'':s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;')}
function $(id){return document.getElementById(id)}
function toast(s){var t=$('toast'),d=document.createElement('div');d.textContent=s;t.appendChild(d);setTimeout(function(){d.remove()},3500)}
function showBanner(s){$('bannerText').textContent=s;$('banner').classList.add('show')}
function hideBanner(){$('banner').classList.remove('show')}
async function api(q,opt){
  opt=opt||{};
  opt.headers=Object.assign({'Content-Type':'application/json',Authorization:'Bearer '+TOKEN},opt.headers||{});
  opt.credentials='same-origin';
  var r=await fetch(q,opt);
  if(r.status===401){ var e=new Error('会话验证未通过（可能是网络节点切换导致的短暂延迟）'); e.authFail=true; throw e; }
  return r;
}
function showLogin(){$('loginView').style.display='';$('appHeader').style.display='none';$('appMain').style.display='none';}
function showApp(){$('loginView').style.display='none';$('appHeader').style.display='';$('appMain').style.display='block';}

/* ---------- 登录 ---------- */
$('loginForm').addEventListener('submit',async function(e){
  e.preventDefault();
  var m=$('loginMsg'); m.textContent='登录中…'; m.className='msg';
  var btn=$('loginBtn'); btn.disabled=true;
  try{
    var r=await fetch('/auth/login',{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:$('lu').value.trim(),password:$('lp').value})});
    var j=await r.json().catch(function(){return{}});
    if(r.ok&&j.ok){ TOKEN=j.token; lsSet('pushhub_token',TOKEN); ME=j.user||ME; await boot(); }
    else { m.textContent=(j&&j.error)?('登录失败：'+j.error):('登录失败：HTTP '+r.status); m.className='msg err'; }
  }catch(ex){ m.textContent='网络错误：'+ex.message; m.className='msg err'; }
  btn.disabled=false;
});
async function doLogout(callApi){
  if(callApi!==false){ try{ await fetch('/auth/logout',{method:'POST',credentials:'same-origin',headers:{Authorization:'Bearer '+TOKEN}}); }catch(e){} }
  TOKEN=''; lsDel('pushhub_token'); ME=null; STATE=null; showLogin();
}

/* ---------- Web Push ---------- */
var WP_SUB=null;
function wpStatusMsg(s,cls){ var el=$('wpStatus'); el.textContent=s; el.style.color=cls==='err'?'var(--err)':''; }
function urlB64ToU8(b64){ var st=b64.replace(/-/g,'+').replace(/_/g,'/'); while(st.length%4)st+='='; var bin=atob(st); var out=new Uint8Array(bin.length); for(var i=0;i<bin.length;i++)out[i]=bin.charCodeAt(i); return out; }
async function wpRefresh(){
  var el=$('wpStatus');
  if(!('serviceWorker' in navigator)||!('PushManager' in window)||!('Notification' in window)){ el.textContent='当前浏览器不支持 Web Push（桌面 Chrome/Firefox/Edge 支持；iOS Safari 需先把本站添加到主屏幕）'; return; }
  try{
    var reg=await navigator.serviceWorker.getRegistration('/sw.js');
    WP_SUB=reg?await reg.pushManager.getSubscription():null;
    if(Notification.permission==='denied'){ el.textContent='通知权限已被拒绝：请在浏览器站点设置里允许通知后刷新重试'; return; }
    if(WP_SUB){ el.textContent='已订阅浏览器推送：关闭网页后也能收到系统通知（'+WP_SUB.endpoint.slice(0,46)+'…）。每次往推送接口发消息，这里也会收到一条。'; }
    else el.textContent='尚未订阅。点「开启浏览器通知」授权后，本浏览器即成为一个推送目标，网页关闭也能收到通知。';
  }catch(e){ el.textContent='订阅状态读取失败：'+e.message; }
}
async function wpSubscribe(){
  try{
    var reg=await navigator.serviceWorker.register('/sw.js');
    await navigator.serviceWorker.ready;
    var perm=await Notification.requestPermission();
    if(perm!=='granted'){ wpStatusMsg('未获得通知权限（'+perm+'）','err'); return; }
    var v=await (await api('/api/webpush/vapid')).json();
    if(!v.ok) throw new Error(v.error||'获取服务端公钥失败');
    var sub=await reg.pushManager.subscribe({ userVisibleOnly:true, applicationServerKey:urlB64ToU8(v.publicKey) });
    var j=JSON.parse(JSON.stringify(sub));
    var r=await (await api('/api/webpush/subscribe',{method:'POST',body:JSON.stringify({endpoint:j.endpoint,keys:j.keys})})).json();
    if(!r.ok) throw new Error(r.error||'订阅上报失败');
    toast('浏览器订阅成功，点「发送测试通知」验证');
    wpRefresh();
  }catch(e){ wpStatusMsg('订阅失败：'+e.message,'err'); }
}
async function wpTest(){
  try{
    wpStatusMsg('发送中…');
    var r=await (await api('/api/webpush/test',{method:'POST'})).json();
    if(!r.ok) throw new Error(r.error||('HTTP '+r.status));
    var okN=r.results.filter(function(x){return x.ok}).length;
    if(!r.results.length){ wpStatusMsg('还没有浏览器订阅：先点「开启浏览器通知」'); return; }
    if(okN){ toast('测试通知已发送（'+okN+'/'+r.results.length+' 成功）；网页关闭也会出现在系统通知里'); wpRefresh(); }
    else wpStatusMsg('投递失败：'+r.results.map(function(x){return x.detail}).join('; '),'err');
  }catch(e){ wpStatusMsg('测试发送失败：'+e.message,'err'); }
}
async function wpUnsubscribe(){
  try{
    if(WP_SUB){ var ep=WP_SUB.endpoint; await WP_SUB.unsubscribe(); await api('/api/webpush/unsubscribe',{method:'POST',body:JSON.stringify({endpoint:ep})}); }
    toast('已取消浏览器订阅'); wpRefresh();
  }catch(e){ wpStatusMsg('取消失败：'+e.message,'err'); }
}

/* ---------- 启动 ---------- */
function sleep(ms){return new Promise(function(res){setTimeout(res,ms)})}
async function boot(){
  try{
    var j=null;
    for(var i=0;i<3;i++){
      try{
        var r=await api('/auth/me'); j=await r.json();
        if(j.ok) break;
      }catch(ex){ if(i<2) await sleep(i===0?1500:3000); else throw ex; }
    }
    if(!j||!j.ok) throw new Error('会话无效');
    ME=j.user;
    var s=await api('/api/state'); STATE=await s.json();
    showApp(); renderAll(); loadUsers();
  }catch(e){
    showLogin();
    var m=$('loginMsg');
    if(TOKEN){
      m.textContent='连接失败：'+e.message+'。会话已保留，稍等几秒重试即可；如反复失败，点右上角进入后「退出」清除重登。';
      m.className='msg err';
    }
  }
}
function renderAll(){
  $('whoami').textContent=ME.username+(ME.role==='admin'?' · 管理员':'');
  $('pushurl').textContent=location.origin+'/push/'+ME.pushKey;
  var sel=$('f_type');
  sel.innerHTML=Object.keys(STATE.types).map(function(k){return '<option value="'+k+'">'+h(STATE.types[k].label)+'</option>'}).join('');
  fillSettings(); renderTargets(); renderLogs(STATE.logs); loadMsgs(); wpRefresh();
  renderHero();
  ckLoad();
  renderDoc();
}

/* ---------- 兼容密钥（ADMIN_TOKEN，仅管理员） ---------- */
var CK='';
function ckMask(v){ return v ? v.slice(0,4)+'••••••••'+v.slice(-4) : ''; }
async function ckLoad(){
  if(!ME||ME.role!=='admin'){ $('ckSec').style.display='none'; return; }
  try{
    var j=await (await api('/api/compatkey')).json();
    if(j.ok){ CK=j.key; $('ck_val').value=ckMask(CK); $('ck_val').type='password'; $('ckEye').textContent='显示'; $('ckCopyBtn').style.display='none'; $('ckMsg').textContent=''; $('ckSec').style.display=''; if(typeof renderDoc==='function') renderDoc(); }
  }catch(e){ $('ckMsg').textContent='读取失败：'+e.message; }
}
function ckToggle(){
  var el=$('ck_val');
  if(el.type==='password'){ el.type='text'; el.value=CK; $('ckEye').textContent='隐藏'; $('ckCopyBtn').style.display=''; }
  else { el.type='password'; el.value=ckMask(CK); $('ckEye').textContent='显示'; $('ckCopyBtn').style.display='none'; }
}
function ckCopy(){
  if(navigator.clipboard&&navigator.clipboard.writeText){ navigator.clipboard.writeText(CK).then(function(){toast('密钥已复制')},function(){fallbackCopy(CK)}); }
  else fallbackCopy(CK);
}
async function ckRotate(){
  if(!confirm('重新生成兼容密钥（ADMIN_TOKEN）？\\n\\n· 旧密钥立即失效，/admin 兼容控制台与所有旧客户端需换新密钥\\n· Worker 环境变量会同步更新\\n· 请先复制保存当前密钥以防万一')) return;
  if(!confirm('最终确认：确实要现在重新生成吗？')) return;
  try{
    var r=await api('/api/compatkey/rotate',{method:'POST'}); var j=await r.json();
    if(j.ok){
      CK=j.key;
      $('ck_val').type='text'; $('ck_val').value=CK; $('ckEye').textContent='隐藏'; $('ckCopyBtn').style.display='';
      $('ckMsg').textContent='已重新生成（'+new Date().toLocaleTimeString('zh-CN')+'）。环境变量同步成功，旧密钥已失效。新密钥已显示，请复制保存。';
      toast('兼容密钥已更新，请复制保存新密钥');
    } else showBanner('重新生成失败：'+(j.error||('HTTP '+r.status)));
  }catch(e){ showBanner('重新生成失败：'+e.message); }
}

/* ---------- pushKey ---------- */
async function regenKey(){
  if(!confirm('重新生成推送 Token？旧地址会立即失效，需要更新所有发送端。')) return;
  try{
    var r=await api('/api/pushkey/regenerate',{method:'POST'}); var j=await r.json();
    if(j.ok){ ME.pushKey=j.pushKey; $('pushurl').textContent=location.origin+j.pushPath; toast('推送 Token 已重新生成'); }
    else showBanner('重新生成失败：'+(j.error||'HTTP '+r.status));
  }catch(e){ showBanner('重新生成失败：'+e.message); }
}
function copyUrl(){
  var txt=$('pushurl').textContent;
  if(navigator.clipboard&&navigator.clipboard.writeText){ navigator.clipboard.writeText(txt).then(function(){toast('接口地址已复制')},function(){fallbackCopy(txt)}); }
  else fallbackCopy(txt);
}
function fallbackCopy(txt){
  var ta=document.createElement('textarea');ta.value=txt;ta.style.position='fixed';ta.style.opacity='0';
  document.body.appendChild(ta);ta.select();
  try{document.execCommand('copy');toast('接口地址已复制')}catch(e){toast('复制失败，请长按地址手动复制')}
}

/* ---------- 设置 ---------- */
function fillSettings(){
  var s=STATE.settings||{};
  $('s_hostImage').checked=!!s.hostImage;
  $('s_imageTtl').value=s.imageTtl!=null?s.imageTtl:3600;
  $('s_maxLogs').value=s.maxLogs!=null?s.maxLogs:50;
}
async function saveSettings(){
  var btn=$('saveSetBtn'); btn.disabled=true;
  var body={hostImage:$('s_hostImage').checked,imageTtl:Math.max(60,parseInt($('s_imageTtl').value,10)||3600),maxLogs:Math.max(1,parseInt($('s_maxLogs').value,10)||50)};
  try{
    var r=await api('/api/settings',{method:'POST',body:JSON.stringify(body)});
    if(!r.ok) throw new Error('HTTP '+r.status);
    STATE.settings=body; fillSettings(); toast('推送设置已保存');
  }catch(e){ showBanner('保存设置失败：'+e.message); }
  btn.disabled=false;
}

/* ---------- 目标 ---------- */
function targetClass(t){
  if(t._testing) return 'testing';
  if(t._lastOk===false) return 'bad';
  if(t.enabled===false) return 'off';
  return '';
}
function renderTargets(){
  fillSendUI();
  var box=$('targets'), ts=(STATE&&STATE.targets)||[];
  var on=ts.filter(function(t){return t.enabled!==false}).length;
  $('cnt').textContent=ts.length?ts.length+' 个 · 启用 '+on+' 个':'';
  if(!ts.length){box.innerHTML='<div class="empty">还没有推送目标。点下方「添加目标」，配好第一个渠道就能开始收通知。</div>';return}
  box.innerHTML=ts.map(function(t){
    var lab=(STATE.types[t.type]||{}).label||t.type;
    var keys=Object.keys(t.config||{}).filter(function(k){return t.config[k]}).map(function(k){return k+'='+h(t.config[k]).slice(0,64)}).join(' · ');
    return '<div class="t '+targetClass(t)+'" data-id="'+h(t.id)+'">'
      +'<span class="led" aria-hidden="true"></span>'
      +'<div class="body"><div class="name">'+h(t.name||lab)
      +'<span class="tag">'+h(lab)+'</span>'+(t.group?'<span class="tag">'+h(t.group)+'</span>':'')
      +(t.enabled===false?'<span class="tag">已停用</span>':'')
      +'</div>'
      +(keys?'<div class="meta">'+keys+'</div>':'')
      +'<div class="testline" id="tr_'+h(t.id)+'"></div></div>'
      +'<div class="actions">'
      +'<button class="ghost" data-act="test">测试</button>'
      +'<button class="ghost" data-act="toggle">'+(t.enabled===false?'启用':'停用')+'</button>'
      +'<button class="ghost" data-act="edit">编辑</button>'
      +'<button class="danger" data-act="del">删除</button>'
      +'</div></div>';
  }).join('');
}
$('targets').addEventListener('click',function(e){
  var btn=e.target.closest('[data-act]'); if(!btn) return;
  var wrap=btn.closest('.t'); var id=wrap.getAttribute('data-id');
  var act=btn.getAttribute('data-act');
  if(act==='test') testOne(id);
  else if(act==='toggle') toggle(id);
  else if(act==='edit') openEdit(id);
  else if(act==='del') del(id);
});
function renderFields(prefill){
  var type=$('f_type').value, def=STATE.types[type]; if(!def) return;
  $('f_fields').innerHTML='<div class="fgrid two">'+def.fields.map(function(f){
    var v=prefill&&prefill[f.key]!=null?prefill[f.key]:(f.def||'');
    var long=f.key==='headers'||f.key==='body'||f.key==='webhook'||f.key==='url';
    var ctl=long
      ?'<textarea id="c_'+h(f.key)+'" rows="3" '+(f.required?'required':'')+' placeholder="'+h(f.ph||'')+'">'+h(v)+'</textarea>'
      :'<input id="c_'+h(f.key)+'" '+(f.required?'required':'')+' value="'+h(v)+'" placeholder="'+h(f.ph||'')+'">';
    return '<div><label for="c_'+h(f.key)+'"'+(f.required?' class="req"':'')+'>'+h(f.label)+'</label>'+ctl+'</div>';
  }).join('')+'</div>'
  +(def.image?'<div class="fhint">该平台支持图片（'+({native:'直接上传',url:'转图片链接后附带'}[def.image]||'')+'）</div>'
             :'<div class="fhint">该平台只接收文字，推送里的图片会被忽略。</div>');
}
function fadvToggle(){
  var on=$('f_adv').checked;
  $('f_json').style.display=on?'':'none';
  $('f_fields').style.display=on?'none':'';
}
function openAdd(){
  EDIT=null; $('dlgTitle').textContent='添加目标';
  $('f_name').value=''; $('f_group').value=''; $('f_enabled').value='1'; $('f_err').textContent='';
  $('f_adv').checked=false; fadvToggle(); $('f_json').value='';
  renderFields(null); dlg.showModal(); $('f_name').focus();
}
function openEdit(id){
  var t=STATE.targets.find(function(x){return x.id===id}); if(!t) return;
  EDIT=t; $('dlgTitle').textContent='编辑目标';
  $('f_name').value=t.name||''; $('f_group').value=t.group||''; $('f_type').value=t.type;
  $('f_enabled').value=t.enabled===false?'0':'1'; $('f_err').textContent='';
  var known=!!STATE.types[t.type];
  $('f_adv').checked=!known; fadvToggle();
  if(known) renderFields(t.config||{});
  $('f_json').value=JSON.stringify(t.config||{});
  dlg.showModal();
}
function collect(){
  var type=$('f_type').value, cfg={};
  if($('f_adv').checked){
    var p=JSON.parse($('f_json').value.trim()||'{}');
    if(!p||typeof p!=='object'||Array.isArray(p)) throw new Error('配置必须是 JSON 对象');
    return {name:$('f_name').value.trim(),group:$('f_group').value.trim(),type:type,enabled:$('f_enabled').value==='1',config:p};
  }
  var def=STATE.types[type]; if(!def) throw new Error('未知渠道类型，请改用高级模式');
  def.fields.forEach(function(f){
    var el=$('c_'+f.key); if(el && el.value.trim()!=='') cfg[f.key]=el.value.trim();
  });
  return {name:$('f_name').value.trim(),group:$('f_group').value.trim(),type:type,enabled:$('f_enabled').value==='1',config:cfg};
}
$('dlgForm').addEventListener('submit',function(e){
  e.preventDefault();
  if($('f_adv').checked){
    try{ collect(); }
    catch(ex){ $('f_err').textContent='高级模式：'+(ex&&ex.message?ex.message:'JSON 解析失败，请检查格式'); return; }
  } else {
    var missing=[];
    STATE.types[$('f_type').value].fields.forEach(function(f){
      if(f.required){var el=$('c_'+f.key); if(!el||!el.value.trim()) missing.push(f.label)}
    });
    if(missing.length){$('f_err').textContent='请填写必填项：'+missing.join('、');return}
  }
  $('f_err').textContent='';
  saveTarget();
});
async function saveTarget(){
  var t=collect(); if(!t.name) t.name=STATE.types[t.type].label;
  if(EDIT){ t.id=EDIT.id; var i=STATE.targets.indexOf(EDIT); STATE.targets[i]=t }
  else { t.id=Math.random().toString(36).slice(2,10); STATE.targets.push(t) }
  try{
    await pushTargets();
    dlg.close(); renderTargets(); toast('目标「'+t.name+'」已保存');
  }catch(e){}
}
async function pushTargets(){
  try{
    var r=await api('/api/targets',{method:'POST',body:JSON.stringify({targets:STATE.targets})});
    if(!r.ok) throw new Error('HTTP '+r.status);
    hideBanner();
  }catch(e){
    showBanner('保存到服务失败：'+e.message+'。改动只在本页生效，修复后请重新保存。');
    throw e;
  }
}
async function del(id){ if(!confirm('确认删除这个目标？')) return;
  STATE.targets=STATE.targets.filter(function(x){return x.id!==id});
  try{ await pushTargets(); }catch(e){ renderTargets(); return }
  renderTargets(); toast('目标已删除'); }
async function toggle(id){ var t=STATE.targets.find(function(x){return x.id===id});
  t.enabled=(t.enabled===false);
  try{ await pushTargets(); }catch(e){ renderTargets(); return }
  renderTargets(); toast(t.enabled===false?'已停用':'已启用'); }
async function testOne(id){
  var t=STATE.targets.find(function(x){return x.id===id}); if(!t) return;
  t._testing=true; t._lastOk=null; renderTargets();
  try{
    var r=await api('/api/test',{method:'POST',body:JSON.stringify({id:id})});
    var j=await r.json().catch(function(){return{}});
    t._testing=false; t._lastOk=!!j.ok;
    renderTargets();
    var el=$('tr_'+id);
    if(el) el.innerHTML='<span class="'+(j.ok?'ok':'err')+'">'+(j.ok?'投递成功':'投递失败')+'</span>'+(j.detail?' · '+h(j.detail):'');
  }catch(e){ t._testing=false; t._lastOk=false; renderTargets(); }
}
async function testAll(){
  var btn=$('testAllBtn'); btn.disabled=true; btn.textContent='测试中…';
  for(var i=0;i<STATE.targets.length;i++){ await testOne(STATE.targets[i].id) }
  btn.disabled=false; btn.textContent='全部测试';
  var ok=STATE.targets.filter(function(t){return t._lastOk===true}).length;
  toast('测试完成：'+ok+'/'+STATE.targets.length+' 个成功');
}
async function clearTargets(){ if(!confirm('清空全部推送目标？')) return;
  try{ var r=await api('/api/cleartargets',{method:'POST'}); var j=await r.json();
    if(j.ok){ STATE.targets=[]; renderTargets(); toast('目标已清空'); } }catch(e){}
}

/* ---------- 日志 ---------- */
function renderLogs(logs){
  var box=$('logs');
  logs=logs||[]; $('logcnt').textContent=logs.length?logs.length+' 条':'';
  if(!logs.length){box.innerHTML='<div class="empty">还没有推送记录。往接口发一条消息后，这里会显示每个渠道的投递结果。</div>';return}
  box.innerHTML=logs.map(function(l){
    var s=l.summary||{};
    var allOk=(s.total||0)>0&&(s.ok||0)===(s.total||0);
    var detail=(l.results||[]).map(function(r){return '<span class="chip2 '+(r.ok?'ok':'err')+'">'+h(r.name)+'</span>'}).join('');
    return '<div class="log"><div class="head"><b>'+h(l.title||'(无标题)')+'</b>'
      +'<span class="ratio '+(allOk?'ok':'err')+'">'+(s.ok||0)+'/'+(s.total||0)+'</span>'
      +(l.hasImage?'<span class="chip2">图片 '+Math.round((l.imageBytes||0)/1024)+'KB</span>':'')
      +'<span class="when">'+h(new Date(l.at).toLocaleString('zh-CN'))+'</span></div>'
      +(detail?'<div class="chips">'+detail+'</div>':'')
      +(l.content?'<div class="content">'+h(l.content)+'</div>':'')
      +'</div>';
  }).join('');
}
async function loadLogs(){ try{ var r=await api('/api/logs'); var j=await r.json(); STATE.logs=j.logs; renderLogs(j.logs); }catch(e){} }
async function clearLogs(){ if(!confirm('清空全部推送记录？')) return;
  try{ await api('/api/logs',{method:'DELETE'}); loadLogs(); toast('记录已清空'); }catch(e){} }
/* ---------- 消息（收发记录 + 重发 + AI 总结） ---------- */
var MSGS=[],MOPEN={};
function mapiMsg(q,opt){return api(q,opt);}
var EP_MSGS='/api/messages',EP_SEND='/api/send',EP_RESEND='/api/messages/resend',EP_SUMMARY='/api/summary';
function mTime(ts){var d=new Date(ts),p=function(x){return (x<10?'0':'')+x};return (d.getMonth()+1)+'月'+d.getDate()+'日 '+p(d.getHours())+':'+p(d.getMinutes())}
async function loadMsgs(){try{var r=await mapiMsg(EP_MSGS);var j=await r.json();MSGS=j.messages||[];renderMsgs()}catch(e){}}
function mFilt(m){
  var q=($('m_search').value||'').trim().toLowerCase();
  if(q&&(m.title||'').toLowerCase().indexOf(q)<0&&(m.content||'').toLowerCase().indexOf(q)<0)return false;
  var f=$('m_filter').value,rs=m.results||[],okn=rs.filter(function(r){return r.ok}).length;
  if(f==='ok'&&okn<rs.length)return false;
  if(f==='fail'&&okn===rs.length)return false;
  return true;
}
function mItem(m){
  var rs=m.results||[],okn=rs.filter(function(r){return r.ok}).length;
  var rows='';
  if(MOPEN[m.id]){rows=rs.map(function(r){return '<div style="font-size:12px;color:var(--muted);padding:2px 0">'+h(r.type)+'：'+(r.ok?'<span style="color:var(--ok)">成功</span>':'<span style="color:var(--err)">失败</span>')+(r.detail?' · '+h(String(r.detail).slice(0,120)):'')+'</div>'}).join('')}
  return '<div style="border-top:1px solid var(--line);padding:10px 2px">'
    +'<div style="display:flex;gap:8px;align-items:baseline;flex-wrap:wrap"><b>'+h(m.title||'(无标题)')+'</b>'
    +'<span style="font-size:12px;color:var(--muted)">'+mTime(m.ts)+'</span>'
    +(rs.length?('<span style="font-size:12px;color:'+(okn===rs.length?'var(--ok)':'var(--err)')+'">'+okn+'/'+rs.length+' 成功</span>'):'<span style="font-size:12px;color:var(--muted)">未投递（无启用目标）</span>')+'</div>'
    +'<div style="font-size:13px;color:var(--muted);white-space:pre-wrap;max-height:96px;overflow:hidden">'+h(m.content||'')+'</div>'
    +'<div class="row" style="margin-top:6px">'
    +'<button class="ghost" style="min-height:32px;padding:4px 10px;font-size:12px" data-id="'+m.id+'" onclick="mtoggle(this.dataset.id)">详情</button>'
    +'<button class="ghost" style="min-height:32px;padding:4px 10px;font-size:12px" data-id="'+m.id+'" onclick="resendMsg(this.dataset.id)">重发</button>'
    +'<button class="ghost" style="min-height:32px;padding:4px 10px;font-size:12px" data-id="'+m.id+'" onclick="summarizeOne(this.dataset.id)">AI 总结</button>'
    +'</div>'+(rows?'<div style="margin-top:6px">'+rows+'</div>':'')+'</div>';
}
function renderMsgs(){
  var list=MSGS.filter(mFilt);
  $('msgcnt').textContent=list.length+'/'+MSGS.length;
  $('msgs').innerHTML=list.length?list.map(mItem).join(''):'<div class="empty">还没有消息记录；上方发送推送，或等外部推送进来后显示</div>';  renderHero();
}
function mtoggle(id){if(MOPEN[id])delete MOPEN[id];else MOPEN[id]=1;renderMsgs()}
async function sendMsg(){
  var content=($('m_content').value||'').trim();
  if(!content){toast('内容不能为空');return}
  var sel=pickSendIds();
  var body={title:($('m_title').value||'').trim(),content:content};
  var boxes=document.querySelectorAll('.tgid');
  if(sel.ids.length && sel.ids.length < boxes.length) body.targets=sel.ids;
  if(sel.groups) body.groups=sel.groups;
  try{
    var r=await mapiMsg(EP_SEND,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
    var j=await r.json().catch(function(){return{}});
    if(j.ok){$('m_title').value='';$('m_content').value='';toast('已发送');loadMsgs()}
    else toast('发送失败：'+(j.error||('HTTP '+r.status)));
  }catch(e){toast('发送失败：'+e.message)}
}
function pickSendIds(){
  var ids=[];var boxes=document.querySelectorAll('.tgid:checked');
  boxes.forEach(function(x){ids.push(x.value)});
  var g=$('m_group')?$('m_group').value:'';
  return {ids:ids,groups:g?[g]:undefined};
}
async function sendOne(){
  var id=$('s1_target')?$('s1_target').value:'', content=($('s1_content').value||'').trim();
  if(!id){toast('请先选择目标');return}
  if(!content){toast('内容不能为空');return}
  try{
    var r=await mapiMsg(EP_SEND,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({title:($('s1_title').value||'').trim(),content:content,targets:[id]})});
    var j=await r.json().catch(function(){return{}});
    if(j.ok){$('s1_title').value='';$('s1_content').value='';toast('已发送给 1 个目标');loadMsgs()}
    else toast('发送失败：'+(j.error||('HTTP '+r.status)));
  }catch(e){toast('发送失败：'+e.message)}
}
function fillSendUI(){
  var ts=(STATE&&STATE.targets||[]).filter(function(t){return t.enabled!==false});
  var gs={}; ts.forEach(function(t){var g=String(t.group||'').trim(); if(g) gs[g]=1});
  var s1=$('s1_target');
  if(s1){var cur=s1.value; s1.innerHTML=ts.map(function(t){var g=t.group?'（'+h(t.group)+'）':'';return '<option value="'+h(t.id)+'">'+h(t.name||t.id)+g+'</option>'}).join('')||'<option value="">（无启用目标）</option>'; if(cur) s1.value=cur;}
  var sel=$('m_group');
  if(sel){var cur2=sel.value; var opts='<option value="">全部分组（广播）</option>'+Object.keys(gs).map(function(g){return '<option value="'+h(g)+'">'+h(g)+'</option>'}).join(''); sel.innerHTML=opts; sel.value=(cur2&&gs[cur2])?cur2:'';}
  renderSendTargets(); renderApiExamples();
}
function renderSendTargets(){
  var box=$('m_targets'); if(!box) return;
  var g=$('m_group')?$('m_group').value:'';
  var ts=(STATE&&STATE.targets||[]).filter(function(t){return t.enabled!==false&&(!g||String(t.group||'')===g)});
  box.innerHTML=ts.length?ts.map(function(t){return '<label class="tgchk"><input type="checkbox" class="tgid" value="'+h(t.id)+'" checked> '+h(t.name||t.id)+(t.group?' <span class="tag">'+h(t.group)+'</span>':'')+'</label>'}).join(''):'<span class="empty">该分组暂无启用目标</span>';
}

var DOC_GTAB='mine', DOC_API='send', DOC_METHOD='GET', DOC_PAGE=1;
var NL2=String.fromCharCode(10);
function docGroupTab(t){DOC_GTAB=t;DOC_PAGE=1;renderDoc()}
function docApiTab(t){DOC_API=t;renderDoc()}
function docMethod(m){DOC_METHOD=m;renderDoc()}
function docMask(v){var x=String(v||'');return x.length>10?x.slice(0,4)+'******'+x.slice(-4):(x?x.slice(0,2)+'**':'（未获取）')}
function docTable(cols,rows){
  var NL=String.fromCharCode(10);
  var head='<table class="dtable"><thead><tr>'+cols.map(function(c){return '<th>'+h(c)+'</th>'}).join('')+'</tr></thead><tbody>';
  var body=rows.map(function(r){return '<tr>'+r.map(function(c){return '<td>'+h(String(c))+'</td>'}).join('')+'</tr>'}).join(NL);
  return head+body+'</tbody></table>';
}
function renderDoc(){
  var NL=String.fromCharCode(10), Q=String.fromCharCode(39);
  var tok=$('doc_token'); if(!tok) return;
  var full=(typeof CK!=='undefined'&&CK)?CK:'';
  var tb='<div class="row" style="align-items:center;gap:8px"><span class="mono">'+h(docMask(full))+'</span>';
  if(full) tb+='<button class="ghost" onclick="docEye()">显示/隐藏</button>';
  if(typeof ckCopy==='function') tb+='<button class="ghost" onclick="ckCopy()">一键复制</button>';
  if(typeof ckRotate==='function') tb+='<button class="ghost" onclick="ckRotate()">更换 token</button>';
  tok.innerHTML=tb+'</div>';
  var mt=$('doc_msgtoken');
  if(mt){
    var path=(STATE&&STATE.pushPath)||'/push/pkXX…';
    var base=location.origin+path;
    mt.innerHTML='<div class="mono">'+h(base)+'</div><div class="row" style="margin-top:8px">'
      +'<button class="primary" onclick="copyUrl()">一键复制</button>'
      +(typeof regenKey==='function'?'<button class="ghost" onclick="regenKey()">刷新 / 重新生成</button>':'')+'</div>'
      +'<div class="hint">消息 token 和用户 token 均可用于发送消息；重新生成后旧地址立即失效。</div>';
  }
  var gb=$('doc_groups');
  if(gb){
    var ts=(STATE&&STATE.targets)||[];
    var gs={}; ts.forEach(function(t){var g=String(t.group||'').trim()||'未分组';(gs[g]=gs[g]||[]).push(t)});
    var names=Object.keys(gs).sort();
    if(DOC_GTAB==='joined'){
      gb.innerHTML='<div class="empty">PushHub 暂无「加入他人群组」机制；你创建的群组显示在「创建的群组」页签。</div>';
    }else if(!names.length){
      gb.innerHTML='<div class="empty">暂无群组。给推送目标设置「分组 / 标签」后即可按组定向推送。</div>';
    }else{
      var per=10, pages=Math.max(1,Math.ceil(names.length/per));
      if(DOC_PAGE>pages) DOC_PAGE=pages;
      var slice=names.slice((DOC_PAGE-1)*per,DOC_PAGE*per);
      var rows=slice.map(function(g){
        var arr=gs[g], chans={}; arr.forEach(function(t){chans[t.type]=1});
        return [g, encodeURIComponent(g), arr.length+' 个目标 · '+Object.keys(chans).join('/')];
      });
      var pager='<div class="pager"><span>共 '+names.length+' 条记录</span><span>'+per+' 行/页</span>';
      for(var p=1;p<=pages;p++) pager+='<button class="'+(p===DOC_PAGE?'on':'')+'" onclick="docPage('+p+')">'+p+'</button>';
      pager+='<span>跳至 <input id="doc_jump" type="number" min="1" max="'+pages+'" style="width:56px;min-height:32px"> 页 <button onclick="docJump()">跳转</button></span></div>';
      gb.innerHTML=docTable(['群组名称','群组编码','备注'],rows)+pager;
    }
  }
  var ap=$('doc_api');
  if(ap){
    var pushPath=(STATE&&STATE.pushPath)||'/push/pkXX…';
    var base=location.origin+pushPath;
    var lines=[];
    if(DOC_API==='multi'){
      lines=['多渠道发送接口：PushHub 通过「推送目标」配置多渠道（企业微信/钉钉/飞书/Telegram/Bark/ntfy/Webhook 等 17 种）。',
        '一次调用按目标 fan-out，无需为每渠道单独写接口。',
        'curl -X POST '+base+' -H "Content-Type: application/json" -d '+Q+'{"title":"通知","content":"多渠道广播"}'+Q];
    }else if(DOC_API==='mail'){
      lines=['邮件推送：在「推送目标」里添加 email 类型目标并配置 SMTP 后，即可随广播/分组发送。',
        'PushHub 不单独提供邮件接口；邮件作为投递渠道之一参与 fan-out。'];
    }else{
      if(DOC_METHOD==='GET') lines=['GET 直推（参数走 URL query，需 URL 编码）：',base+'?title=标题&content=内容'];
      else if(DOC_METHOD==='POST') lines=['POST JSON（推荐）：','curl -X POST '+base+' -H "Content-Type: application/json" -d '+Q+'{"title":"通知","content":"你好","targets":["目标ID"],"targetGroups":["分组名"]}'+Q];
      else lines=[DOC_METHOD+'：PushHub 推送接口仅支持 GET / POST；PUT / DELETE 会返回 404。'];
    }
    var params=[
      ['token / pushKey','是','无','推送地址中的密钥；泄露会导致账号被冒用'],
      ['title','否','推送通知','消息标题'],
      ['content','是','无','消息正文（JSON / 表单 / 纯文本均可）'],
      ['targets','否','全部启用目标','目标 ID 数组；单个 ID = 一对一，多个 = 一对多定向'],
      ['targetGroups','否','无','分组名数组；按组定向（与 targets 二选一）'],
      ['group','否','无','GET query 的协作空间分组（与 targetGroups 不同语义）'],
      ['image','否','无','图片（base64 / multipart 文件）']
    ];
    ap.innerHTML='<div class="hint">请求地址：'+h(base)+'（密钥已脱敏，完整地址见「推送地址」面板）</div>'
      +'<div class="dcode">'+h(lines.join(NL))+'</div>'
      +'<button class="ghost exbtn" onclick="copyDocCode()">复制示例</button>'
      +'<div class="doctitle" style="margin-top:12px">请求参数</div>'
      +docTable(['参数名称','是否必须','默认值','描述'],params);
  }
  var tp=$('doc_tpl');
  if(tp) tp.innerHTML=docTable(['模板名称','描述'],[
    ['text','纯文本（默认）；换行原样保留'],
    ['markdown','Markdown 文本；由支持 Markdown 的渠道渲染'],
    ['html','HTML 文本；由支持 HTML 的渠道渲染'],
    ['（说明）','PushHub 按原文投递，模板由各渠道自行处理；不提供 pushplus 的 cloudMonitor/jenkins 等专用模板']
  ]);
  var cn=$('doc_chn');
  if(cn){
    var types=(STATE&&STATE.types)||{};
    var rows=Object.keys(types).map(function(k){return [k,types[k].label||k,'免费','自建渠道，配置见「推送目标」']});
    cn.innerHTML=rows.length?docTable(['渠道编码','名称','是否免费','描述'],rows):'<div class="empty">连接后显示渠道枚举</div>';
  }
  var cd=$('doc_codes');
  if(cd) cd.innerHTML=docTable(['返回码','说明'],[
    ['200','执行成功'],['401','请求未授权（密钥错误或缺失）'],['403','账号被禁用或 IP 未授权'],
    ['404','接口或目标不存在'],['500','系统异常，请稍后再试'],
    ['900','请求次数过多，账号使用受限'],['903','无效的推送 token'],['999','服务端验证错误（查看返回内容）']
  ]);
}
function docEye(){var e=$('ck_val');if(e){if(e.type==='password'){e.type='text';e.value=(typeof CK!=='undefined'&&CK)?CK:e.value}else{e.type='password';e.value=ckMask(e.value)}}renderDoc()}
function docPage(p){DOC_PAGE=p;renderDoc()}
function docJump(){var e=$('doc_jump');if(e){var p=parseInt(e.value,10);if(p>0){DOC_PAGE=p;renderDoc()}}}
function copyDocCode(){var pre=document.querySelector('#doc_api .dcode');if(!pre)return;var t=pre.textContent;
  if(navigator.clipboard&&navigator.clipboard.writeText){navigator.clipboard.writeText(t).then(function(){toast('示例已复制')},function(){fallbackCopy(t)})}else fallbackCopy(t)}
function docQueryResult(){
  var box=$('doc_result'); if(!box) return;
  var ids=String(($('doc_qid').value||'')).split(',').map(function(x){return x.trim()}).filter(Boolean);
  if(!ids.length){box.textContent='请输入消息流水号';return}
  var found=[];
  for(var i=0;i<MSGS.length;i++){
    var m=MSGS[i]; if(ids.indexOf(String(m.id))<0) continue;
    var rs=(m.results||[]).map(function(r){return (r.targetId||'?')+'：'+(r.ok?'成功':'失败')+(r.detail?'（'+r.detail+'）':'')});
    found.push('流水号 '+m.id+' · '+(m.title||'无标题')+NL2+(rs.length?rs.join(NL2):'无投递记录'));
  }
  box.textContent=found.length?found.join(NL2+NL2):'未找到对应流水号（仅可查询当前账号消息记录）';
}
function renderApiExamples(){
  var pushPath=(STATE&&STATE.pushPath)||'/push/pkXX…';
  var base=location.origin+pushPath;
  var NL=String.fromCharCode(10), Q=String.fromCharCode(39);
  var ex=['1) GET 直推：', base+'?title=标题&content=内容（URL 编码）', '',
    '2) 一对一（指定单个目标）：',
    'curl -X POST '+base+' -H "Content-Type: application/json" -d '+Q+'{"title":"通知","content":"你好","targets":["目标ID"]}'+Q, '',
    '3) 一对多（广播全部启用目标）：',
    'curl -X POST '+base+' -H "Content-Type: application/json" -d '+Q+'{"title":"通知","content":"广播"}'+Q, '',
    '4) 按组定向（目标编辑时设置分组）：',
    'curl -X POST '+base+' -H "Content-Type: application/json" -d '+Q+'{"title":"通知","content":"组内广播","targetGroups":["分组名"]}'+Q];
  function mk(boxId){
    var el=document.getElementById(boxId); if(!el) return;
    el.innerHTML='<div class="exrow"><b>调用方式示例</b>（密钥已脱敏，完整地址见「推送地址」面板）'
      +'<button class="ghost exbtn" onclick="copyExample(this)">复制示例</button></div>'
      +'<pre class="excode">'+h(ex.join(NL))+'</pre>'
      +'<div class="exnote">差异：不带 targets/targetGroups = 全部启用目标（一对多广播）；targets=[单个ID] = 一对一；targets=[多个] 或 targetGroups=[分组] = 一对多定向。</div>';
  }
  mk('m_apiex'); mk('s1_apiex');
}
function copyExample(btn){
  var box=btn.closest('.apiex'); var pre=box?box.querySelector('.excode'):null;
  var txt=pre?pre.textContent:'';
  navigator.clipboard.writeText(txt).then(function(){toast('示例已复制')},function(){toast('复制失败，请手动选择')});
}
async function resendMsg(id){try{
  var r=await mapiMsg(EP_RESEND,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({id:id})});
  var j=await r.json().catch(function(){return{}});
  if(j.ok){toast('已重发');loadMsgs()}else toast('重发失败：'+(j.error||('HTTP '+r.status)));
}catch(e){toast('重发失败：'+e.message)}}
async function doSummary(body){
  var el=$('m_sum');el.style.display='block';el.className='msg';el.textContent='AI 总结生成中…';
  try{
    var r=await mapiMsg(EP_SUMMARY,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
    var j=await r.json().catch(function(){return{}});
    if(j.ok){el.className='msg ok';el.textContent=j.summary||'(空)'}
    else{el.className='msg err';el.textContent=j.error||('HTTP '+r.status)}
  }catch(e){el.className='msg err';el.textContent='总结失败：'+e.message}
}
function summarizeMsgs(){doSummary({scope:'today'})}
function summarizeOne(id){doSummary({scope:'single',id:id})}


/* ---------- 改密 ---------- */
async function changePw(){
  var cur=$('pw_cur').value, nw=$('pw_new').value, m=$('pwMsg');
  if(!cur||!nw){ m.textContent='请填写当前密码和新密码'; m.className='msg err'; return }
  if(nw.length<6){ m.textContent='新密码至少 6 位'; m.className='msg err'; return }
  var btn=$('pwBtn'); btn.disabled=true; m.textContent='保存中…'; m.className='msg';
  try{
    var r=await api('/auth/password',{method:'POST',body:JSON.stringify({currentPassword:cur,newPassword:nw})});
    var j=await r.json().catch(function(){return{}});
    if(r.ok&&j.ok){ m.textContent='密码已更新，请退出后用新密码重新登录'; m.className='msg ok'; $('pw_cur').value=''; $('pw_new').value=''; toast('密码已更新'); }
    else { m.textContent='失败：'+(j.error||('HTTP '+r.status)); m.className='msg err'; }
  }catch(e){ m.textContent='失败：'+e.message; m.className='msg err'; }
  btn.disabled=false;
}

/* ---------- 用户管理（管理员） ---------- */
async function loadUsers(){
  if(!ME||ME.role!=='admin') return;
  try{
    var r=await api('/api/admin/users'); var j=await r.json();
    var tb=$('userTable');
    if(!j.ok||!(j.users||[]).length){ tb.innerHTML='<tr><td class="empty">暂无用户</td></tr>'; return }
    tb.innerHTML='<tr><th>用户名</th><th>角色</th><th>状态</th><th>Token 尾号</th><th>操作</th></tr>'+j.users.map(function(u){
      return '<tr><td>'+h(u.username)+'</td><td>'+h(u.role)+'</td><td>'+h(u.status)+'</td><td class="mono">'+h(u.pushKeyTail||'')+'</td>'
        +'<td><div class="row">'
        +(u.status==='active'?'<button class="ghost" data-ua="dis" data-uid="'+h(u.id)+'">停用</button>':'<button class="ghost" data-ua="en" data-uid="'+h(u.id)+'">启用</button>')
        +'<button class="ghost" data-ua="pw" data-uid="'+h(u.id)+'" data-uname="'+h(u.username)+'">改密</button>'
        +'<button class="danger" data-ua="del" data-uid="'+h(u.id)+'">删除</button>'
        +'</div></td></tr>';
    }).join('');
  }catch(e){}
}
$('userTable').addEventListener('click',async function(e){
  var b=e.target.closest('[data-ua]'); if(!b) return;
  var uid=b.getAttribute('data-uid'), act=b.getAttribute('data-ua');
  try{
    if(act==='dis'||act==='en'){
      var r=await api('/api/admin/users/'+uid,{method:'PATCH',body:JSON.stringify({status:act==='dis'?'disabled':'active'})});
      var j=await r.json().catch(function(){return{}});
      if(!r.ok||!j.ok) throw new Error(j.error||('HTTP '+r.status));
      loadUsers(); toast('已更新');
    } else if(act==='pw'){
      var np=prompt('为 '+b.getAttribute('data-uname')+' 设置新密码（至少 6 位）：');
      if(!np) return;
      if(np.length<6){ alert('新密码至少 6 位'); return }
      var r2=await api('/api/admin/users/'+uid,{method:'PATCH',body:JSON.stringify({password:np})});
      var j2=await r2.json().catch(function(){return{}});
      if(!r2.ok||!j2.ok) throw new Error(j2.error||('HTTP '+r2.status));
      toast('密码已更新');
    } else if(act==='del'){
      if(!confirm('确认删除该用户？')) return;
      var r3=await api('/api/admin/users/'+uid,{method:'DELETE'});
      var j3=await r3.json().catch(function(){return{}});
      if(!r3.ok||!j3.ok) throw new Error(j3.error||('HTTP '+r3.status));
      loadUsers(); toast('已删除');
    }
  }catch(ex){ $('auMsg').textContent='操作失败：'+ex.message; $('auMsg').className='msg err'; }
});
async function addUser(){
  var m=$('auMsg'), name=$('au_name').value.trim(), pass=$('au_pass').value, role=$('au_role').value;
  m.textContent=''; m.className='msg';
  if(name.length<2||pass.length<6){ m.textContent='用户名至少 2 字符，密码至少 6 位'; m.className='msg err'; return }
  try{
    var r=await api('/api/admin/users',{method:'POST',body:JSON.stringify({username:name,password:pass,role:role})});
    var j=await r.json().catch(function(){return{}});
    if(r.ok&&j.ok){ m.textContent='已创建 '+name; m.className='msg ok'; $('au_name').value=''; $('au_pass').value=''; loadUsers(); toast('用户已创建'); }
    else { m.textContent='创建失败：'+(j.error||('HTTP '+r.status)); m.className='msg err'; }
  }catch(e){ m.textContent='创建失败：'+e.message; m.className='msg err'; }
}


/* ---------- pushplus 风格导航 ---------- */
function tgSec(id){var e=$(id);if(!e)return;e.style.display=(e.style.display==='none')?'block':'none'}
function openSec(id,focus){var e=$(id);if(!e)return;e.style.display='block';try{e.scrollIntoView({behavior:'smooth',block:'start'})}catch(x){e.scrollIntoView()};if(focus){var f=$(focus);if(f)setTimeout(function(){try{f.focus()}catch(x){}},400)}}
function navSend(){openSec(SEC_MSG,'m_title')}
function navMsgs(){openSec(SEC_MSG,'m_search')}
function navTargets(){openSec('sec-targets')}
function navApi(){openSec('sec-api')}
function navSettings(){openSec('sec-settings')}
function doToday(){openSec(SEC_MSG);summarizeMsgs()}
function toggleMenu(row){row.classList.toggle('open')}

function navWpush(){openSec('sec-wpush')}
function navLogs(){openSec('sec-logs')}
function navAccount(){openSec('sec-account')}
function navAdmin(){openSec('sec-admin')}
var SEC_MSG='sec-msgs';
function renderHero(){
  var a=$('heroAvatar');if(!a)return;
  var name=(ME&&ME.username)?ME.username:'用户';
  a.textContent=name.slice(0,1).toUpperCase();
  $('heroName').textContent=name+((ME&&ME.role==='admin')?' · 管理员':'');
  var tgn=(STATE&&STATE.targets)?STATE.targets.length:0;
  var today=0;var d=new Date();d.setHours(0,0,0,0);
  for(var i=0;i<MSGS.length;i++){if((MSGS[i].ts||0)>=d.getTime())today+=1}
  $('heroStats').textContent='目标 '+tgn+' · 消息 '+MSGS.length+' · 今日 '+today;
  var ta=$('tile-admin');if(ta)ta.style.display=(ME&&ME.role==='admin')?'':'none';
}
/* ---------- 初始化 ---------- */
var dlg=document.getElementById('dlg');
if(TOKEN) boot(); else showLogin();
</script>
</body>
</html>
`;

const LOGIN_HTML = `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="dark"><title>PushHub 登录</title>
<style>body{background:#0C111B;color:#E6EAF2;font-family:system-ui,sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0}
.card{background:#131B29;border:1px solid #22304A;border-left:4px solid #F5A524;border-radius:14px;padding:32px;width:min(360px,90vw)}
h1{font-size:22px;margin:0 0 4px;color:#F5A524}p.sub{color:#8B95A7;font-size:13px;margin:0 0 20px}
input{width:100%;box-sizing:border-box;background:#0C111B;color:#E6EAF2;border:1px solid #22304A;border-radius:10px;padding:12px 14px;font-size:15px;margin-bottom:12px}
button{width:100%;padding:12px;border-radius:10px;border:0;background:#F5A524;color:#0C111B;font-size:15px;font-weight:600;cursor:pointer}
.msg{min-height:20px;font-size:13px;margin-top:10px}.err{color:#F87171}.ok{color:#34D399}a{color:#60A5FA}</style></head>
<body><div class="card"><h1>PushHub</h1><p class="sub">多账号登录 · 单密钥部署请用 /admin 控制台</p>
<form id="f"><input id="u" placeholder="用户名" autocomplete="username"><input id="p" type="password" placeholder="密码" autocomplete="current-password"><button type="submit">登录</button></form>
<div id="m" class="msg"></div><p class="sub" style="margin-top:16px"><a href="/admin">v1 兼容控制台 →</a></p></div>
<script>var m=document.getElementById('m');
document.getElementById('f').onsubmit=async function(e){e.preventDefault();m.textContent='登录中…';m.className='msg';
try{var r=await fetch('/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:u.value,password:p.value})});
var j=await r.json();if(j.ok){m.textContent='登录成功，token 已显示在下方（客户端粘贴使用）';m.className='msg ok';var t=document.createElement('input');t.value=j.token;t.readOnly=true;document.querySelector('.card').appendChild(t);t.select();document.execCommand&&document.execCommand('copy');}
else{m.textContent=j.error||'登录失败';m.className='msg err';}}catch(ex){m.textContent='网络错误';m.className='msg err';}};
</script></body></html>`;

function routePushPath(pathname) { // v1 路由提取：/push /notify /webhook 均为推送入口
  for (const p of ['/push', '/notify', '/webhook']) if (pathname === p || pathname.startsWith(p + '/')) return p;
  return null;
}

async function handlePush(env, request, url) {
  const prefix = routePushPath(url.pathname);
  const pathKey = prefix ? url.pathname.slice(prefix.length).replace(/^\/+|\/+$/g, '') : '';
  const key = pathKey || url.searchParams.get('token') || url.searchParams.get('key') || request.headers.get('X-Push-Secret') ||
    (request.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '') || '';
  if (!key) return json({ ok: false, error: 'forbidden: bad or missing secret' }, 403);
  const u = await userByPushKey(env, key);
  if (!u || u.status !== 'active') return json({ ok: false, error: 'forbidden: bad or missing secret' }, 403);
  const group = url.searchParams.get('group') || '';
  let targets;
  if (group) {
    const gs = await myGroups(env, u.id);
    const g = gs.find((x) => x.name === group);
    if (!g) return json({ error: 'group not found' }, 404);
    if (!g.canPush) return json({ error: 'canPush=false' }, 403);
    targets = await groupTargets(env, g.id);
  } else {
    targets = (await loadUserConfig(env, u.id)).targets || [];
  }
  const msg = await parseIncoming(request);
  let enabled = targets.filter((t) => t.enabled !== false);
  {
    const q = url.searchParams;
    let wantIds = Array.isArray(msg.targets) ? msg.targets.map(String)
      : (q.get('target') ? [q.get('target')] : (q.get('targets') ? q.get('targets').split(',') : []));
    let wantGroups = Array.isArray(msg.targetGroups) ? msg.targetGroups.map(String)
      : (q.get('target_group') ? [q.get('target_group')] : (q.get('target_groups') ? q.get('target_groups').split(',') : []));
    if (wantIds.length) { const w = {}; wantIds.forEach((x) => { w[x] = 1; }); enabled = enabled.filter((t) => w[t.id]); }
    else if (wantGroups.length) { const w = {}; wantGroups.forEach((x) => { w[String(x)] = 1; }); enabled = enabled.filter((t) => w[String(t.group || '')]); }
  }
  const results = await fanOutAccount(env, u, msg, url.origin, enabled);
  await appendMsg(env, u.id, { id: 'm' + Date.now().toString(36) + randHex(3), ts: Date.now(), kind: 'msg', title: clip(msg.title || DEFAULT_TITLE, 200), content: clip(msg.content || msg.body || msg.text || '', 3000), results: results.slice(0, 30) });
  return json({ ok: true, results });
}

async function handle(request, env) {
  const url = new URL(request.url);
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  try {
    if (url.pathname === '/health') {
      const idx = (await kvGet(env, 'useridx')) || [];
      return json({ ok: true, service: 'pushhub', version: '2.5.6-pushplus-ref', users: idx.length, adapterTypes: Object.keys(ADAPTERS).length });
    }
    if (url.pathname === '/' || url.pathname === '/app' || url.pathname === '/app/') return text(APP_HTML, 200, { 'Content-Type': 'text/html; charset=utf-8' });
    if (url.pathname === '/login') return Response.redirect(url.origin + '/app', 302);
    if (url.pathname === '/i/' || url.pathname.startsWith('/i/')) {
      const key = 'img:' + url.pathname.slice(3);
      const img = await kvGet(env, key, 'arrayBuffer');
      if (img) return new Response(img, { headers: { 'Content-Type': 'image/' + (key.split('.').pop() === 'jpg' ? 'jpeg' : key.split('.').pop()), 'Cache-Control': 'public, max-age=300', ...CORS } });
      return json({ error: 'not found' }, 404);
    }
    if (url.pathname === '/sw.js') return text(SW_JS, 200, { 'Content-Type': 'application/javascript; charset=utf-8' });
    if (url.pathname === '/push-sink' && env.WPUSH_SINK) { // 测试专用：回显收到的 Web Push 请求（验证加密/VAPID 用）
      const b = await request.arrayBuffer();
      await kvPut(env, 'wpush:sink', { ts: Date.now(), vapid: (request.headers.get('Authorization') || '').slice(0, 80), enc: request.headers.get('Content-Encoding') || '', body: b64u(new Uint8Array(b)) });
      return json({ ok: true });
    }
    if (url.pathname.startsWith('/api/webpush/')) {
      const u = await requireUser(env, request);
      const r = await handleWebPush(env, request, url, u);
      if (r) return r;
      return json({ error: 'not found' }, 404);
    }
    if (url.pathname.startsWith('/auth/')) { const r = await handleAuth(env, request, url); if (r) return r; }
    if (url.pathname.startsWith('/api/admin/')) {
      const u = await requireUser(env, request);
      const r = await handleAdmin(env, request, url, u);
      if (r) return r;
      return json({ error: 'not found' }, 404);
    }
    if (url.pathname.startsWith('/api/groups/')) {
      const u = await requireUser(env, request);
      const r = await handleGroups(env, request, url, u);
      if (r) return r;
      return json({ error: 'not found' }, 404);
    }
    if (url.pathname === '/api/groups') {
      const u = await requireUser(env, request);
      const r = await handleGroups(env, request, url, u);
      if (r) return r;
    }
    if (url.pathname.startsWith('/api/')) {
      const u = await requireUser(env, request);
      const r = await handleAccountData(env, request, url, u);
      if (r) return r;
      return json({ error: 'not found' }, 404);
    }
    if (url.pathname.startsWith('/admin/api/')) {
      const r = await handleCompat(env, request, url);
      if (r) return r;
      return json({ error: 'not found' }, 404);
    }
    if (url.pathname === '/admin' || url.pathname === '/admin/') {
      return text(ADMIN_HTML, 200, { 'Content-Type': 'text/html; charset=utf-8' });
    }
    if (routePushPath(url.pathname) || url.pathname === '/push') {
      return await handlePush(env, request, url);
    }
    return json({ error: 'not found' }, 404);
  } catch (e) {
    if (e instanceof HttpError) return json({ error: e.message }, e.status);
    return json({ error: String((e && e.message) || e) }, 500);
  }
}


// ==================== Web Push（RFC 8291 aes128gcm + RFC 8292 VAPID，全部 Web Crypto，CF 免费计划可用） ====================
const WPUSH_VAPID_KEY = 'wpush:vapid';      // VAPID 密钥对存 KV（首次使用时生成，长期复用）
const b64u = (buf) => { const b = buf instanceof Uint8Array ? buf : new Uint8Array(buf); let s = ''; for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]); return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); };
const ub64u = (s) => { s = s.replace(/-/g, '+').replace(/_/g, '/'); s += '='.repeat((4 - (s.length % 4)) % 4); const bin = atob(s); const out = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i); return out; };
const wpConcat = (...arrs) => { const len = arrs.reduce((a, b) => a + b.length, 0); const out = new Uint8Array(len); let o = 0; for (const a of arrs) { out.set(a, o); o += a.length; } return out; };
const wpBe32 = (n) => new Uint8Array([(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]);

async function vapidKeys(env) {
  let k = await kvGet(env, WPUSH_VAPID_KEY);
  if (k && k.privJwk && k.pubJwk) return k;
  const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  k = { privJwk: await crypto.subtle.exportKey('jwk', kp.privateKey), pubJwk: await crypto.subtle.exportKey('jwk', kp.publicKey), created: Date.now() };
  await kvPut(env, WPUSH_VAPID_KEY, k);
  return k;
}

// VAPID 公钥（未压缩点格式 base64url —— 浏览器 PushSubscriptionOptions.applicationServerKey 所需）
async function vapidPublicKeyB64u(env) {
  const { pubJwk } = await vapidKeys(env);
  return b64u(wpConcat(new Uint8Array([4]), ub64u(pubJwk.x), ub64u(pubJwk.y)));
}

async function vapidJwt(env, audience) {
  const { privJwk } = await vapidKeys(env);
  const priv = await crypto.subtle.importKey('jwk', privJwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const te = new TextEncoder();
  const h = b64u(te.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const p = b64u(te.encode(JSON.stringify({ aud: audience, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: 'mailto:pushhub@guiling.de5.net' })));
  const sig = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, priv, te.encode(h + '.' + p)));
  return { token: h + '.' + p + '.' + b64u(sig), pubKeyB64u: await vapidPublicKeyB64u(env) };
}

async function hkdfBits(ikm, salt, info, bits) {
  const key = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, bits));
}

// RFC 8291 单记录 aes128gcm 加密（盐 16B | rs 4B | keyidLen 1B | 服务端公钥 | 密文+GCM tag）
async function encryptAes128gcm(payload, clientPubRaw, authSecret) {
  const server = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const serverPubRaw = new Uint8Array(await crypto.subtle.exportKey('raw', server.publicKey));
  const clientKey = await crypto.subtle.importKey('raw', clientPubRaw, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: clientKey }, server.privateKey, 256));
  const te = new TextEncoder();
  const info = wpConcat(te.encode('WebPush: info\u0000'), clientPubRaw, serverPubRaw);
  const prk = await hkdfBits(shared, authSecret, info, 256);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdfBits(prk, salt, te.encode('Content-Encoding: aes128gcm\u0000'), 128);
  const nonce = await hkdfBits(prk, salt, te.encode('Content-Encoding: nonce\u0000'), 96);
  const cekKey = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const pt = wpConcat(te.encode(payload), new Uint8Array([2])); // 末记录 padding 分隔符 0x02
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, cekKey, pt));
  const header = wpConcat(salt, wpBe32(4096), new Uint8Array([serverPubRaw.length]), serverPubRaw);
  return wpConcat(header, ct);
}

async function wSubs(env, uid) { return (await kvGet(env, 'wpush:subs:' + uid)) || []; }
async function wSubsSave(env, uid, subs) { await kvPut(env, 'wpush:subs:' + uid, subs); }

async function sendWebPush(env, sub, title, body) {
  const aud = new URL(sub.endpoint).origin;
  const vapid = await vapidJwt(env, aud);
  const payload = await encryptAes128gcm(JSON.stringify({ title: title || DEFAULT_TITLE, body: body || '', ts: Date.now() }), ub64u(sub.p256dh), ub64u(sub.auth));
  const headers = {
    TTL: '600', Authorization: `vapid t=${vapid.token}, k=${vapid.pubKeyB64u}`,
    'Content-Type': 'application/octet-stream', 'Content-Encoding': 'aes128gcm',
  };
  // 测试通道：env.WPUSH_SINK_SVC（service binding）存在时走内部 sink（同 zone fetch 不触发 Worker 路由，无法自测）
  // 生产路径：真实浏览器订阅的 endpoint 指向 FCM / Mozilla / Apple Push 等外部推送服务
  const r = env.WPUSH_SINK_SVC
    ? await env.WPUSH_SINK_SVC.fetch('https://pushhub-sink.internal/', { method: 'POST', headers, body: payload })
    : await fetch(sub.endpoint, { method: 'POST', headers, body: payload });
  return { ok: r.status === 200 || r.status === 201, detail: `push endpoint HTTP ${r.status}${r.ok ? '' : ' ' + (await r.text()).slice(0, 120)}` };
}

async function handleWebPush(env, request, url, u) {
  const p = url.pathname;
  if (p === '/api/webpush/vapid') return json({ ok: true, publicKey: await vapidPublicKeyB64u(env) });
  if (p === '/api/webpush/subs') return json({ ok: true, subs: (await wSubs(env, u.id)).map((s) => ({ id: s.id, endpoint: s.endpoint.slice(0, 56) + '…', created: s.created })) });
  if (p === '/api/webpush/subscribe' && request.method === 'POST') {
    const b = await request.json().catch(() => null);
    const ep = b && b.endpoint, keys = b && b.keys;
    if (!ep || !keys || !keys.p256dh || !keys.auth) return json({ ok: false, error: 'invalid subscription' }, 400);
    if (!/^https:\/\//.test(ep)) return json({ ok: false, error: 'endpoint must be https' }, 400);
    const subs = (await wSubs(env, u.id)).filter((s) => s.endpoint !== ep);
    subs.unshift({ id: 'w' + randHex(4), endpoint: ep, p256dh: keys.p256dh, auth: keys.auth, created: Date.now() });
    await wSubsSave(env, u.id, subs.slice(0, 10));
    return json({ ok: true, count: Math.min(subs.length, 10) });
  }
  if (p === '/api/webpush/unsubscribe' && request.method === 'POST') {
    const b = await request.json().catch(() => null);
    if (!b || !b.endpoint) return json({ ok: false, error: 'invalid' }, 400);
    const subs = (await wSubs(env, u.id)).filter((s) => s.endpoint !== b.endpoint);
    await wSubsSave(env, u.id, subs);
    return json({ ok: true, count: subs.length });
  }
  if (p === '/api/webpush/test' && request.method === 'POST') {
    const subs = await wSubs(env, u.id);
    const results = [];
    for (const s of subs) {
      let r;
      try { r = await sendWebPush(env, s, 'PushHub 测试通知', `来自 ${u.username} 的浏览器推送测试（${new Date().toISOString()}）`); }
      catch (e) { r = { ok: false, detail: String((e && e.message) || e) }; }
      results.push({ id: s.id, ok: r.ok, detail: r.detail });
    }
    return json({ ok: true, results, count: subs.length });
  }
  return null;
}

// Service Worker：网页关闭后接收并弹出系统通知
const SW_JS = 'self.addEventListener("install",function(){self.skipWaiting()});' +
  'self.addEventListener("activate",function(e){e.waitUntil(self.clients.claim())});' +
  'self.addEventListener("push",function(event){' +
  'var data={};try{data=event.data?event.data.json():{}}catch(e){data={body:event.data?event.data.text():""}}' +
  'event.waitUntil(self.registration.showNotification(data.title||"PushHub 推送",{body:data.body||"",tag:data.ts?"wp"+data.ts:undefined,data:{url:"/app"}}));});' +
  'self.addEventListener("notificationclick",function(event){' +
  'event.notification.close();event.waitUntil(self.clients.matchAll({type:"window",includeUncontrolled:true}).then(function(cs){' +
  'for(var i=0;i<cs.length;i++){if(cs[i].url.indexOf("/app")>=0)return cs[i].focus();}' +
  'return self.clients.openWindow("/app");}));});';

export default { fetch: handle };

const ADMIN_HTML = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="color-scheme" content="dark light">
<title>Push Relay · 控制台</title>
<style>
:root{
  --bg:#F1F3F8; --surface:#FFFFFF; --surface2:#EEF1F6; --line:#E3E8F0;
  --fg:#1A2233; --dim:#6B7A90; --accent:#4361EC; --accent-ink:#FFFFFF;
  --ok:#16A34A; --err:#E5484D; --focus:#4A6CF7;
}
@media (prefers-color-scheme: light){
  :root{
    --bg:#F4F6FA; --surface:#FFFFFF; --surface2:#EEF2F7; --line:#DCE3EC;
    --fg:#1B2430; --dim:#5D6B7E; --accent:#B45309; --accent-ink:#FFFFFF;
    --ok:#0F8A4D; --err:#C0272D; --focus:#B45309;
  }
}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;background:var(--bg);color:var(--fg);
  font:15px/1.65 "IBM Plex Sans",system-ui,-apple-system,"Segoe UI","Noto Sans SC","Microsoft YaHei",sans-serif}
.mono{font-family:ui-monospace,"JetBrains Mono","Cascadia Mono",Consolas,"SFMono-Regular",monospace}

/* ---------- 头部 ---------- */
header{position:sticky;top:0;z-index:20;background:color-mix(in srgb,var(--bg) 88%,transparent);
  backdrop-filter:blur(8px);border-bottom:1px solid var(--line);padding:10px 16px;
  display:flex;gap:10px;align-items:center;flex-wrap:wrap}
header .brand{display:flex;align-items:center;gap:10px;margin-right:auto}
header .brand svg{flex:none}
header h1{font-size:15px;margin:0;font-weight:600;letter-spacing:.01em}
#key{width:210px;max-width:44vw}
#status{font-size:12px;color:var(--dim);min-width:0;flex:1 1 100%;order:9}
@media(min-width:640px){#status{flex:none;order:0}}
#status.ok{color:var(--ok)} #status.err{color:var(--err)}

/* ---------- 布局 ---------- */
main{max-width:880px;margin:0 auto;padding:14px 16px 56px}
section{margin:0 0 22px}
h2{font-size:14px;margin:0 0 12px;font-weight:600;display:flex;align-items:baseline;gap:8px}
h2 .count{font-size:12px;color:var(--dim);font-weight:400}
.card{background:var(--surface);border:1px solid var(--line);border-radius:12px;padding:16px}
@media(max-width:639px){.card{padding:14px;border-radius:10px}}

/* ---------- 接入地址（标志性区块） ---------- */
.endpoint{position:relative;padding-left:18px;border-radius:12px}
.endpoint::before{content:"";position:absolute;left:0;top:10px;bottom:10px;width:4px;border-radius:4px;background:var(--accent)}
.endpoint .cap{font-size:12px;color:var(--dim);margin-bottom:8px}
.endpoint .url{display:flex;gap:8px;align-items:stretch;flex-wrap:wrap}
#pushurl{flex:1 1 auto;min-width:0;background:var(--surface2);border:1px solid var(--line);
  border-radius:9px;padding:12px 12px;font-size:15px;word-break:break-all;min-height:44px;display:flex;align-items:center}
.endpoint .hint{font-size:12px;color:var(--dim);margin-top:10px}
.entrance{animation:rise .45s cubic-bezier(.2,.7,.3,1) both}
@keyframes rise{from{opacity:0;transform:translateY(10px)}to{opacity:1;transform:none}}
@media (prefers-reduced-motion: reduce){.entrance{animation:none}}

/* ---------- 控件 ---------- */
input,select,textarea,button{font:inherit;color:var(--fg)}
input,select,textarea{background:var(--surface2);border:1px solid var(--line);border-radius:8px;padding:10px 12px;width:100%;min-height:44px}
textarea{min-height:72px;font-family:ui-monospace,"JetBrains Mono",Consolas,monospace;font-size:13px}
textarea,input::placeholder{color:var(--dim)}
button{cursor:pointer;border:1px solid transparent;border-radius:8px;padding:10px 16px;min-height:44px;
  font-weight:500;transition:filter .15s ease,transform .05s ease}
button:active{transform:translateY(1px)}
button.primary{background:var(--accent);color:var(--accent-ink)}
button.ghost{background:transparent;border-color:var(--line)}
button.danger{background:transparent;color:var(--err);border-color:color-mix(in srgb,var(--err) 45%,transparent)}
button:disabled{opacity:.45;cursor:not-allowed;transform:none}
button:hover:not(:disabled){filter:brightness(1.08)}
:is(input,select,textarea,button):focus-visible{outline:2px solid var(--focus);outline-offset:2px}
button.icon{padding:0;width:44px;display:inline-flex;align-items:center;justify-content:center}
.row{display:flex;gap:10px;align-items:center;flex-wrap:wrap}

/* ---------- 目标列表 ---------- */
.t{display:flex;gap:12px;align-items:flex-start;padding:14px 0;border-bottom:1px solid var(--line)}
.t:last-child{border-bottom:0}
.led{flex:none;width:10px;height:10px;border-radius:50%;margin-top:7px;background:var(--ok);box-shadow:0 0 0 3px color-mix(in srgb,var(--ok) 18%,transparent)}
.t.off .led{background:var(--dim);box-shadow:0 0 0 3px color-mix(in srgb,var(--dim) 18%,transparent)}
.t.testing .led{background:var(--accent);box-shadow:0 0 0 3px color-mix(in srgb,var(--accent) 20%,transparent);animation:pulse 1s ease-in-out infinite}
.t.bad .led{background:var(--err);box-shadow:0 0 0 3px color-mix(in srgb,var(--err) 18%,transparent)}
@keyframes pulse{50%{opacity:.35}}
@media (prefers-reduced-motion: reduce){.t.testing .led{animation:none}}
.t .body{flex:1;min-width:0}
.t .name{font-weight:600;word-break:break-word}
.t .meta{font-size:12px;color:var(--dim);word-break:break-all;margin-top:2px}
.t .actions{display:flex;gap:8px;flex-wrap:wrap;flex:none}
.t .actions button{min-height:38px;padding:6px 12px;font-size:13px}
@media(max-width:639px){.t{flex-direction:column}.t .actions{width:100%}.t .actions button{flex:1}}
.tag{display:inline-block;font-size:11px;line-height:1;padding:4px 8px;border-radius:999px;
  border:1px solid var(--line);color:var(--dim);margin-left:8px;vertical-align:1px}
.testline{font-size:12px;margin-top:4px}
.testline .ok{color:var(--ok)} .testline .err{color:var(--err)}


/* ---------- 设置 ---------- */
details.card{padding:0}
details.card summary{cursor:pointer;padding:14px 16px;font-size:14px;font-weight:600;list-style:none;display:flex;justify-content:space-between;align-items:center}
details.card summary::-webkit-details-marker{display:none}
details.card summary::after{content:"";width:9px;height:9px;border-right:2px solid var(--dim);border-bottom:2px solid var(--dim);transform:rotate(45deg);transition:transform .2s}
details.card[open] summary::after{transform:rotate(-135deg)}
details.card .inner{padding:0 16px 16px}
.setrow{display:flex;gap:12px;align-items:center;padding:10px 0;border-bottom:1px solid var(--line)}
.setrow:last-of-type{border-bottom:0}
.setrow label{flex:1}
.setrow .note{display:block;font-size:12px;color:var(--dim)}
.setrow input[type=number]{width:110px;flex:none}
.switch{position:relative;width:46px;height:28px;flex:none}
.switch input{position:absolute;opacity:0;width:100%;height:100%;margin:0;cursor:pointer}
.switch i{position:absolute;inset:0;border-radius:999px;background:var(--surface2);border:1px solid var(--line);transition:background .15s}
.switch i::after{content:"";position:absolute;top:3px;left:3px;width:20px;height:20px;border-radius:50%;background:var(--dim);transition:left .15s,background .15s}
.switch input:checked + i{background:color-mix(in srgb,var(--ok) 30%,var(--surface2))}
.switch input:checked + i::after{left:21px;background:var(--ok)}
.switch input:focus-visible + i{outline:2px solid var(--focus);outline-offset:2px}

/* ---------- 日志 ---------- */
.log{border-bottom:1px solid var(--line);padding:12px 0;font-size:13px}
.log:last-child{border-bottom:0}
.log .head{display:flex;gap:8px;align-items:baseline;flex-wrap:wrap}
.log .when{font-size:12px;color:var(--dim);margin-left:auto;white-space:nowrap}
.ratio{font-weight:600}
.ratio.all-ok{color:var(--ok)} .ratio.some-fail{color:var(--err)}
.chips{display:flex;gap:6px;flex-wrap:wrap;margin-top:4px}
.chip{font-size:11px;padding:2px 8px;border-radius:999px;border:1px solid var(--line);color:var(--dim)}
.chip.ok{color:var(--ok);border-color:color-mix(in srgb,var(--ok) 40%,transparent)}
.chip.err{color:var(--err);border-color:color-mix(in srgb,var(--err) 40%,transparent)}
.log .content{font-size:12px;color:var(--dim);margin-top:4px;word-break:break-word}

/* ---------- 反馈 ---------- */
.empty{padding:22px 8px;text-align:center;color:var(--dim);font-size:13px}
.banner{display:none;margin:0 0 16px;padding:12px 14px;border-radius:10px;border:1px solid color-mix(in srgb,var(--err) 45%,transparent);
  background:color-mix(in srgb,var(--err) 10%,var(--surface));color:var(--fg);font-size:13px}
.banner.show{display:flex;gap:10px;align-items:flex-start}
.banner button{margin-left:auto;flex:none}
#toast{position:fixed;left:50%;bottom:max(20px,env(safe-area-inset-bottom));transform:translateX(-50%);
  display:flex;flex-direction:column;gap:8px;z-index:40;width:min(90vw,360px);pointer-events:none}
#toast div{background:var(--surface2);border:1px solid var(--line);border-radius:10px;padding:10px 14px;
  font-size:13px;box-shadow:0 6px 24px rgba(0,0,0,.35);animation:rise .3s both}

/* ---------- 弹窗 ---------- */
dialog{background:var(--surface);color:var(--fg);border:1px solid var(--line);border-radius:14px;padding:0;
  max-width:620px;width:calc(100vw - 24px)}
dialog::backdrop{background:rgba(4,8,14,.6)}
.dlg-h{padding:14px 18px;border-bottom:1px solid var(--line);font-weight:600;font-size:15px}
.dlg-b{padding:16px 18px;max-height:62vh;overflow:auto}
.dlg-f{padding:14px 18px;border-top:1px solid var(--line);display:flex;justify-content:flex-end;gap:10px}
.fgrid{display:grid;grid-template-columns:1fr;gap:10px}
@media(min-width:560px){.fgrid.two{grid-template-columns:150px 1fr;gap:10px 14px;align-items:center}
.fgrid.two label{font-size:13px;color:var(--dim)}}
.fgrid label{display:block;font-size:13px;color:var(--dim);margin-bottom:4px}
@media(min-width:560px){.fgrid.two label{margin-bottom:0}}
.ferr{font-size:12px;color:var(--err);min-height:16px;margin-top:4px}
.fhint{font-size:12px;color:var(--dim);margin-top:10px}
.req::after{content:" *";color:var(--err)}

/* pushplus 风格改版 */
main{max-width:640px;padding:14px}
.hero{background:linear-gradient(135deg,#4A6CF7 0%,#6A5AE0 100%);border-radius:18px;padding:22px 18px;color:#fff;margin-bottom:6px;box-shadow:0 8px 24px rgba(74,108,247,.22)}
.hero-top{display:flex;align-items:center;gap:14px}
.avatar{width:58px;height:58px;border-radius:50%;background:rgba(255,255,255,.25);border:2px solid rgba(255,255,255,.65);display:flex;align-items:center;justify-content:center;font-size:26px;font-weight:700;flex:none;color:#fff}
.hero-name{font-size:20px;font-weight:700;line-height:1.3}
.hero-sub{font-size:13px;opacity:.88;margin-top:3px;word-break:break-all}
.hero-btns{display:flex;gap:12px;margin-top:18px}
.hbtn{flex:1;min-height:44px;border-radius:999px;font-weight:600;border:0;font-size:15px}
.hbtn.ghosted{background:rgba(255,255,255,.22);color:#fff;border:1px solid rgba(255,255,255,.55)}
.hbtn.solid{background:#FFD98E;color:#7A4E00}
.mlabel{color:var(--dim);font-size:13px;font-weight:600;margin:18px 4px 8px}
.menucard{background:var(--surface);border:1px solid var(--line);border-radius:16px;padding:4px 16px}
.mrow{display:flex;align-items:center;gap:14px;padding:15px 2px;border-bottom:1px solid var(--line);cursor:pointer}
.mrow:last-child{border-bottom:0}
.mrow .mic{width:22px;height:22px;color:#4A6CF7;flex:none}
.mrow .mt{flex:1;font-size:16px;font-weight:500}
.mrow .chev{color:var(--dim);transition:transform .18s;font-size:13px}
.mrow.open .chev{transform:rotate(180deg)}
.mgrid{display:none;padding:4px 0 14px}
.mrow.open + .mgrid{display:grid;grid-template-columns:1fr 1fr;gap:10px}
.tile{display:flex;align-items:center;gap:9px;background:#F3F6FC;border:1px solid #E3E8F0;border-radius:12px;padding:12px 14px;font-size:14px;min-height:44px;cursor:pointer;color:var(--fg)}
html{scroll-padding-top:88px;-webkit-text-size-adjust:100%}.tile:active{background:#E8EEFA}
.ptabs{display:flex;flex-wrap:wrap;gap:6px;margin:8px 0}
.ptab{min-height:36px;padding:6px 12px;border:1px solid var(--line);border-radius:18px;background:#fff;color:var(--muted);font-size:13px;cursor:pointer}
.ptab.on{background:var(--accent);border-color:var(--accent);color:#fff}
.doctitle{font-weight:600;font-size:15px;margin-bottom:8px;color:var(--fg)}
.docbox{font-size:13px;line-height:1.6;color:var(--fg);overflow-x:auto}
.warnbar{margin-top:10px;padding:8px 10px;border-radius:8px;background:#FFF4E5;color:#8A4B00;font-size:12px;line-height:1.5}
.dtable{width:100%;border-collapse:collapse;font-size:12px;margin-top:8px}
.dtable th{background:var(--accent);color:#fff;text-align:left;padding:8px 10px;white-space:nowrap}
.dtable td{border-bottom:1px solid var(--line);padding:8px 10px;vertical-align:top;word-break:break-word}
.dtable tr:nth-child(even) td{background:#F7F9FD}
.dcode{background:#1E2430;color:#E6EDF7;border-radius:8px;padding:12px;font-family:monospace;font-size:12px;line-height:1.55;white-space:pre-wrap;word-break:break-all;margin:8px 0}
.readonly{background:#F5F7FB;border:1px solid var(--line);border-radius:8px;padding:10px;min-height:44px;font-size:12px;white-space:pre-wrap;word-break:break-word}
.pager{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-top:10px;font-size:12px;color:var(--muted)}
.pager button{min-height:32px;padding:4px 10px;border:1px solid var(--line);border-radius:6px;background:#fff;color:var(--accent);cursor:pointer}
.pager button.on{background:var(--accent);color:#fff}
.apiex{margin-top:12px;border:1px solid var(--line);border-radius:10px;padding:10px 12px;background:#F8FAFF}.apiex .exrow{display:flex;align-items:center;gap:8px;font-size:13px;color:var(--fg)}.exbtn{margin-left:auto}.excode{margin:8px 0 6px;white-space:pre-wrap;word-break:break-all;font-family:monospace;font-size:12px;line-height:1.5;color:var(--fg);background:transparent}.exnote{font-size:12px;color:var(--muted);line-height:1.5}.tgtbox{display:flex;flex-wrap:wrap;gap:6px 12px;margin-top:8px}.tgchk{display:inline-flex;align-items:center;gap:6px;font-size:13px;color:var(--fg);min-height:28px}.ptile:active,.mrow:active{background:#F3F6FC}.tile:active{background:#DCE5F6}.tile,.ptile,.mrow,.hbtn,button,.diag{transition:background-color .15s ease,color .15s ease,transform .06s ease}.hbtn:active{transform:scale(.97)}button:active{transform:scale(.98)}.panel{animation:phIn .18s ease}@keyframes phIn{from{opacity:0;transform:translateY(6px)}to{opacity:1;transform:none}}
.tile .dot{width:6px;height:6px;border-radius:50%;background:#4A6CF7;flex:none}
.pgrid{display:grid;grid-template-columns:repeat(3,1fr);gap:18px 8px;padding:18px 6px}
.ptile{display:flex;flex-direction:column;align-items:center;gap:8px;font-size:13px;cursor:pointer;color:var(--fg)}
.ptile .pic{width:24px;height:24px;color:#4A6CF7}
.logoutbtn{width:100%;min-height:50px;border-radius:14px;background:var(--surface);border:1px solid var(--line);color:#E5484D;font-size:16px;font-weight:600;margin-top:20px}
section.panel{display:none}
</style>
</head>
<body>
<header>
  <div class="brand">
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">
      <circle cx="12" cy="12" r="2.4" fill="currentColor" stroke="none"/>
      <path d="M7.8 16.2a6 6 0 0 1 0-8.4M16.2 7.8a6 6 0 0 1 0 8.4M4.9 19.1a10 10 0 0 1 0-14.2M19.1 4.9a10 10 0 0 1 0 14.2"/>
    </svg>
    <h1>Push Relay 控制台</h1>
  </div>
  <input id="key" class="mono" type="password" placeholder="ADMIN_TOKEN" autocomplete="off" aria-label="管理密钥 ADMIN_TOKEN">
  <button id="bootBtn" class="ghost" onclick="boot()">连接</button>
  <span id="status" aria-live="polite"></span>
</header>

<main>
  <div id="banner" class="banner" role="alert">
    <span id="bannerText"></span>
    <button class="ghost" onclick="hideBanner()">知道了</button>
  </div>

  <div class="hero"><div class="hero-top"><div class="avatar" id="heroAvatar">K</div><div class="hero-info"><div class="hero-name" id="heroName">兼容密钥控制台</div><div class="hero-sub" id="heroStats">未连接</div></div></div><div class="hero-btns"><button class="hbtn ghosted" onclick="navSend()">发送推送</button><button class="hbtn solid" onclick="v1Logout()">断开连接</button></div></div><div class="mlabel">主菜单</div><div class="menucard"><div class="mrow open" onclick="toggleMenu(this)"><svg class="mic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 2L11 13"/><path d="M22 2l-7 20-4-9-9-4 20-7"/></svg><span class="mt">发送消息</span><span class="chev">▾</span></div><div class="mgrid"><div class="tile" onclick="openSec('sec-send1','s1_title')"><span class="dot"></span>一对一消息</div><div class="tile" onclick="navSend()"><span class="dot"></span>一对多消息</div><div class="tile" onclick="navMsgs()"><span class="dot"></span>消息列表</div><div class="tile" onclick="doToday()"><span class="dot"></span>AI 总结（今日）</div><div class="tile" onclick="openSec('sec-targets');testAll()"><span class="dot"></span>全部测试</div><div class="tile" onclick="navApi()"><span class="dot"></span>推送地址</div><div class="tile" onclick="navAccount()"><span class="dot"></span>账号与密钥</div><div class="tile" onclick="openSec('sec-doc')"><span class="dot"></span>接口文档</div></div></div><div class="mlabel">个人中心</div><div class="menucard"><div class="pgrid"><div class="ptile" onclick="navTargets()"><svg class="pic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="4"/><path d="M12 1v4M12 19v4M1 12h4M19 12h4"/></svg><span>推送目标</span></div><div class="ptile" onclick="openSec('sec-logs')"><svg class="pic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6M8 13h8M8 17h8"/></svg><span>投递日志</span></div><div class="ptile" onclick="navSettings()"><svg class="pic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3"/><path d="M1 14h6M9 8h6M17 16h6"/></svg><span>推送设置</span></div></div></div><button class="logoutbtn" onclick="v1Logout()">退出登录</button>

  <section id="sec-api" class="panel endpoint card entrance" aria-labelledby="epCap">
    <div class="cap" id="epCap">推送接口 · 把这个地址填进任何支持 Webhook 的服务</div>
    <div class="url">
      <div id="pushurl" class="mono" role="textbox" tabindex="0" aria-readonly="true">连接后显示</div>
      <button class="primary" id="copyBtn" onclick="copyUrl()">复制</button>
    </div>
    <div class="hint">自适应 JSON / multipart / 表单 / 纯文本 / GET 参数，发送端一般不用改任何东西。Uptime Kuma、Grafana、青龙面板、CI 通知、三月七小助手、你自己的脚本都可以直接用。</div>
  </section>

  <section id="sec-doc" class="panel">
    <h2>接口文档 <span class="count">按 pushplus 一对多消息页结构整理</span></h2>
    <div class="card">
      <div class="doctitle">用户 Token <span class="count">兼容密钥 · 泄露会导致账号被冒用来发送消息</span></div>
      <div id="doc_token" class="docbox"></div>
      <div class="warnbar">⚠ 泄露 token 会导致账号被冒用来发送消息！请勿把完整密钥发给他人或提交到公开仓库。</div>
    </div>
    <div class="card" style="margin-top:14px">
      <div class="doctitle">消息 Token <span class="count">推送地址 · 用户 token 与消息 token 均可用于发送消息</span></div>
      <div id="doc_msgtoken" class="docbox"></div>
    </div>
    <div class="card" style="margin-top:14px">
      <div class="doctitle">群组管理 <span class="count">目标分组 / 标签</span></div>
      <div class="ptabs"><button class="ptab on" data-gtab="mine" onclick="docGroupTab('mine')">创建的群组</button><button class="ptab" data-gtab="joined" onclick="docGroupTab('joined')">加入的群组</button></div>
      <div class="row" style="margin-top:10px"><button class="primary" onclick="navTargets()">新增群组</button><button class="ghost" onclick="renderDoc()">刷新列表</button></div>
      <div id="doc_groups" class="docbox"></div>
      <div class="warnbar">⚠ 群组仅对「按组定向」发送生效；未分组的目标仍会收到广播消息。</div>
    </div>
    <div class="card" style="margin-top:14px">
      <div class="doctitle">试一试 <span class="count">一对一 / 一对多发送</span></div>
      <div class="docbox">在上方「一对一消息」「一对多消息」面板填写并发送；消息示例可从内容框旁的下拉选择，发送前可点「预览消息」确认。</div>
    </div>
    <div class="card" style="margin-top:14px">
      <div class="doctitle">发送结果查询 <span class="count">按消息流水号查投递结果</span></div>
      <label for="doc_qid">消息流水号（多个用逗号隔开）</label>
      <input id="doc_qid" placeholder="请输入消息流水号，多个用逗号隔开">
      <div class="row" style="margin-top:10px"><button class="primary" onclick="docQueryResult()">查询结果</button></div>
      <div id="doc_result" class="readonly" style="margin-top:10px">暂无查询结果</div>
    </div>
    <div class="card" style="margin-top:14px">
      <div class="doctitle">调用方式 <span class="count">更多使用方式见下方参数表与枚举</span></div>
      <div class="ptabs"><button class="ptab on" data-apitab="send" onclick="docApiTab('send')">发消息接口</button><button class="ptab" data-apitab="multi" onclick="docApiTab('multi')">多渠道发送接口</button><button class="ptab" data-apitab="mail" onclick="docApiTab('mail')">邮件推送</button></div>
      <div class="ptabs" style="margin-top:8px"><button class="ptab on" data-method="GET" onclick="docMethod('GET')">GET</button><button class="ptab" data-method="POST" onclick="docMethod('POST')">POST</button><button class="ptab" data-method="PUT" onclick="docMethod('PUT')">PUT</button><button class="ptab" data-method="DELETE" onclick="docMethod('DELETE')">DELETE</button></div>
      <div id="doc_api" class="docbox"></div>
    </div>
    <div class="card" style="margin-top:14px">
      <div class="doctitle">模板枚举 <span class="count">消息格式</span></div>
      <div id="doc_tpl" class="docbox"></div>
    </div>
    <div class="card" style="margin-top:14px">
      <div class="doctitle">发送渠道枚举 <span class="count">PushHub 已接入渠道</span></div>
      <div id="doc_chn" class="docbox"></div>
    </div>
    <div class="card" style="margin-top:14px">
      <div class="doctitle">返回码说明 <span class="count">PushHub 接口返回码</span></div>
      <div id="doc_codes" class="docbox"></div>
    </div>
  </section>

  <section id="sec-targets" class="panel">
    <h2>推送目标 <span id="cnt" class="count"></span></h2>
    <div class="card">
      <div id="targets" aria-live="polite"></div>
      <div class="row" style="margin-top:14px">
        <button class="primary" onclick="openAdd()">添加目标</button>
        <button class="ghost" id="testAllBtn" onclick="testAll()">全部测试</button>
      </div>
    </div>
  </section>

  <section id="sec-settings" class="panel">
    <details class="card">
      <summary>推送设置</summary>
      <div class="inner">
        <div class="setrow">
          <label for="s_hostImage">托管图片<span class="note">开启后，推送携带的图片先存到本服务再以链接发给平台（KV 有效期见下方 TTL）</span></label>
          <span class="switch"><input type="checkbox" id="s_hostImage"><i aria-hidden="true"></i></span>
        </div>
        <div class="setrow">
          <label for="s_imageTtl">图片保留时长（秒）<span class="note">过期后图片链接自动失效，最短 60 秒</span></label>
          <input type="number" id="s_imageTtl" min="60" inputmode="numeric">
        </div>
        <div class="setrow">
          <label for="s_maxLogs">记录保留条数<span class="note">推送记录超出后自动丢弃最旧的</span></label>
          <input type="number" id="s_maxLogs" min="1" inputmode="numeric">
        </div>
        <div class="row" style="margin-top:12px">
          <button class="primary" id="saveSetBtn" onclick="saveSettings()">保存设置</button>
        </div>
      </div>
    </details>
  </section>

  <section id="sec-send1" class="panel">
    <h2>一对一消息 <span class="count">发送给单个目标</span></h2>
    <div class="card">
      <select id="s1_target" style="width:100%"></select>
      <input id="s1_title" placeholder="标题（可留空，默认「推送通知」）" style="margin-top:8px">
      <textarea id="s1_content" rows="3" placeholder="内容（必填）" style="margin-top:8px"></textarea>
      <div class="row" style="margin-top:10px"><button class="primary" onclick="sendOne()">发送给该目标</button></div>
      <div id="s1_apiex" class="apiex"></div>
    </div>
  </section>
  <section id="sec-msgs" class="panel">
    <h2>消息 <span id="msgcnt" class="count"></span></h2>
    <div class="card">
      <select id="m_group" onchange="renderSendTargets()" style="width:auto;min-width:130px"><option value="">全部分组（广播）</option></select>
      <div id="m_targets" class="tgtbox"></div>
      <input id="m_title" placeholder="标题（可留空，默认「推送通知」）" style="margin-top:8px">
      <textarea id="m_content" rows="3" placeholder="内容（必填）" style="margin-top:8px"></textarea>
      <div class="row" style="margin-top:10px">
        <button class="primary" onclick="sendMsg()">发送推送</button>
        <button class="ghost" onclick="summarizeMsgs()">今日消息总结（AI）</button>
      </div>
      <div class="row" style="margin-top:10px">
        <select id="m_filter" onchange="renderMsgs()" style="width:auto;min-width:110px"><option value="all">全部状态</option><option value="ok">全部成功</option><option value="fail">有失败</option></select>
        <input id="m_search" placeholder="搜索标题/内容" style="flex:1;min-width:150px" oninput="renderMsgs()">
      </div>
      <div id="m_apiex" class="apiex"></div>
      <div id="m_sum" class="msg" style="display:none;white-space:pre-wrap"></div>
      <div id="msgs" style="margin-top:12px"></div>
    </div>
  </section>

  <section id="sec-logs" class="panel">
    <h2>推送记录 <span id="logcnt" class="count"></span></h2>
    <div class="card">
      <div class="row" style="margin-bottom:10px">
        <button class="ghost" onclick="loadLogs()">刷新</button>
        <button class="danger" onclick="clearLogs()">清空记录</button>
      </div>
      <div id="logs"></div>
    </div>
  </section>
</main>

<dialog id="dlg">
  <div class="dlg-h" id="dlgTitle">添加目标</div>
  <form id="dlgForm" novalidate>
    <div class="dlg-b">
      <div class="fgrid two">
        <div><label for="f_name">名称</label><input id="f_name" placeholder="例如：我的企微群">
        <input id="f_group" placeholder="分组/标签（可选，如：家人、工作）"></div>
        <div><label for="f_type">类型</label><select id="f_type" onchange="renderFields()"></select></div>
        <div><label for="f_enabled">状态</label><select id="f_enabled"><option value="1">启用</option><option value="0">停用</option></select></div>
      </div>
      <div id="f_fields" style="margin-top:14px"></div>
      <label style="display:flex;align-items:center;gap:8px;margin-top:12px;font-size:13px"><input type="checkbox" id="f_adv" onchange="fadvToggle()"> 高级模式（手写 JSON 配置）</label>
      <textarea id="f_json" rows="8" style="display:none;margin-top:8px;width:100%;font-family:monospace;font-size:12px" placeholder='JSON 对象，例如 {"token":"..."} 或 {"url":"...","method":"POST"}'></textarea>
      <div class="ferr" id="f_err" role="alert"></div>
    </div>
    <div class="dlg-f">
      <button type="button" class="ghost" onclick="dlg.close()">取消</button>
      <button type="submit" class="primary">保存</button>
    </div>
  </form>
</dialog>

<div id="toast" aria-live="polite"></div>

<script>
var KEY='', STATE=null, EDIT=null;
function h(s){return String(s==null?'':s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;')}
function $(id){return document.getElementById(id)}

function auth(q){KEY=$('key').value.trim();localStorage.setItem('push_relay_key',KEY);
  return '/admin/api/'+q+(q.indexOf('?')>=0?'&':'?')+'key='+encodeURIComponent(KEY)}
function setMsg(s,cls){var e=$('status');e.textContent=s||'';e.className=cls||''}
function showBanner(s){$('bannerText').textContent=s;$('banner').classList.add('show')}
function hideBanner(){$('banner').classList.remove('show')}
function toast(s){var t=$('toast'),d=document.createElement('div');d.textContent=s;t.appendChild(d);
  setTimeout(function(){d.remove()},3500)}

$('key').value=localStorage.getItem('push_relay_key')||'';
$('key').addEventListener('keydown',function(e){if(e.key==='Enter')boot()});

async function boot(){
  setMsg('连接中…');
  hideBanner();
  var btn=$('bootBtn'); btn.disabled=true;
  try{
    var r=await fetch(auth('state')); if(!r.ok) throw new Error('HTTP '+r.status);
    STATE=await r.json();
    $('pushurl').textContent=location.origin+STATE.pushPath;
    var sel=$('f_type');
    sel.innerHTML=Object.keys(STATE.types).map(function(k){return '<option value="'+k+'">'+h(STATE.types[k].label)+'</option>'}).join('');
    fillSettings();
    renderTargets(); renderLogs(STATE.logs);
    renderHero();
    renderDoc();
    setMsg('已连接 · '+STATE.targets.length+' 个目标','ok');
    toast('配置已载入');
  }catch(e){
    setMsg('连接失败','err');
    showBanner('连接失败：'+e.message+'。请检查 ADMIN_TOKEN 是否正确，确认后点「连接」重试。');
  }
  btn.disabled=false;
}

/* ---------- pushplus 风格导航 ---------- */
function tgSec(id){var e=$(id);if(!e)return;e.style.display=(e.style.display==='none')?'block':'none'}
function openSec(id,focus){var e=$(id);if(!e)return;e.style.display='block';try{e.scrollIntoView({behavior:'smooth',block:'start'})}catch(x){e.scrollIntoView()};if(focus){var f=$(focus);if(f)setTimeout(function(){try{f.focus()}catch(x){}},400)}}
function navSend(){openSec(SEC_MSG,'m_title')}
function navMsgs(){openSec(SEC_MSG,'m_search')}
function navTargets(){openSec('sec-targets')}
function navApi(){openSec('sec-api')}
function navSettings(){openSec('sec-settings')}
function navLogs(){openSec('sec-logs')}
function doToday(){openSec(SEC_MSG);summarizeMsgs()}
function toggleMenu(row){row.classList.toggle('open')}
var SEC_MSG='sec-msgs';
function v1Logout(){try{localStorage.removeItem('push_relay_key')}catch(e){}$('key').value='';KEY='';setMsg('','');location.reload()}
function renderHero(){
  var a=$('heroAvatar');if(!a)return;
  var fp=(KEY&&KEY.length>=12)?(KEY.slice(0,4)+'…'+KEY.slice(-4)+'（长度 '+KEY.length+'）'):'未连接';
  var tgn=(STATE&&STATE.targets)?STATE.targets.length:0;
  var today=0;var d=new Date();d.setHours(0,0,0,0);
  for(var i=0;i<MSGS.length;i++){if((MSGS[i].ts||0)>=d.getTime())today+=1}
  $('heroStats').textContent=fp+' · 目标 '+tgn+' · 今日消息 '+today;
}

/* ---------- 设置 ---------- */
function fillSettings(){
  var s=STATE.settings||{};
  $('s_hostImage').checked=!!s.hostImage;
  $('s_imageTtl').value=s.imageTtl!=null?s.imageTtl:3600;
  $('s_maxLogs').value=s.maxLogs!=null?s.maxLogs:50;
}
async function saveSettings(){
  var btn=$('saveSetBtn'); btn.disabled=true;
  var body={
    hostImage:$('s_hostImage').checked,
    imageTtl:Math.max(60,parseInt($('s_imageTtl').value,10)||3600),
    maxLogs:Math.max(1,parseInt($('s_maxLogs').value,10)||50)
  };
  try{
    var r=await fetch(auth('settings'),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
    if(!r.ok) throw new Error('HTTP '+r.status);
    STATE.settings=body; fillSettings();
    setMsg('设置已保存','ok'); toast('推送设置已保存');
  }catch(e){ showBanner('保存设置失败：'+e.message) }
  btn.disabled=false;
}

/* ---------- 目标列表 ---------- */
function targetClass(t){
  if(t._testing) return 'testing';
  if(t._lastOk===false) return 'bad';
  if(t.enabled===false) return 'off';
  return '';
}
function renderTargets(){
  fillSendUI();
  var box=$('targets'), ts=(STATE&&STATE.targets)||[];
  var on=ts.filter(function(t){return t.enabled!==false}).length;
  $('cnt').textContent=ts.length?ts.length+' 个 · 启用 '+on+' 个':'';
  if(!ts.length){box.innerHTML='<div class="empty">还没有推送目标。点下方「添加目标」，配好第一个渠道就能开始收通知。</div>';return}
  box.innerHTML=ts.map(function(t){
    var lab=(STATE.types[t.type]||{}).label||t.type;
    var keys=Object.keys(t.config||{}).filter(function(k){return t.config[k]}).map(function(k){return k+'='+h(t.config[k]).slice(0,64)}).join(' · ');
    return '<div class="t '+targetClass(t)+'" data-id="'+h(t.id)+'">'
      +'<span class="led" aria-hidden="true"></span>'
      +'<div class="body"><div class="name">'+h(t.name||lab)
      +'<span class="tag">'+h(lab)+'</span>'+(t.group?'<span class="tag">'+h(t.group)+'</span>':'')
      +(t.enabled===false?'<span class="tag">已停用</span>':'')
      +'</div>'
      +(keys?'<div class="meta">'+keys+'</div>':'')
      +'<div class="testline" id="tr_'+h(t.id)+'"></div></div>'
      +'<div class="actions">'
      +'<button class="ghost" data-act="test">测试</button>'
      +'<button class="ghost" data-act="toggle">'+(t.enabled===false?'启用':'停用')+'</button>'
      +'<button class="ghost" data-act="edit">编辑</button>'
      +'<button class="danger" data-act="del">删除</button>'
      +'</div></div>';
  }).join('');
}

$('targets').addEventListener('click',function(e){
  var btn=e.target.closest('[data-act]'); if(!btn) return;
  var wrap=btn.closest('.t'); var id=wrap.getAttribute('data-id');
  var act=btn.getAttribute('data-act');
  if(act==='test') testOne(id);
  else if(act==='toggle') toggle(id);
  else if(act==='edit') openEdit(id);
  else if(act==='del') del(id);
});

function renderFields(prefill){
  var type=$('f_type').value, def=STATE.types[type]; if(!def) return;
  $('f_fields').innerHTML='<div class="fgrid two">'+def.fields.map(function(f){
    var v=prefill&&prefill[f.key]!=null?prefill[f.key]:(f.def||'');
    var long=f.key==='headers'||f.key==='body'||f.key==='webhook'||f.key==='url';
    var ctl=long
      ?'<textarea id="c_'+h(f.key)+'" '+(f.required?'required':'')+' placeholder="'+h(f.ph||'')+'">'+h(v)+'</textarea>'
      :'<input id="c_'+h(f.key)+'" '+(f.required?'required':'')+' value="'+h(v)+'" placeholder="'+h(f.ph||'')+'">';
    return '<div><label for="c_'+h(f.key)+'"'+(f.required?' class="req"':'')+'>'+h(f.label)+'</label>'+ctl+'</div>';
  }).join('')+'</div>'
  +(def.image?'<div class="fhint">该平台支持图片（'+({native:'直接上传',url:'转图片链接后附带'}[def.image]||'')+'）</div>'
             :'<div class="fhint">该平台只接收文字，推送里的图片会被忽略。</div>');
}

function fadvToggle(){
  var on=$('f_adv').checked;
  $('f_json').style.display=on?'':'none';
  $('f_fields').style.display=on?'none':'';
}
function openAdd(){
  EDIT=null; $('dlgTitle').textContent='添加目标';
  $('f_name').value=''; $('f_group').value=''; $('f_enabled').value='1'; $('f_err').textContent='';
  $('f_adv').checked=false; fadvToggle(); $('f_json').value='';
  renderFields(null); dlg.showModal(); $('f_name').focus();
}
function openEdit(id){
  var t=STATE.targets.find(function(x){return x.id===id}); if(!t) return;
  EDIT=t; $('dlgTitle').textContent='编辑目标';
  $('f_name').value=t.name||''; $('f_group').value=t.group||''; $('f_type').value=t.type;
  $('f_enabled').value=t.enabled===false?'0':'1'; $('f_err').textContent='';
  var known=!!STATE.types[t.type];
  $('f_adv').checked=!known; fadvToggle();
  if(known) renderFields(t.config||{});
  $('f_json').value=JSON.stringify(t.config||{});
  dlg.showModal();
}
function collect(){
  var type=$('f_type').value, cfg={};
  if($('f_adv').checked){
    var p=JSON.parse($('f_json').value.trim()||'{}');
    if(!p||typeof p!=='object'||Array.isArray(p)) throw new Error('配置必须是 JSON 对象');
    return {name:$('f_name').value.trim(),group:$('f_group').value.trim(),type:type,enabled:$('f_enabled').value==='1',config:p};
  }
  var def=STATE.types[type]; if(!def) throw new Error('未知渠道类型，请改用高级模式');
  def.fields.forEach(function(f){
    var el=$('c_'+f.key); if(el && el.value.trim()!=='') cfg[f.key]=el.value.trim();
  });
  return {name:$('f_name').value.trim(),group:$('f_group').value.trim(),type:type,
          enabled:$('f_enabled').value==='1',config:cfg};
}
$('dlgForm').addEventListener('submit',function(e){
  e.preventDefault();
  if($('f_adv').checked){
    try{ collect(); }
    catch(ex){ $('f_err').textContent='高级模式：'+(ex&&ex.message?ex.message:'JSON 解析失败，请检查格式'); return; }
  } else {
    var missing=[];
    STATE.types[$('f_type').value].fields.forEach(function(f){
      if(f.required){var el=$('c_'+f.key); if(!el||!el.value.trim()) missing.push(f.label)}
    });
    if(missing.length){$('f_err').textContent='请填写必填项：'+missing.join('、');return}
  }
  $('f_err').textContent='';
  saveTarget();
});
async function saveTarget(){
  var t=collect(); if(!t.name) t.name=STATE.types[t.type].label;
  if(EDIT){ t.id=EDIT.id; var i=STATE.targets.indexOf(EDIT); STATE.targets[i]=t }
  else { t.id=Math.random().toString(36).slice(2,10); STATE.targets.push(t) }
  await pushTargets();
  if($('banner').classList.contains('show')) return;
  dlg.close(); renderTargets(); setMsg('已保存','ok'); toast('目标「'+(t.name)+'」已保存');
}
async function pushTargets(){
  try{
    var r=await fetch(auth('targets'),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({targets:STATE.targets})});
    if(!r.ok) throw new Error('HTTP '+r.status);
    hideBanner();
  }catch(e){
    showBanner('保存到服务失败：'+e.message+'。改动只在本页生效，修复后请重新点一次「保存」。');
    throw e;
  }
}
async function del(id){ if(!confirm('确认删除这个目标？')) return;
  STATE.targets=STATE.targets.filter(function(x){return x.id!==id});
  try{ await pushTargets(); }catch(e){ renderTargets(); return }
  renderTargets(); toast('目标已删除') }
async function toggle(id){ var t=STATE.targets.find(function(x){return x.id===id});
  t.enabled=(t.enabled===false);
  try{ await pushTargets(); }catch(e){ renderTargets(); return }
  renderTargets(); toast(t.enabled===false?'已停用':'已启用') }
async function testOne(id){
  var t=STATE.targets.find(function(x){return x.id===id}); if(!t) return;
  t._testing=true; t._lastOk=null; renderTargets();
  var el=$('tr_'+id);
  var r=await fetch(auth('test'),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({id:id})});
  var j=await r.json().catch(function(){return{}});
  t._testing=false; t._lastOk=!!j.ok;
  renderTargets();
  el=$('tr_'+id);
  if(el) el.innerHTML='<span class="'+(j.ok?'ok':'err')+'">'+(j.ok?'投递成功':'投递失败')+'</span>'+(j.detail?' · '+h(j.detail):'');
}
async function testAll(){
  var btn=$('testAllBtn'); btn.disabled=true; btn.textContent='测试中…';
  for(var i=0;i<STATE.targets.length;i++){ await testOne(STATE.targets[i].id) }
  btn.disabled=false; btn.textContent='全部测试';
  var ok=STATE.targets.filter(function(t){return t._lastOk===true}).length;
  toast('测试完成：'+ok+'/'+STATE.targets.length+' 个成功');
}

/* ---------- 日志 ---------- */
function renderLogs(logs){
  var box=$('logs');
  logs=logs||[]; $('logcnt').textContent=logs.length?logs.length+' 条':'';
  if(!logs.length){box.innerHTML='<div class="empty">还没有推送记录。往接口发一条消息后，这里会显示每个渠道的投递结果。</div>';return}
  box.innerHTML=logs.map(function(l){
    var s=l.summary||{};
    var allOk=(s.total||0)>0&&(s.ok||0)===(s.total||0);
    var detail=(l.results||[]).map(function(r){return '<span class="chip '+(r.ok?'ok':'err')+'">'+h(r.name)+'</span>'}).join('');
    return '<div class="log"><div class="head"><b>'+h(l.title||'(无标题)')+'</b>'
      +'<span class="ratio '+(allOk?'all-ok':'some-fail')+'">'+(s.ok||0)+'/'+(s.total||0)+'</span>'
      +(l.hasImage?'<span class="chip">图片 '+Math.round((l.imageBytes||0)/1024)+'KB</span>':'')
      +'<span class="when">'+h(new Date(l.at).toLocaleString('zh-CN'))+'</span></div>'
      +(detail?'<div class="chips">'+detail+'</div>':'')
      +(l.content?'<div class="content">'+h(l.content)+'</div>':'')
      +'</div>';
  }).join('');
}
async function loadLogs(){ var r=await fetch(auth('state')); var j=await r.json(); STATE.logs=j.logs; renderLogs(j.logs); loadMsgs() }
async function clearLogs(){ if(!confirm('清空全部推送记录？')) return;
  await fetch(auth('logs'),{method:'DELETE'}); loadLogs(); toast('记录已清空') }
/* ---------- 消息（收发记录 + 重发 + AI 总结） ---------- */
var MSGS=[],MOPEN={};
function mapiMsg(q,opt){return fetch(auth(q),opt);}
var EP_MSGS='messages',EP_SEND='send',EP_RESEND='messages/resend',EP_SUMMARY='summary';
function mTime(ts){var d=new Date(ts),p=function(x){return (x<10?'0':'')+x};return (d.getMonth()+1)+'月'+d.getDate()+'日 '+p(d.getHours())+':'+p(d.getMinutes())}
async function loadMsgs(){try{var r=await mapiMsg(EP_MSGS);var j=await r.json();MSGS=j.messages||[];renderMsgs()}catch(e){}}
function mFilt(m){
  var q=($('m_search').value||'').trim().toLowerCase();
  if(q&&(m.title||'').toLowerCase().indexOf(q)<0&&(m.content||'').toLowerCase().indexOf(q)<0)return false;
  var f=$('m_filter').value,rs=m.results||[],okn=rs.filter(function(r){return r.ok}).length;
  if(f==='ok'&&okn<rs.length)return false;
  if(f==='fail'&&okn===rs.length)return false;
  return true;
}
function mItem(m){
  var rs=m.results||[],okn=rs.filter(function(r){return r.ok}).length;
  var rows='';
  if(MOPEN[m.id]){rows=rs.map(function(r){return '<div style="font-size:12px;color:var(--muted);padding:2px 0">'+h(r.type)+'：'+(r.ok?'<span style="color:var(--ok)">成功</span>':'<span style="color:var(--err)">失败</span>')+(r.detail?' · '+h(String(r.detail).slice(0,120)):'')+'</div>'}).join('')}
  return '<div style="border-top:1px solid var(--line);padding:10px 2px">'
    +'<div style="display:flex;gap:8px;align-items:baseline;flex-wrap:wrap"><b>'+h(m.title||'(无标题)')+'</b>'
    +'<span style="font-size:12px;color:var(--muted)">'+mTime(m.ts)+'</span>'
    +(rs.length?('<span style="font-size:12px;color:'+(okn===rs.length?'var(--ok)':'var(--err)')+'">'+okn+'/'+rs.length+' 成功</span>'):'<span style="font-size:12px;color:var(--muted)">未投递（无启用目标）</span>')+'</div>'
    +'<div style="font-size:13px;color:var(--muted);white-space:pre-wrap;max-height:96px;overflow:hidden">'+h(m.content||'')+'</div>'
    +'<div class="row" style="margin-top:6px">'
    +'<button class="ghost" style="min-height:32px;padding:4px 10px;font-size:12px" data-id="'+m.id+'" onclick="mtoggle(this.dataset.id)">详情</button>'
    +'<button class="ghost" style="min-height:32px;padding:4px 10px;font-size:12px" data-id="'+m.id+'" onclick="resendMsg(this.dataset.id)">重发</button>'
    +'<button class="ghost" style="min-height:32px;padding:4px 10px;font-size:12px" data-id="'+m.id+'" onclick="summarizeOne(this.dataset.id)">AI 总结</button>'
    +'</div>'+(rows?'<div style="margin-top:6px">'+rows+'</div>':'')+'</div>';
}
function renderMsgs(){
  var list=MSGS.filter(mFilt);
  $('msgcnt').textContent=list.length+'/'+MSGS.length;
  $('msgs').innerHTML=list.length?list.map(mItem).join(''):'<div class="empty">还没有消息记录；上方发送推送，或等外部推送进来后显示</div>';  renderHero();
}
function mtoggle(id){if(MOPEN[id])delete MOPEN[id];else MOPEN[id]=1;renderMsgs()}
async function sendMsg(){
  var content=($('m_content').value||'').trim();
  if(!content){toast('内容不能为空');return}
  var sel=pickSendIds();
  var body={title:($('m_title').value||'').trim(),content:content};
  var boxes=document.querySelectorAll('.tgid');
  if(sel.ids.length && sel.ids.length < boxes.length) body.targets=sel.ids;
  if(sel.groups) body.groups=sel.groups;
  try{
    var r=await mapiMsg(EP_SEND,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
    var j=await r.json().catch(function(){return{}});
    if(j.ok){$('m_title').value='';$('m_content').value='';toast('已发送');loadMsgs()}
    else toast('发送失败：'+(j.error||('HTTP '+r.status)));
  }catch(e){toast('发送失败：'+e.message)}
}
function pickSendIds(){
  var ids=[];var boxes=document.querySelectorAll('.tgid:checked');
  boxes.forEach(function(x){ids.push(x.value)});
  var g=$('m_group')?$('m_group').value:'';
  return {ids:ids,groups:g?[g]:undefined};
}
async function sendOne(){
  var id=$('s1_target')?$('s1_target').value:'', content=($('s1_content').value||'').trim();
  if(!id){toast('请先选择目标');return}
  if(!content){toast('内容不能为空');return}
  try{
    var r=await mapiMsg(EP_SEND,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({title:($('s1_title').value||'').trim(),content:content,targets:[id]})});
    var j=await r.json().catch(function(){return{}});
    if(j.ok){$('s1_title').value='';$('s1_content').value='';toast('已发送给 1 个目标');loadMsgs()}
    else toast('发送失败：'+(j.error||('HTTP '+r.status)));
  }catch(e){toast('发送失败：'+e.message)}
}
function fillSendUI(){
  var ts=(STATE&&STATE.targets||[]).filter(function(t){return t.enabled!==false});
  var gs={}; ts.forEach(function(t){var g=String(t.group||'').trim(); if(g) gs[g]=1});
  var s1=$('s1_target');
  if(s1){var cur=s1.value; s1.innerHTML=ts.map(function(t){var g=t.group?'（'+h(t.group)+'）':'';return '<option value="'+h(t.id)+'">'+h(t.name||t.id)+g+'</option>'}).join('')||'<option value="">（无启用目标）</option>'; if(cur) s1.value=cur;}
  var sel=$('m_group');
  if(sel){var cur2=sel.value; var opts='<option value="">全部分组（广播）</option>'+Object.keys(gs).map(function(g){return '<option value="'+h(g)+'">'+h(g)+'</option>'}).join(''); sel.innerHTML=opts; sel.value=(cur2&&gs[cur2])?cur2:'';}
  renderSendTargets(); renderApiExamples();
}
function renderSendTargets(){
  var box=$('m_targets'); if(!box) return;
  var g=$('m_group')?$('m_group').value:'';
  var ts=(STATE&&STATE.targets||[]).filter(function(t){return t.enabled!==false&&(!g||String(t.group||'')===g)});
  box.innerHTML=ts.length?ts.map(function(t){return '<label class="tgchk"><input type="checkbox" class="tgid" value="'+h(t.id)+'" checked> '+h(t.name||t.id)+(t.group?' <span class="tag">'+h(t.group)+'</span>':'')+'</label>'}).join(''):'<span class="empty">该分组暂无启用目标</span>';
}

var DOC_GTAB='mine', DOC_API='send', DOC_METHOD='GET', DOC_PAGE=1;
var NL2=String.fromCharCode(10);
function docGroupTab(t){DOC_GTAB=t;DOC_PAGE=1;renderDoc()}
function docApiTab(t){DOC_API=t;renderDoc()}
function docMethod(m){DOC_METHOD=m;renderDoc()}
function docMask(v){var x=String(v||'');return x.length>10?x.slice(0,4)+'******'+x.slice(-4):(x?x.slice(0,2)+'**':'（未获取）')}
function docTable(cols,rows){
  var NL=String.fromCharCode(10);
  var head='<table class="dtable"><thead><tr>'+cols.map(function(c){return '<th>'+h(c)+'</th>'}).join('')+'</tr></thead><tbody>';
  var body=rows.map(function(r){return '<tr>'+r.map(function(c){return '<td>'+h(String(c))+'</td>'}).join('')+'</tr>'}).join(NL);
  return head+body+'</tbody></table>';
}
function renderDoc(){
  var NL=String.fromCharCode(10), Q=String.fromCharCode(39);
  var tok=$('doc_token'); if(!tok) return;
  var full=(typeof CK!=='undefined'&&CK)?CK:'';
  var tb='<div class="row" style="align-items:center;gap:8px"><span class="mono">'+h(docMask(full))+'</span>';
  if(full) tb+='<button class="ghost" onclick="docEye()">显示/隐藏</button>';
  if(typeof ckCopy==='function') tb+='<button class="ghost" onclick="ckCopy()">一键复制</button>';
  if(typeof ckRotate==='function') tb+='<button class="ghost" onclick="ckRotate()">更换 token</button>';
  tok.innerHTML=tb+'</div>';
  var mt=$('doc_msgtoken');
  if(mt){
    var path=(STATE&&STATE.pushPath)||'/push/pkXX…';
    var base=location.origin+path;
    mt.innerHTML='<div class="mono">'+h(base)+'</div><div class="row" style="margin-top:8px">'
      +'<button class="primary" onclick="copyUrl()">一键复制</button>'
      +(typeof regenKey==='function'?'<button class="ghost" onclick="regenKey()">刷新 / 重新生成</button>':'')+'</div>'
      +'<div class="hint">消息 token 和用户 token 均可用于发送消息；重新生成后旧地址立即失效。</div>';
  }
  var gb=$('doc_groups');
  if(gb){
    var ts=(STATE&&STATE.targets)||[];
    var gs={}; ts.forEach(function(t){var g=String(t.group||'').trim()||'未分组';(gs[g]=gs[g]||[]).push(t)});
    var names=Object.keys(gs).sort();
    if(DOC_GTAB==='joined'){
      gb.innerHTML='<div class="empty">PushHub 暂无「加入他人群组」机制；你创建的群组显示在「创建的群组」页签。</div>';
    }else if(!names.length){
      gb.innerHTML='<div class="empty">暂无群组。给推送目标设置「分组 / 标签」后即可按组定向推送。</div>';
    }else{
      var per=10, pages=Math.max(1,Math.ceil(names.length/per));
      if(DOC_PAGE>pages) DOC_PAGE=pages;
      var slice=names.slice((DOC_PAGE-1)*per,DOC_PAGE*per);
      var rows=slice.map(function(g){
        var arr=gs[g], chans={}; arr.forEach(function(t){chans[t.type]=1});
        return [g, encodeURIComponent(g), arr.length+' 个目标 · '+Object.keys(chans).join('/')];
      });
      var pager='<div class="pager"><span>共 '+names.length+' 条记录</span><span>'+per+' 行/页</span>';
      for(var p=1;p<=pages;p++) pager+='<button class="'+(p===DOC_PAGE?'on':'')+'" onclick="docPage('+p+')">'+p+'</button>';
      pager+='<span>跳至 <input id="doc_jump" type="number" min="1" max="'+pages+'" style="width:56px;min-height:32px"> 页 <button onclick="docJump()">跳转</button></span></div>';
      gb.innerHTML=docTable(['群组名称','群组编码','备注'],rows)+pager;
    }
  }
  var ap=$('doc_api');
  if(ap){
    var pushPath=(STATE&&STATE.pushPath)||'/push/pkXX…';
    var base=location.origin+pushPath;
    var lines=[];
    if(DOC_API==='multi'){
      lines=['多渠道发送接口：PushHub 通过「推送目标」配置多渠道（企业微信/钉钉/飞书/Telegram/Bark/ntfy/Webhook 等 17 种）。',
        '一次调用按目标 fan-out，无需为每渠道单独写接口。',
        'curl -X POST '+base+' -H "Content-Type: application/json" -d '+Q+'{"title":"通知","content":"多渠道广播"}'+Q];
    }else if(DOC_API==='mail'){
      lines=['邮件推送：在「推送目标」里添加 email 类型目标并配置 SMTP 后，即可随广播/分组发送。',
        'PushHub 不单独提供邮件接口；邮件作为投递渠道之一参与 fan-out。'];
    }else{
      if(DOC_METHOD==='GET') lines=['GET 直推（参数走 URL query，需 URL 编码）：',base+'?title=标题&content=内容'];
      else if(DOC_METHOD==='POST') lines=['POST JSON（推荐）：','curl -X POST '+base+' -H "Content-Type: application/json" -d '+Q+'{"title":"通知","content":"你好","targets":["目标ID"],"targetGroups":["分组名"]}'+Q];
      else lines=[DOC_METHOD+'：PushHub 推送接口仅支持 GET / POST；PUT / DELETE 会返回 404。'];
    }
    var params=[
      ['token / pushKey','是','无','推送地址中的密钥；泄露会导致账号被冒用'],
      ['title','否','推送通知','消息标题'],
      ['content','是','无','消息正文（JSON / 表单 / 纯文本均可）'],
      ['targets','否','全部启用目标','目标 ID 数组；单个 ID = 一对一，多个 = 一对多定向'],
      ['targetGroups','否','无','分组名数组；按组定向（与 targets 二选一）'],
      ['group','否','无','GET query 的协作空间分组（与 targetGroups 不同语义）'],
      ['image','否','无','图片（base64 / multipart 文件）']
    ];
    ap.innerHTML='<div class="hint">请求地址：'+h(base)+'（密钥已脱敏，完整地址见「推送地址」面板）</div>'
      +'<div class="dcode">'+h(lines.join(NL))+'</div>'
      +'<button class="ghost exbtn" onclick="copyDocCode()">复制示例</button>'
      +'<div class="doctitle" style="margin-top:12px">请求参数</div>'
      +docTable(['参数名称','是否必须','默认值','描述'],params);
  }
  var tp=$('doc_tpl');
  if(tp) tp.innerHTML=docTable(['模板名称','描述'],[
    ['text','纯文本（默认）；换行原样保留'],
    ['markdown','Markdown 文本；由支持 Markdown 的渠道渲染'],
    ['html','HTML 文本；由支持 HTML 的渠道渲染'],
    ['（说明）','PushHub 按原文投递，模板由各渠道自行处理；不提供 pushplus 的 cloudMonitor/jenkins 等专用模板']
  ]);
  var cn=$('doc_chn');
  if(cn){
    var types=(STATE&&STATE.types)||{};
    var rows=Object.keys(types).map(function(k){return [k,types[k].label||k,'免费','自建渠道，配置见「推送目标」']});
    cn.innerHTML=rows.length?docTable(['渠道编码','名称','是否免费','描述'],rows):'<div class="empty">连接后显示渠道枚举</div>';
  }
  var cd=$('doc_codes');
  if(cd) cd.innerHTML=docTable(['返回码','说明'],[
    ['200','执行成功'],['401','请求未授权（密钥错误或缺失）'],['403','账号被禁用或 IP 未授权'],
    ['404','接口或目标不存在'],['500','系统异常，请稍后再试'],
    ['900','请求次数过多，账号使用受限'],['903','无效的推送 token'],['999','服务端验证错误（查看返回内容）']
  ]);
}
function docEye(){var e=$('ck_val');if(e){if(e.type==='password'){e.type='text';e.value=(typeof CK!=='undefined'&&CK)?CK:e.value}else{e.type='password';e.value=ckMask(e.value)}}renderDoc()}
function docPage(p){DOC_PAGE=p;renderDoc()}
function docJump(){var e=$('doc_jump');if(e){var p=parseInt(e.value,10);if(p>0){DOC_PAGE=p;renderDoc()}}}
function copyDocCode(){var pre=document.querySelector('#doc_api .dcode');if(!pre)return;var t=pre.textContent;
  if(navigator.clipboard&&navigator.clipboard.writeText){navigator.clipboard.writeText(t).then(function(){toast('示例已复制')},function(){fallbackCopy(t)})}else fallbackCopy(t)}
function docQueryResult(){
  var box=$('doc_result'); if(!box) return;
  var ids=String(($('doc_qid').value||'')).split(',').map(function(x){return x.trim()}).filter(Boolean);
  if(!ids.length){box.textContent='请输入消息流水号';return}
  var found=[];
  for(var i=0;i<MSGS.length;i++){
    var m=MSGS[i]; if(ids.indexOf(String(m.id))<0) continue;
    var rs=(m.results||[]).map(function(r){return (r.targetId||'?')+'：'+(r.ok?'成功':'失败')+(r.detail?'（'+r.detail+'）':'')});
    found.push('流水号 '+m.id+' · '+(m.title||'无标题')+NL2+(rs.length?rs.join(NL2):'无投递记录'));
  }
  box.textContent=found.length?found.join(NL2+NL2):'未找到对应流水号（仅可查询当前账号消息记录）';
}
function renderApiExamples(){
  var pushPath=(STATE&&STATE.pushPath)||'/push/pkXX…';
  var base=location.origin+pushPath;
  var NL=String.fromCharCode(10), Q=String.fromCharCode(39);
  var ex=['1) GET 直推：', base+'?title=标题&content=内容（URL 编码）', '',
    '2) 一对一（指定单个目标）：',
    'curl -X POST '+base+' -H "Content-Type: application/json" -d '+Q+'{"title":"通知","content":"你好","targets":["目标ID"]}'+Q, '',
    '3) 一对多（广播全部启用目标）：',
    'curl -X POST '+base+' -H "Content-Type: application/json" -d '+Q+'{"title":"通知","content":"广播"}'+Q, '',
    '4) 按组定向（目标编辑时设置分组）：',
    'curl -X POST '+base+' -H "Content-Type: application/json" -d '+Q+'{"title":"通知","content":"组内广播","targetGroups":["分组名"]}'+Q];
  function mk(boxId){
    var el=document.getElementById(boxId); if(!el) return;
    el.innerHTML='<div class="exrow"><b>调用方式示例</b>（密钥已脱敏，完整地址见「推送地址」面板）'
      +'<button class="ghost exbtn" onclick="copyExample(this)">复制示例</button></div>'
      +'<pre class="excode">'+h(ex.join(NL))+'</pre>'
      +'<div class="exnote">差异：不带 targets/targetGroups = 全部启用目标（一对多广播）；targets=[单个ID] = 一对一；targets=[多个] 或 targetGroups=[分组] = 一对多定向。</div>';
  }
  mk('m_apiex'); mk('s1_apiex');
}
function copyExample(btn){
  var box=btn.closest('.apiex'); var pre=box?box.querySelector('.excode'):null;
  var txt=pre?pre.textContent:'';
  navigator.clipboard.writeText(txt).then(function(){toast('示例已复制')},function(){toast('复制失败，请手动选择')});
}
async function resendMsg(id){try{
  var r=await mapiMsg(EP_RESEND,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({id:id})});
  var j=await r.json().catch(function(){return{}});
  if(j.ok){toast('已重发');loadMsgs()}else toast('重发失败：'+(j.error||('HTTP '+r.status)));
}catch(e){toast('重发失败：'+e.message)}}
async function doSummary(body){
  var el=$('m_sum');el.style.display='block';el.className='msg';el.textContent='AI 总结生成中…';
  try{
    var r=await mapiMsg(EP_SUMMARY,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
    var j=await r.json().catch(function(){return{}});
    if(j.ok){el.className='msg ok';el.textContent=j.summary||'(空)'}
    else{el.className='msg err';el.textContent=j.error||('HTTP '+r.status)}
  }catch(e){el.className='msg err';el.textContent='总结失败：'+e.message}
}
function summarizeMsgs(){doSummary({scope:'today'})}
function summarizeOne(id){doSummary({scope:'single',id:id})}


function copyUrl(){
  var txt=$('pushurl').textContent;
  if(navigator.clipboard&&navigator.clipboard.writeText){
    navigator.clipboard.writeText(txt).then(function(){toast('接口地址已复制')},function(){fallbackCopy(txt)});
  }else fallbackCopy(txt);
}
function fallbackCopy(txt){
  var ta=document.createElement('textarea');ta.value=txt;ta.style.position='fixed';ta.style.opacity='0';
  document.body.appendChild(ta);ta.select();
  try{document.execCommand('copy');toast('接口地址已复制')}catch(e){toast('复制失败，请长按地址手动复制')}
  ta.remove();
}

/* 连接后自动重载状态（首次进入时） */
if($('key').value) boot();
</script>
</body>
</html>
`;