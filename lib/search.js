'use strict';

/**
 * 轻量联网搜索：前端不接搜索工具，由服务端抓取搜索结果页。
 * 优先 cn.bing.com，失败再退到 baidu.com；两者都不可用时返回空结果，
 * 由调用方降级为「不联网回答」并明确告知用户本次未获取到搜索结果。
 *
 * 预留第三方搜索 API：/add 的 search 字段可带 api_url / api_key，
 * 期望返回 JSON：{ "results": [{ "title": "...", "url": "...", "snippet": "..." }] }
 * （也兼容直接返回数组，或 items / data 字段）。
 */

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) ' +
  'Chrome/124.0.0.0 Safari/537.36';

const PER_REQUEST_TIMEOUT = 10000;
const TOTAL_BUDGET = 15000;

function decodeEntities(input) {
  return String(input || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/\s+/g, ' ')
    .trim();
}

function remaining(deadline) {
  return Math.max(0, deadline - Date.now());
}

async function fetchText(url, deadline) {
  const timeout = Math.min(PER_REQUEST_TIMEOUT, remaining(deadline));
  if (timeout < 1000) throw new Error('时间预算已用完');
  const res = await fetch(url, {
    headers: {
      'User-Agent': UA,
      Accept: 'text/html,application/xhtml+xml',
      'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.6',
    },
    redirect: 'follow',
    signal: AbortSignal.timeout(timeout),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const buf = await res.arrayBuffer();
  return new TextDecoder('utf-8').decode(buf);
}

function parseBing(html) {
  const out = [];
  const blocks = String(html).split(/<li class="b_algo"/i).slice(1);
  for (const block of blocks) {
    const chunk = block.slice(0, 5000);
    const m = chunk.match(/<h2[^>]*>[\s\S]*?<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i);
    if (!m) continue;
    const url = m[1].replace(/&amp;/g, '&');
    if (!/^https?:\/\//i.test(url)) continue;
    const snip =
      chunk.match(/<p[^>]*class="[^"]*b_lineclamp[^"]*"[^>]*>([\s\S]*?)<\/p>/i) ||
      chunk.match(/<p[^>]*class="[^"]*b_algoSlug[^"]*"[^>]*>([\s\S]*?)<\/p>/i) ||
      chunk.match(/<p[^>]*>([\s\S]*?)<\/p>/i);
    out.push({
      title: decodeEntities(m[2]),
      url,
      snippet: snip ? decodeEntities(snip[1]) : '',
    });
    if (out.length >= 8) break;
  }
  return out;
}

function parseBaidu(html) {
  const out = [];
  const blocks = String(html).split(/<h3[^>]*class="[^"]*t[^"]*"/i).slice(1);
  for (const block of blocks) {
    const chunk = block.slice(0, 6000);
    const a = chunk.match(/^[^>]*>[\s\S]*?<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i);
    if (!a) continue;
    let url = a[1].replace(/&amp;/g, '&');
    if (url.startsWith('/')) url = 'https://www.baidu.com' + url;
    const snip =
      chunk.match(/<div[^>]*class="[^"]*c-abstract[^"]*"[^>]*>([\s\S]*?)<\/div>/i) ||
      chunk.match(/<span[^>]*class="[^"]*content-right[^"]*"[^>]*>([\s\S]*?)<\/span>/i) ||
      chunk.match(/<div[^>]*class="[^"]*c-span-last[^"]*"[^>]*>([\s\S]*?)<\/div>/i);
    out.push({
      title: decodeEntities(a[2]),
      url,
      snippet: snip ? decodeEntities(snip[1]) : '',
    });
    if (out.length >= 8) break;
  }
  return out;
}

async function searchCustom(opts, query, deadline) {
  const u = new URL(opts.api_url);
  u.searchParams.set('q', query);
  u.searchParams.set('count', '8');
  const headers = { Accept: 'application/json', 'User-Agent': UA };
  if (opts.api_key) headers.Authorization = `Bearer ${opts.api_key}`;
  const timeout = Math.min(PER_REQUEST_TIMEOUT, remaining(deadline));
  if (timeout < 1000) throw new Error('时间预算已用完');
  const res = await fetch(u.toString(), { headers, signal: AbortSignal.timeout(timeout) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json();
  const arr = Array.isArray(data) ? data : data.results || data.items || data.data || [];
  return arr
    .slice(0, 8)
    .map((it) => ({
      title: String((it && it.title) || (it && it.name) || ''),
      url: String((it && it.url) || (it && it.link) || ''),
      snippet: String((it && it.snippet) || (it && it.description) || (it && it.content) || ''),
    }))
    .filter((r) => r.title && /^https?:\/\//i.test(r.url));
}

/** 失败重试一次（受总时间预算约束） */
async function withRetry(fn, deadline) {
  let lastErr = null;
  for (let i = 0; i < 2; i += 1) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      if (remaining(deadline) < 1200) break;
    }
  }
  throw lastErr || new Error('搜索失败');
}

/**
 * @returns {Promise<{results: Array, engine: string|null, error?: string}>}
 */
async function searchWeb(query, options = {}, log = () => {}) {
  const q = String(query || '').replace(/\s+/g, ' ').trim().slice(0, 200);
  if (!q) return { results: [], engine: null, error: '空查询' };

  const deadline = Date.now() + TOTAL_BUDGET;
  const opts = options || {};

  // 1. 预留的第三方搜索 API（配置了才用）
  if (opts.api_url) {
    try {
      const results = await withRetry(() => searchCustom(opts, q, deadline), deadline);
      if (results.length) return { results, engine: 'custom' };
      log('第三方搜索 API 返回空结果');
    } catch (err) {
      log(`第三方搜索 API 失败：${err.message}`);
    }
  }

  // 2. 抓取搜索结果页：bing 优先，baidu 兜底
  const engines = [
    {
      name: 'bing',
      build: () => `https://cn.bing.com/search?q=${encodeURIComponent(q)}&count=8&setlang=zh-CN`,
      parse: parseBing,
    },
    {
      name: 'baidu',
      build: () => `https://www.baidu.com/s?wd=${encodeURIComponent(q)}&rn=8`,
      parse: parseBaidu,
    },
  ];
  if (opts.provider === 'baidu') engines.reverse();

  for (const engine of engines) {
    try {
      const html = await withRetry(() => fetchText(engine.build(), deadline), deadline);
      const results = engine.parse(html);
      if (results.length) return { results, engine: engine.name };
      log(`${engine.name} 未解析到结果`);
    } catch (err) {
      log(`${engine.name} 搜索失败：${err.message}`);
    }
  }

  return { results: [], engine: null, error: '所有搜索引擎均失败或没有结果' };
}

module.exports = { searchWeb };
