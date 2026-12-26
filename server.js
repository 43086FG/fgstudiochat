'use strict';

/**
 * 局域网版聊天室服务端：
 *  - 只监听 0.0.0.0:8091（可用 PORT 覆盖），访问方式 http://本机内网IP:8091
 *  - 不接入域名、不启动 Cloudflare 隧道、不做任何公网穿透
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const { spawn } = require('child_process');

const express = require('express');
const { Server } = require('socket.io');
const multer = require('multer');
const Database = require('better-sqlite3');

const {
  MB,
  DATA_DIR,
  UPLOAD_DIR,
  DB_FILE,
  PID_FILE,
  MODELS_FILE,
  PORT,
  HOST,
  MAX_MESSAGES,
  MAX_TEXT_LEN,
  MAX_NAME_LEN,
  UPLOAD_RULES,
  EXT_MAP,
  DOUBLE_EXTS,
  HARD_MAX_BYTES,
  TEXT_PREVIEW_EXTS,
  SANDBOX_EXTS,
} = require('./config');
const { searchWeb } = require('./lib/search');

const PUBLIC_DIR = path.join(__dirname, 'public');

/* ------------------------------ 数据目录 ------------------------------ */

fs.mkdirSync(UPLOAD_DIR, { recursive: true });

const db = new Database(DB_FILE);
db.pragma('journal_mode = WAL');
db.pragma('synchronous = NORMAL');
db.exec(`
  CREATE TABLE IF NOT EXISTS messages (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    name          TEXT    NOT NULL,
    type          TEXT    NOT NULL,
    body          TEXT    NOT NULL,
    text_body     TEXT,
    original_name TEXT,
    mime          TEXT,
    size          INTEGER,
    reply_to_id   INTEGER,
    reply_name    TEXT,
    reply_excerpt TEXT,
    ai_model_id   TEXT,
    created_at    TEXT    NOT NULL,
    created_ts    INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_messages_id ON messages (id DESC);
`);

// 旧数据库缺列时自动补齐（text_body 用于「文字 + 附件」，reply_* 用于引用回复）
const messageColumns = db.pragma('table_info(messages)').map((col) => col.name);
const extraColumns = {
  text_body: 'TEXT',
  reply_to_id: 'INTEGER',
  reply_name: 'TEXT',
  reply_excerpt: 'TEXT',
  ai_model_id: 'TEXT',
};
for (const [name, type] of Object.entries(extraColumns)) {
  if (!messageColumns.includes(name)) {
    db.exec(`ALTER TABLE messages ADD COLUMN ${name} ${type}`);
  }
}

const stmtInsert = db.prepare(`
  INSERT INTO messages (
    name, type, body, text_body, original_name, mime, size,
    reply_to_id, reply_name, reply_excerpt, ai_model_id, created_at, created_ts
  )
  VALUES (
    @name, @type, @body, @textBody, @originalName, @mime, @size,
    @replyToId, @replyName, @replyExcerpt, @aiModelId, @createdAt, @createdTs
  )
`);
const stmtRecent = db.prepare('SELECT * FROM messages ORDER BY id DESC LIMIT ?');
const stmtOverflow = db.prepare('SELECT * FROM messages ORDER BY id DESC LIMIT -1 OFFSET ?');
const stmtById = db.prepare('SELECT * FROM messages WHERE id = ?');
const stmtDelete = db.prepare('DELETE FROM messages WHERE id = ?');

/* ------------------------------ 工具函数 ------------------------------ */

function pad2(n) {
  return n < 10 ? `0${n}` : String(n);
}

/** 本地时间 YYYY-MM-DD HH:mm:ss */
function formatTime(date) {
  return (
    `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ` +
    `${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`
  );
}

function cleanName(raw) {
  if (typeof raw !== 'string') return null;
  const name = raw.replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  if (!name || name.length > MAX_NAME_LEN) return null;
  return name;
}

/** 拆分扩展名：双段扩展名（如 .tar.gz）整体保留，其余按最后一段 */
function splitExt(rawName) {
  const name = String(rawName || '');
  const lower = name.toLowerCase();
  for (const ext of DOUBLE_EXTS) {
    if (lower.endsWith(ext)) return { ext, base: name.slice(0, -ext.length) };
  }
  const ext = path.extname(name);
  return { ext: ext.toLowerCase(), base: ext ? name.slice(0, -ext.length) : name };
}

/** 浏览器/代理可能用 latin1 传输中文文件名，这里做一次安全还原 */
function decodeFileName(raw) {
  if (!raw) return 'file';
  let name = raw;
  if (/[\u0080-\u00ff]/.test(raw)) {
    const fixed = Buffer.from(raw, 'latin1').toString('utf8');
    if (!fixed.includes('\uFFFD')) name = fixed;
  }
  return (
    name
      .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
      .trim()
      .slice(0, 120) || 'file'
  );
}

