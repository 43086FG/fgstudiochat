'use strict';

/**
 * 局域网版统一配置：server.js 与 scripts/clear-data.js 共用。
 * 只监听局域网（0.0.0.0），端口默认 8091，不涉及任何隧道 / 域名。
 * 运行数据目录默认 C:\Users\Administrator\Desktop\chat-lan-data（不存在会自动创建），
 * 可用 DATA_DIR 覆盖；与 8090 版本的 work\temp 完全分开。
 */

const path = require('path');

const MB = 1024 * 1024;
const DEFAULT_DATA_DIR = 'C:\\Users\\Administrator\\Desktop\\chat-lan-data';

const DATA_DIR = path.resolve(process.env.DATA_DIR || DEFAULT_DATA_DIR);
const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
const DB_FILE = path.join(DATA_DIR, 'chat.db');
const PID_FILE = path.join(DATA_DIR, 'server.pid');
const LOG_DIR = path.join(DATA_DIR, 'logs');
// AI 模型配置独立存储，stop 清空聊天数据时不会删除
const MODELS_FILE = path.join(DATA_DIR, 'models.json');

const PORT = Number(process.env.PORT) || 8091;
const HOST = '0.0.0.0';

const MAX_MESSAGES = 100;
const MAX_TEXT_LEN = 2000;
const MAX_NAME_LEN = 40;

/** 允许上传的类型：大小上限 + 扩展名白名单 */
const UPLOAD_RULES = {
  image: {
    label: '图片',
    limit: 20 * MB,
    exts: ['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.avif'],
  },
  video: {
    label: '视频',
    limit: 100 * MB,
    exts: ['.mp4', '.webm', '.mov', '.m4v', '.ogv', '.mkv'],
  },
  code: {
    label: '代码文件',
    limit: 20 * MB,
    exts: [
      '.js', '.ts', '.py', '.java', '.c', '.cpp', '.h', '.cs', '.go', '.rs',
      '.rb', '.php', '.html', '.css', '.json', '.xml', '.yaml', '.yml',
      '.sh', '.bat', '.sql', '.txt', '.md',
    ],
  },
  office: {
    label: 'Office 文件',
    limit: 100 * MB,
    exts: ['.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx', '.pdf'],
  },
  archive: {
    label: '压缩包',
    limit: 100 * MB,
    exts: ['.zip', '.rar', '.7z', '.gz', '.tar', '.tar.gz'],
  },
  // 局域网版新增：安卓 / Windows / iOS 安装包，单个严格上限 500MB
  app: {
    label: '安装包',
    limit: 500 * MB,
    exts: ['.apk', '.exe', '.ipa'],
  },
};

/** 扩展名 → { type, label, limit } */
const EXT_MAP = new Map();
for (const [type, rule] of Object.entries(UPLOAD_RULES)) {
  for (const ext of rule.exts) EXT_MAP.set(ext, { type, label: rule.label, limit: rule.limit });
}

/** 双段扩展名：校验与随机重命名时必须整体保留（先匹配双段，再匹配单段） */
const DOUBLE_EXTS = ['.tar.gz'];

/** multer 的硬上限（500MB），单类型大小在业务层再校验 */
const HARD_MAX_BYTES = Math.max(...Object.values(UPLOAD_RULES).map((r) => r.limit));

/** 需要按纯文本方式喂给前端的扩展名（浏览器内预览） */
const TEXT_PREVIEW_EXTS = [
  '.txt', '.md', '.json', '.js', '.ts', '.py', '.java', '.c', '.cpp', '.h', '.cs',
  '.go', '.rs', '.rb', '.php', '.html', '.css', '.xml', '.yaml', '.yml', '.sh',
  '.bat', '.sql',
];

/** 直接在浏览器打开可能执行脚本的类型，统一加沙箱，防止上传 HTML 造成 XSS */
const SANDBOX_EXTS = new Set(['.html', '.htm', '.xhtml', '.svg', '.xml']);

module.exports = {
  MB,
  DEFAULT_DATA_DIR,
  DATA_DIR,
  UPLOAD_DIR,
  DB_FILE,
  PID_FILE,
  LOG_DIR,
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
};
