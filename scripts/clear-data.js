'use strict';

/**
 * 清空运行时数据（由 stop.bat / stop.sh 在服务停止后调用）：
 *  - 删除 chat.db 中的全部消息记录（保留 chat.db 文件本身）
 *  - 删除 DATA_DIR/uploads 下的全部文件（保留 uploads 目录本身）
 *  - 删除 DATA_DIR/logs 下的全部日志
 * 数据目录始终为 DATA_DIR（局域网版默认 C:\Users\Administrator\Desktop\chat-lan-data）。
 */

const fs = require('fs');
const path = require('path');

const { DATA_DIR, UPLOAD_DIR, DB_FILE, LOG_DIR } = require('../config');

function log(msg) {
  console.log(`  ${msg}`);
}

let failed = false;

/* ---------- 1. 清空数据库消息 ---------- */

function clearDatabase() {
  if (!fs.existsSync(DB_FILE)) {
    log('数据库不存在，跳过消息清空');
    return;
  }

  let db = null;
  try {
    const Database = require('better-sqlite3');
    db = new Database(DB_FILE);
  } catch (err) {
    // better-sqlite3 未安装时使用 Node 内置 sqlite 作为兜底
    try {
      const { DatabaseSync } = require('node:sqlite');
      db = new DatabaseSync(DB_FILE);
    } catch (err2) {
      failed = true;
      log(`[失败] 无法打开数据库清空消息：${err2.message}`);
      return;
    }
  }

  try {
    const hasTable = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'messages'")
      .get();
    if (!hasTable) {
      log('数据库中还没有消息表，跳过消息清空');
    } else {
      db.exec('DELETE FROM messages');
      try {
        db.exec("DELETE FROM sqlite_sequence WHERE name = 'messages'");
      } catch (_) {
        /* 没有自增序列时忽略 */
      }
      db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
      log('已清空全部聊天记录（chat.db 保留为空库）');
    }
  } catch (err) {
    failed = true;
    log(`[失败] 清空消息记录出错：${err.message}`);
  } finally {
    try {
      db.close();
    } catch (_) {
      /* ignore */
    }
  }
}

/* ---------- 2. 删除上传文件 ---------- */

function clearUploads() {
  if (!fs.existsSync(UPLOAD_DIR)) {
    fs.mkdirSync(UPLOAD_DIR, { recursive: true });
    log('uploads 目录不存在，已重建空目录');
    return;
  }
  let count = 0;
  for (const entry of fs.readdirSync(UPLOAD_DIR)) {
    try {
      fs.rmSync(path.join(UPLOAD_DIR, entry), { recursive: true, force: true });
      count += 1;
    } catch (err) {
      failed = true;
      log(`[失败] 删除 ${entry} 出错：${err.message}`);
    }
  }
  log(`已删除 uploads 下的 ${count} 个文件（目录保留）`);
}

/* ---------- 3. 删除日志 ---------- */

function clearLogs() {
  if (!fs.existsSync(LOG_DIR)) return;
  try {
    fs.rmSync(LOG_DIR, { recursive: true, force: true });
    log('已清空 logs 日志目录');
  } catch (err) {
    failed = true;
    log(`[失败] 清空日志目录出错：${err.message}`);
  }
}

console.log('');
console.log('  正在清空聊天数据…');
console.log(`  数据目录 : ${DATA_DIR}`);
clearDatabase();
clearUploads();
clearLogs();

if (failed) {
  console.log('');
  console.log('  [警告] 清理过程中有步骤失败，请检查上面的提示（可能是文件被占用或权限不足）。');
  console.log('');
  process.exit(1);
}

console.log('  清理完成，下次启动是全新的空聊天室。');
console.log('');