/** 只允许访问 uploads 内的随机命名文件（允许单段或双段扩展名），杜绝路径穿越 */
function resolveUploadFile(fileName) {
  const safe = path.basename(String(fileName || ''));
  if (!/^[0-9a-f]{32}(\.[a-z0-9]{1,10}){0,2}$/.test(safe)) return null;
  const full = path.join(UPLOAD_DIR, safe);
  if (path.dirname(full) !== path.resolve(UPLOAD_DIR)) return null;
  return full;
}

function removeUploadFile(fileName) {
  const target = resolveUploadFile(fileName);
  if (target) fs.unlink(target, () => {});
}

/** 引用摘要：单行化后截断到 60 字，超出用省略号 */
function summarize(raw) {
  const oneLine = String(raw || '').replace(/\s+/g, ' ').trim();
  const chars = Array.from(oneLine);
  return chars.length > 60 ? `${chars.slice(0, 60).join('')}…` : oneLine;
}

/** 生成引用快照（存库后即使原消息被 100 条上限淘汰，引用仍能正常显示） */
function buildReply(replyToId) {
  const id = Number(replyToId);
  if (!Number.isInteger(id) || id <= 0) return null;
  const src = stmtById.get(id);
  if (!src) return null;
  const raw = src.type === 'text' ? src.body : src.original_name || src.body;
  return { id: src.id, name: src.name, excerpt: summarize(raw) };
}

/** 数据库行 → 前端消息对象 */
function toClientMessage(row) {
  const base = { id: row.id, name: row.name, type: row.type, time: row.created_at };
  if (row.reply_name) {
    base.reply = { id: row.reply_to_id, name: row.reply_name, excerpt: row.reply_excerpt || '' };
  }
  // 标记 AI 生成的消息，前端据此渲染 Markdown
  if (row.ai_model_id) base.ai = true;
  if (row.type === 'text') {
    base.text = row.body;
    return base;
  }
  const ext = splitExt(row.body).ext;
  const rule = EXT_MAP.get(ext);
  if (row.text_body) base.text = row.text_body;
  base.url = `/uploads/${row.body}`;
  base.downloadUrl = `/api/download/${row.id}`;
  base.fileName = row.original_name || row.body;
  base.ext = ext;
  base.size = row.size || 0;
  base.mime = row.mime || '';
  base.typeLabel = (rule && rule.label) || '文件';
  base.previewable = ext === '.pdf' || TEXT_PREVIEW_EXTS.includes(ext);
  return base;
}

/** 只保留最近 MAX_MESSAGES 条，并删除被淘汰消息对应的文件 */
function trimHistory() {
  const overflow = stmtOverflow.all(MAX_MESSAGES);
  if (!overflow.length) return 0;

  const run = db.transaction((rows) => {
    for (const row of rows) {
      stmtDelete.run(row.id);
      if (row.type !== 'text') removeUploadFile(row.body);
    }
  });
  run(overflow);
  return overflow.length;
}

function addMessage({ name, type, body, text = null, originalName = null, mime = null, size = null, replyTo = null, aiModelId = null }) {
  const now = new Date();
  const reply = buildReply(replyTo);
  const info = stmtInsert.run({
    name,
    type,
    body,
    textBody: text,
    originalName,
    mime,
    size,
    replyToId: reply ? reply.id : null,
    replyName: reply ? reply.name : null,
    replyExcerpt: reply ? reply.excerpt : null,
    aiModelId,
    createdAt: formatTime(now),
    createdTs: now.getTime(),
  });
  trimHistory();
  return toClientMessage(stmtById.get(info.lastInsertRowid));
}

/* ------------------------------ 隐藏指令 + AI 模型 ------------------------------ */

/**
 * 模型配置保存在数据目录下的 models.json（stop 清空聊天数据时不会删除）。
 * key 只保存在服务端文件里，任何返回给前端的内容都不包含 key。
 */
let models = [];

function normalizeModel(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const id = typeof raw.id === 'string' ? raw.id.trim() : '';
  const url = typeof raw.url === 'string' ? raw.url.trim() : '';
  const name = typeof raw.name === 'string' ? raw.name.trim() : '';
  if (!id || !url || !name) return null;
  const model = {
    id,
    url,
    name,
    key: typeof raw.key === 'string' ? raw.key : '',
    enabled: raw.enabled !== false,
    mode: raw.mode === 'auto' ? 'auto' : 'mention',
  };
  if (raw.search === false) model.search = false;
  else if (raw.search && typeof raw.search === 'object') {
    model.search = {};
    if (raw.search.provider === 'bing' || raw.search.provider === 'baidu') model.search.provider = raw.search.provider;
    if (typeof raw.search.api_url === 'string' && /^https?:\/\//i.test(raw.search.api_url)) {
      model.search.api_url = raw.search.api_url;
    }
    if (typeof raw.search.api_key === 'string') model.search.api_key = raw.search.api_key;
  } else {
    model.search = true;
  }
  return model;
}

function loadModels() {
  try {
    const parsed = JSON.parse(fs.readFileSync(MODELS_FILE, 'utf8'));
    const list = parsed && Array.isArray(parsed.models) ? parsed.models : [];
    models = list.map(normalizeModel).filter(Boolean);
  } catch (_) {
    models = [];
  }
}

function saveModels() {
  try {
    const tmp = `${MODELS_FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ models }, null, 2), 'utf8');
    fs.renameSync(tmp, MODELS_FILE);
  } catch (e) {
    console.error(`[models] 保存配置失败：${e.message}`);
  }
}

loadModels();

const COMMAND_NAMES = new Set(['add', 'del', 'change', 'close', 'open']);
const COMMAND_USAGE =
  '可用指令：/add {"id":"模型ID","url":"接口地址","key":"密钥","name":"显示名"}、' +
  '/del "id"、/change "id" "新的key"、/close "id"、/open "id"';

/** 是否是以隐藏指令开头的消息（这类消息不入库、不广播） */
function isCommandText(text) {
  // 忽略前导空白，只要开头是 /指令名（后面可以跟任意无法解析的字符）
  const m = String(text || '').trim().match(/^\/([a-zA-Z][a-zA-Z0-9_-]*)/);
  return !!m && COMMAND_NAMES.has(m[1].toLowerCase());
}

/** 是否像一个指令（用于把未知指令也回给发送者，而不是当成普通聊天） */
function looksLikeCommand(text) {
  return /^\s*\/[a-zA-Z][a-zA-Z0-9_-]*/.test(String(text || ''));
}

function commandArg(rest) {
  const m = String(rest || '').match(/^\s*(?:"([^"]*)"|(\S+))/);
  if (!m) return null;
  return m[1] !== undefined ? m[1] : m[2];
}

function quotedCount(text) {
  return (String(text || '').match(/"/g) || []).length;
}

/** 返回 { ok, notice } 或 { ok:false, error }；只回给发送者 */
function handleCommand(text) {
  const m = String(text || '').trim().match(/^\/([a-zA-Z][a-zA-Z0-9_-]*)([\s\S]*)$/);
  if (!m) return { ok: false, error: `指令格式错误。${COMMAND_USAGE}` };
  const name = m[1].toLowerCase();
  const rest = m[2] || '';

  if (name === 'add') {
    const trimmed = rest.trim();
    if (!trimmed) {
      return {
        ok: false,
        error: '缺少 JSON 参数。用法：/add {"id":"模型ID","url":"https://api.example.com","key":"sk-...","name":"显示名"}',
      };
    }
    let payload;
    try {
      payload = JSON.parse(trimmed);
    } catch (_) {
      return {
        ok: false,
        error:
          'JSON 解析失败（检查引号是否成对、是否为半角引号）。用法：' +
          '/add {"id":"模型ID","url":"https://api.example.com","key":"sk-...","name":"显示名"}',
      };
    }
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      return { ok: false, error: 'JSON 必须是对象。用法：/add {"id":"...","url":"...","key":"...","name":"..."}' };
    }
    if (typeof payload.id !== 'string') return { ok: false, error: '缺少 id 或 id 不是字符串。用法：/add {"id":"模型ID",...}' };
    if (typeof payload.url !== 'string') return { ok: false, error: '缺少 url 或 url 不是字符串。用法：/add {...,"url":"https://api.example.com",...}' };
    if (typeof payload.name !== 'string') return { ok: false, error: '缺少 name 或 name 不是字符串。用法：/add {...,"name":"显示名"}' };
    const candidate = normalizeModel({ ...payload, enabled: true });
    if (!candidate) return { ok: false, error: 'id / url / name 不能为空。用法：/add {"id":"模型ID","url":"接口地址","key":"密钥","name":"显示名"}' };
    if (!/^https?:\/\//i.test(candidate.url)) return { ok: false, error: 'url 需以 http:// 或 https:// 开头，例如 https://api.example.com' };
    if (payload.key !== undefined && typeof payload.key !== 'string') {
      return { ok: false, error: 'key 必须是字符串（不需要可以省略）' };
    }
    if (payload.mode !== undefined && payload.mode !== 'mention' && payload.mode !== 'auto') {
      return { ok: false, error: 'mode 只能是 "mention"（默认，仅被 @ 或引用时回复）或 "auto"（自动判断是否接话）' };
    }
    if (models.some((x) => x.id === candidate.id)) return { ok: false, error: 'ID 已存在' };
    models.push(candidate);
    saveModels();
    return {
      ok: true,
      notice: `已添加模型「${candidate.name}」（${candidate.mode === 'auto' ? '自动接话' : '仅被 @ 或引用时回复'}），发送 @${candidate.name} 即可对话`,
    };
  }

  if (name === 'del') {
    if (!rest.trim()) return { ok: false, error: '缺少 id 参数。用法：/del "模型ID"' };
    if (quotedCount(rest) % 2 !== 0) return { ok: false, error: '引号不配对。用法：/del "模型ID"' };
    const id = commandArg(rest);
    if (!id) return { ok: false, error: '缺少 id 参数。用法：/del "模型ID"' };
    const idx = models.findIndex((x) => x.id === id);
    if (idx < 0) return { ok: false, error: `模型不存在：${id}` };
    const [removed] = models.splice(idx, 1);
    saveModels();
    return { ok: true, notice: `已删除模型「${removed.name}」` };
  }

  if (name === 'change') {
    if (!rest.trim()) return { ok: false, error: '缺少 id 和 key 参数。用法：/change "模型ID" "新的key"' };
    if (quotedCount(rest) % 2 !== 0) return { ok: false, error: '引号不配对。用法：/change "模型ID" "新的key"' };
    const m2 = String(rest).match(/^\s*(?:"([^"]*)"|(\S+))\s+(?:"([^"]*)"|(\S+))\s*$/);
    if (!m2) {
      const onlyOne = commandArg(rest);
      if (onlyOne) return { ok: false, error: `缺少 key 参数。用法：/change "模型ID" "新的key"` };
      return { ok: false, error: '缺少 id 和 key 参数。用法：/change "模型ID" "新的key"' };
    }
    const id = m2[1] !== undefined ? m2[1] : m2[2];
    const key = m2[3] !== undefined ? m2[3] : m2[4];
    const target = models.find((x) => x.id === id);
    if (!target) return { ok: false, error: `模型不存在：${id}` };
    target.key = key || '';
    saveModels();
    return { ok: true, notice: `已更新模型「${target.name}」的 key` };
  }

  if (name === 'close' || name === 'open') {
    if (!rest.trim()) return { ok: false, error: `缺少 id 参数。用法：/${name} "模型ID"` };
    if (quotedCount(rest) % 2 !== 0) return { ok: false, error: `引号不配对。用法：/${name} "模型ID"` };
    const id = commandArg(rest);
    if (!id) return { ok: false, error: `缺少 id 参数。用法：/${name} "模型ID"` };
    const target = models.find((x) => x.id === id);
    if (!target) return { ok: false, error: `模型不存在：${id}` };
    target.enabled = name === 'open';
    saveModels();
    return { ok: true, notice: `已${target.enabled ? '开启' : '关闭'}模型「${target.name}」` };
  }

  return { ok: false, error: `未知指令：/${name}。${COMMAND_USAGE}` };
}

/** name 同时是聊天显示名 / @触发词；同名模型取第一个开启的 */
function firstEnabledByName(name) {
  return models.find((m) => m.enabled && m.name === name) || null;
}

/**
 * 触发条件：
 *  - 文本含 @模型名：取该 name 下第一个开启的模型
 *  - 引用回复：按被引用消息的 ai_model_id 定位模型（同名也能区分）
 * @param {string|null} replyModelId 被引用消息所属模型 id
 */
function triggeredModels(text, replyModelId) {
  const list = [];
  const seen = new Set();
  const add = (m) => {
    if (m && m.enabled && !seen.has(m.id)) {
      seen.add(m.id);
      list.push(m);
    }
  };

  if (replyModelId) add(models.find((m) => m.id === replyModelId));

  const content = String(text || '');
  const matchedNames = new Set();
  for (const m of models) {
    if (m.enabled && content.includes(`@${m.name}`)) matchedNames.add(m.name);
  }
  for (const name of matchedNames) add(firstEnabledByName(name));

  return list;
}

/** 被引用消息属于哪个模型（只认服务端记录的 ai_model_id） */
function replyModelIdOf(replyToId) {
  const id = Number(replyToId);
  if (!Number.isInteger(id) || id <= 0) return null;
  const row = stmtById.get(id);
  return (row && row.ai_model_id) || null;
}

function recentTranscript(limit = 20) {
  const rows = stmtRecent.all(limit).reverse();
  return rows
    .map((r) => {
      if (r.type === 'text') return `[${r.name}] ${r.body}`;
      return `[${r.name}] 发送了文件「${r.original_name || '文件'}」${r.text_body ? '：' + r.text_body : ''}`;
    })
    .join('\n');
}

/** OpenAI 兼容地址：url 已含 /v1 时不重复拼接 */
function chatCompletionsUrl(raw) {
  const u = String(raw || '').trim().replace(/\/+$/, '');
  return /\/v1$/i.test(u) ? `${u}/chat/completions` : `${u}/v1/chat/completions`;
}

function cleanErrorText(text) {
  return String(text || '').replace(/\s+/g, ' ').slice(0, 200);
}

/** 一次问答只搜一次；失败时降级为不联网回答并明确提示 */
async function buildSearchContext(model, queryText) {
  if (model.search === false) {
    return { text: '本次未启用联网搜索，请直接依据你自己的知识回答。', results: [] };
  }
  const query = String(queryText || '')
    .replace(/@[^\s@]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120) || '最新消息';
  const opts = model.search && typeof model.search === 'object' ? model.search : {};
  const found = await searchWeb(query, opts, (msg) => console.error(`[search] ${model.id}: ${msg}`));
  if (!found.results.length) {
    return {
      text:
        '本次联网搜索未获取到有效结果（搜索超时、被拦截或没有结果）。请直接依据你自己的知识回答，' +
        '不要编造实时信息，并在回答开头明确说明「本次未获取到搜索结果」。',
      results: [],
    };
  }
  const lines = found.results.map(
    (r, i) => `${i + 1}. ${r.title}\n   链接：${r.url}${r.snippet ? `\n   摘要：${r.snippet}` : ''}`
  );
  return {
    text:
      `以下是刚刚通过互联网搜索（${found.engine}）获取的参考资料，请结合资料回答，` +
      `尽量在回答中标注来源链接，不要编造资料之外的信息：\n${lines.join('\n')}`,
    results: found.results,
  };
}

/** 调用模型接口：name 作为 model 参数，id 只在管理命令中使用 */
async function askModel(model, queryText, auto = false) {
  const searchContext = await buildSearchContext(model, queryText);
  const system = [
    `你是局域网聊天室里的成员，显示名是「${model.name}」。请用简洁的中文回答。`,
    `当前时间：${formatTime(new Date())}`,
    searchContext.text,
    auto
      ? '你正在旁观大家聊天。只有当你确实能补充有价值的信息、或明显被需要时才接话；' +
        '如果不需要发言，只输出 [SKIP]（不要输出任何其他内容）。'
      : '有人 @ 了你或引用了你的消息，请直接回复。',
  ].join('\n');

  const headers = { 'Content-Type': 'application/json' };
  if (model.key) headers.Authorization = `Bearer ${model.key}`;

  const res = await fetch(chatCompletionsUrl(model.url), {
    method: 'POST',
    headers,
    body: JSON.stringify({
      model: model.name,
      stream: false,
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: `最近的聊天记录：\n${recentTranscript(20)}\n\n请回复最后一条消息。` },
      ],
    }),
    signal: AbortSignal.timeout(60000),
  });

  if (!res.ok) {
    let detail = '';
    try {
      const j = await res.json();
      detail = (j && j.error && (j.error.message || j.error)) || '';
    } catch (_) {
      /* 忽略非 JSON 错误体 */
    }
    throw new Error(`模型接口返回 HTTP ${res.status}${detail ? '：' + cleanErrorText(detail) : ''}`);
  }

  const data = await res.json().catch(() => null);
  const choice = data && Array.isArray(data.choices) ? data.choices[0] : null;
  const content = choice && choice.message ? choice.message.content : choice && choice.text;
  if (typeof content !== 'string' || !content.trim()) throw new Error('模型返回内容为空或格式异常');
  return content.trim().slice(0, MAX_TEXT_LEN * 4);
}

/** auto 模式下模型用 [SKIP] 表示这次不发言 */
function isSkipAnswer(text) {
  return /^\s*\[\s*skip\s*\]/i.test(String(text || ''));
}

// 自动接话冷却：同一模型至少间隔 60 秒才会主动发言，避免刷屏
const AUTO_COOLDOWN_MS = 60 * 1000;
const autoLastAt = new Map();
const autoInFlight = new Set();

function runModel(model, message, auto, notify) {
  const queryText = message.text || message.fileName || '';
  askModel(model, queryText, auto)
    .then((answer) => {
      if (auto) {
        autoInFlight.delete(model.id);
        if (isSkipAnswer(answer)) return;
        autoLastAt.set(model.id, Date.now());
      }
      const reply = addMessage({
        name: model.name,
        type: 'text',
        body: answer,
        replyTo: message.id,
        aiModelId: model.id,
      });
      io.emit('chat:message', reply);
    })
    .catch((err) => {
      if (auto) autoInFlight.delete(model.id);
      const timeout = err && (err.name === 'TimeoutError' || /timeout|timed out/i.test(err.message || ''));
      const cause = err && err.cause && (err.cause.code || err.cause.message);
      const text = timeout
        ? '模型响应超时（60 秒），请稍后重试'
        : `调用模型失败：${cleanErrorText(cause || (err && err.message) || '未知错误')}`;
      console.error(`[ai] ${model.id} 调用失败（已仅提示触发者）`);
      try {
        notify(text);
      } catch (_) {
        /* ignore */
      }
    });
}

/**
 * 异步调用模型：
 *  - mention 模式：@name 或引用回复时回复
 *  - auto 模式：人类发言后由模型自行判断是否接话（带冷却，[SKIP] 不产生消息）
 */
function triggerAi(message, replyModelId, notify) {
  const mentionTargets = triggeredModels(message.text || '', replyModelId);
  const mentionIds = new Set(mentionTargets.map((m) => m.id));
  for (const model of mentionTargets) runModel(model, message, false, notify);

  if (!message.text) return;
  const now = Date.now();
  for (const model of models) {
    if (!model.enabled || model.mode !== 'auto' || mentionIds.has(model.id)) continue;
    if (autoInFlight.has(model.id)) continue;
    if (now - (autoLastAt.get(model.id) || 0) < AUTO_COOLDOWN_MS) continue;
    autoInFlight.add(model.id);
    runModel(model, message, true, notify);
  }
}

/** 校验前端会话标识，用于把提示只推给触发者所在的标签页 */
function safeClientId(raw) {
  const id = typeof raw === 'string' ? raw.trim() : '';
  return /^[A-Za-z0-9_-]{8,64}$/.test(id) ? id : null;
}

function notifyClient(clientId, text) {
  const id = safeClientId(clientId);
  if (!id) return;
  io.to(`cid:${id}`).emit('chat:notice', { text });
}

/* ------------------------------ HTTP 服务 ------------------------------ */

const app = express();
const server = http.createServer(app);
const io = new Server(server, { maxHttpBufferSize: 1e6 });

app.disable('x-powered-by');
app.use(express.static(PUBLIC_DIR, { index: 'index.html', extensions: ['html'] }));

/** 上传文件的直链（用于图片/视频/PDF/文本预览），只允许随机文件名 */
app.get('/uploads/:name', (req, res) => {
  const full = resolveUploadFile(req.params.name);
  if (!full) return res.status(400).json({ ok: false, error: '非法文件名' });

  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
  if (SANDBOX_EXTS.has(path.extname(full).toLowerCase())) {
    // 上传的网页/脚本类文件禁止执行，避免同源 XSS
    res.setHeader('Content-Security-Policy', "sandbox; default-src 'none'");
  }

  res.sendFile(full, (err) => {
    if (err && !res.headersSent) {
      res.status(err.statusCode === 404 ? 404 : 500).json({ ok: false, error: '文件不存在或已被清理' });
    }
  });
});

/** 下载接口：带正确的 Content-Disposition 原始文件名（含中文） */
app.get('/api/download/:id', (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ ok: false, error: '参数错误' });
  }
  const row = stmtById.get(id);
  if (!row || row.type === 'text') {
    return res.status(404).json({ ok: false, error: '文件不存在或已被清理' });
  }
  const full = resolveUploadFile(row.body);
  if (!full || !fs.existsSync(full)) {
    return res.status(404).json({ ok: false, error: '文件不存在或已被清理' });
  }

  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.download(full, row.original_name || row.body, (err) => {
    if (err && !res.headersSent) {
      res.status(500).json({ ok: false, error: '下载失败' });
    }
  });
});

app.get('/api/config', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json({
    maxTextLength: MAX_TEXT_LEN,
    maxNameLength: MAX_NAME_LEN,
    maxMessages: MAX_MESSAGES,
    textPreviewExts: TEXT_PREVIEW_EXTS,
    upload: UPLOAD_RULES,
  });
});

app.get('/api/messages', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const rows = stmtRecent.all(MAX_MESSAGES).reverse();
  res.json({ messages: rows.map(toClientMessage) });
});

/* ------------------------------ 文件上传 ------------------------------ */

const storage = multer.diskStorage({
  destination(req, file, cb) {
    cb(null, UPLOAD_DIR);
  },
  filename(req, file, cb) {
    const rawExt = splitExt(file.originalname || '').ext;
    // 保留完整扩展名（双段如 .tar.gz 也整体保留），无扩展名则省略
    const ext = /^\.[A-Za-z0-9]{1,10}(\.[A-Za-z0-9]{1,10})?$/.test(rawExt) ? rawExt.toLowerCase() : '';
    cb(null, crypto.randomBytes(16).toString('hex') + ext);
  },
});
const upload = multer({ storage, limits: { fileSize: HARD_MAX_BYTES, files: 1 } });

app.post('/api/upload', (req, res) => {
  upload.single('file')(req, res, (err) => {
    if (err) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        return res.status(413).json({
          ok: false,
          error: `文件超过 ${HARD_MAX_BYTES / MB}MB 上限，已拒绝上传`,
        });
      }
      console.error('[upload]', err.message);
      return res.status(400).json({ ok: false, error: '上传失败：' + err.message });
    }

    const file = req.file;
    if (!file) return res.status(400).json({ ok: false, error: '没有收到文件' });

    // 隐藏指令：带附件的指令也直接丢弃附件，不入库、不广播，只回给发送者
    const rawText = typeof (req.body && req.body.text) === 'string'
      ? req.body.text.replace(/\r\n/g, '\n').replace(/\s+$/, '')
      : '';
    if (isCommandText(rawText)) {
      removeUploadFile(file.filename);
      const result = handleCommand(rawText);
      return res.json(result.ok ? { ok: true, notice: result.notice } : { ok: false, error: result.error });
    }
    if (looksLikeCommand(rawText)) {
      removeUploadFile(file.filename);
      return res.json({ ok: false, error: `未知指令。${COMMAND_USAGE}` });
    }

    const name = cleanName(req.body && req.body.name);
    if (!name) {
      removeUploadFile(file.filename);
      return res.status(400).json({ ok: false, error: `名字不能为空且不超过 ${MAX_NAME_LEN} 个字符` });
    }

    // 附件可以带一段文字，文字与附件属于同一条消息；任何一项不合法都整条拒绝
    if (rawText.length > MAX_TEXT_LEN) {
      removeUploadFile(file.filename);
      return res.status(400).json({ ok: false, error: `消息不能超过 ${MAX_TEXT_LEN} 个字符` });
    }
    const text = rawText.trim() ? rawText : null;

    const ext = splitExt(file.filename).ext;
    const rule = EXT_MAP.get(ext);
    if (!rule) {
      removeUploadFile(file.filename);
      return res.status(415).json({
        ok: false,
        error: `不支持的文件类型${ext ? `（${ext}）` : ''}，仅支持图片、视频、代码文件、Office 文件、压缩包和 APK/EXE/IPA 安装包`,
      });
    }

    if (file.size > rule.limit) {
      removeUploadFile(file.filename);
      return res.status(413).json({
        ok: false,
        error: `${rule.label}不能超过 ${rule.limit / MB}MB`,
      });
    }

    try {
      const replyTo = req.body && req.body.replyTo;
      const message = addMessage({
        name,
        type: rule.type,
        body: file.filename,
        text,
        originalName: decodeFileName(file.originalname),
        mime: file.mimetype,
        size: file.size,
        replyTo,
      });
      io.emit('chat:message', message);
      res.json({ ok: true, message });
      triggerAi(message, replyModelIdOf(replyTo), (text) => notifyClient(req.body && req.body.clientId, text));
    } catch (e) {
      removeUploadFile(file.filename);
      console.error('[upload]', e);
      res.status(500).json({ ok: false, error: '保存失败，请稍后重试' });
    }
  });
});

app.use('/api', (req, res) => {
  res.status(404).json({ ok: false, error: '接口不存在' });
});

/* ------------------------------ Socket.IO ------------------------------ */

// 在线人数以服务端实际连接的 socket 为准：每个连接算一人，断开即减一
const onlineSockets = new Set();

function broadcastOnline() {
  io.emit('chat:online', { count: onlineSockets.size });
}

io.on('connection', (socket) => {
  onlineSockets.add(socket.id);
  broadcastOnline();

  // 前端上报自己的会话标识，用于把模型错误之类的提示只推给本人
  socket.on('chat:identify', (payload) => {
    const id = safeClientId(payload && payload.clientId);
    if (id) socket.join(`cid:${id}`);
  });

  socket.on('disconnect', () => {
    onlineSockets.delete(socket.id);
    broadcastOnline();
  });

  socket.on('chat:send', (payload, ack) => {
    const reply = typeof ack === 'function' ? ack : () => {};
    try {
      const raw = payload && typeof payload.text === 'string' ? payload.text : '';
      const text = raw.replace(/\r\n/g, '\n').replace(/\s+$/, '');

      // 隐藏指令：不入库、不广播，结果只回给发送者
      if (isCommandText(text)) {
        const result = handleCommand(text);
        return reply(result.ok ? { ok: true, notice: result.notice } : { ok: false, error: result.error });
      }
      if (looksLikeCommand(text)) {
        return reply({ ok: false, error: `未知指令。${COMMAND_USAGE}` });
      }

      const name = cleanName(payload && payload.name);
      if (!name) return reply({ ok: false, error: `名字不能为空且不超过 ${MAX_NAME_LEN} 个字符` });

      if (!text.trim()) return reply({ ok: false, error: '消息不能为空' });
      if (text.length > MAX_TEXT_LEN) {
        return reply({ ok: false, error: `消息不能超过 ${MAX_TEXT_LEN} 个字符` });
      }

      const replyTo = payload && payload.replyTo;
      const message = addMessage({
        name,
        type: 'text',
        body: text,
        replyTo,
      });
      io.emit('chat:message', message);
      reply({ ok: true, message });
      triggerAi(message, replyModelIdOf(replyTo), (notice) => socket.emit('chat:notice', { text: notice }));
    } catch (e) {
      console.error('[chat:send]', e);
      reply({ ok: false, error: '发送失败，请稍后重试' });
    }
  });
});

/* ------------------------------ 启动 / 停止 ------------------------------ */

function lanAddresses() {
  const list = [];
  for (const items of Object.values(os.networkInterfaces())) {
    for (const item of items || []) {
      if (item.family === 'IPv4' && !item.internal) list.push(item.address);
    }
  }
  return list;
}

function readPidFile() {
  try {
    const pid = Number(fs.readFileSync(PID_FILE, 'utf8').trim());
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch (_) {
    return null;
  }
}

function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (_) {
    return false;
  }
}

function openBrowser(url) {
  const cmd =
    process.platform === 'win32'
      ? ['cmd', ['/c', 'start', '', url]]
      : process.platform === 'darwin'
        ? ['open', [url]]
        : ['xdg-open', [url]];
  try {
    const child = spawn(cmd[0], cmd[1], { detached: true, stdio: 'ignore' });
    child.on('error', () => {});
    child.unref();
  } catch (_) {
    /* 打开浏览器失败不影响服务 */
  }
}

function shutdown(exitCode) {
  try {
    db.close();
  } catch (_) {
    /* ignore */
  }
  try {
    if (readPidFile() === process.pid) fs.unlinkSync(PID_FILE);
  } catch (_) {
    /* ignore */
  }
  server.close(() => process.exit(exitCode));
  setTimeout(() => process.exit(exitCode), 3000).unref();
}

/** 启动即清空：删除全部聊天记录与 uploads 内文件；models.json 等配置保留 */
function clearRuntimeData() {
  try {
    db.exec('DELETE FROM messages');
    try {
      db.exec("DELETE FROM sqlite_sequence WHERE name = 'messages'");
    } catch (_) {
      /* 没有自增序列时忽略 */
    }
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    console.log('  已清空上次的聊天记录');
  } catch (e) {
    console.error(`  清空聊天记录失败：${e.message}`);
  }

  try {
    let count = 0;
    for (const entry of fs.readdirSync(UPLOAD_DIR)) {
      fs.rmSync(path.join(UPLOAD_DIR, entry), { recursive: true, force: true });
      count += 1;
    }
    console.log(`  已清空上次的 ${count} 个上传文件`);
  } catch (e) {
    console.error(`  清空 uploads 失败：${e.message}`);
  }
}

const stalePid = readPidFile();
if (stalePid && stalePid !== process.pid && pidAlive(stalePid)) {
  console.error('');
  console.error(`  聊天室可能已在运行（PID ${stalePid}）。`);
  console.error(`  访问地址：http://localhost:${PORT}`);
  console.error('  如需重启，请先运行 stop.bat / stop.sh。');
  console.error('');
  process.exit(1);
}

// 每次启动都清空聊天记录与已上传文件（关闭 / 重启都等于清空），模型配置 models.json 不受影响
clearRuntimeData();

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error('');
    console.error(`  端口 ${PORT} 已被占用，服务启动失败。`);
    console.error(`  可能是聊天室已经在运行：http://localhost:${PORT}`);
    console.error('  请先运行 stop.bat / stop.sh，或换一个端口启动：set PORT=8092 && npm start');
    console.error('');
    process.exit(1);
  }
  if (err.code === 'EACCES') {
    console.error('');
    console.error(`  没有权限监听端口 ${PORT}，请换一个大于 1024 的端口后重试。`);
    console.error('');
    process.exit(1);
  }
  console.error('[server]', err);
  process.exit(1);
});

server.listen(PORT, HOST, () => {
  try {
    fs.writeFileSync(PID_FILE, String(process.pid), 'utf8');
  } catch (e) {
    console.error(`  无法写入 PID 文件 ${PID_FILE}：${e.message}`);
  }

  const localUrl = `http://localhost:${PORT}`;
  const ips = lanAddresses();

  console.log('');
  console.log('  局域网聊天室已启动（仅局域网可访问，无公网穿透）');
  console.log(`  本机访问 : ${localUrl}`);
  if (ips.length) {
    console.log('  局域网地址（手机 / 其他电脑直接打开）：');
    for (const ip of ips) console.log(`             http://${ip}:${PORT}`);
  } else {
    console.log('  未检测到内网 IPv4 地址，请确认本机已连接路由器 / 局域网。');
  }
  console.log(`  数据目录 : ${DATA_DIR}`);
  console.log('  注意     : 每次启动和关闭都会清空聊天记录与上传文件（模型配置保留）');
  console.log('  关闭服务 : 运行 stop.bat / stop.sh');
  console.log('');

  if (process.env.OPEN_BROWSER === '1') openBrowser(localUrl);
});

process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));
