#!/usr/bin/env node
/*
 * wewe-rss 账号守护脚本
 *
 * 功能:
 *   1. 检查读书账号是否可用(存在启用且未被封禁的账号)
 *   2. 没有可用账号时, 自动生成微信读书登录二维码并推送:
 *      - 默认: 通过飞书机器人把二维码图片发给指定用户 (凭据自动读取 openclaw 配置)
 *      - --browser: 在本机浏览器打开扫码页面 (适合有显示器的场景)
 *      用户扫码后自动把账号写入 wewe-rss, 并触发一次文章更新
 *   3. 账号正常时直接静默退出 (适合定时任务高频运行)
 *
 * 用法:
 *   node scripts/wewe-keeper.cjs            # 账号不足时推送二维码
 *   node scripts/wewe-keeper.cjs --force    # 无论账号状态如何都推送二维码
 *   node scripts/wewe-keeper.cjs --refresh  # 额外触发一次全量文章更新(立即返回)
 *   node scripts/wewe-keeper.cjs --browser  # 强制使用浏览器弹窗而不是飞书推送
 *
 * 环境变量(均有默认值):
 *   WEWE_BASE            后端地址, 默认 http://localhost:4000
 *   AUTH_CODE            管理码, 默认读取 apps/server/.env.local
 *   MIN_VALID_ACCOUNTS   最少可用账号数, 默认 1
 *   QR_TIMEOUT_MINUTES   等待扫码总时长, 默认 20 分钟
 *   FEISHU_APP_ID        飞书应用 ID, 默认读取 ~/.openclaw/openclaw.json
 *   FEISHU_APP_SECRET    飞书应用 Secret, 同上
 *   FEISHU_USER_ID       接收二维码的用户 open_id, 默认取 allowFrom 第一项
 *   FEISHU_DISABLED      设为 1 则禁用飞书推送(回退到浏览器弹窗)
 */
'use strict';

const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const REPO_ROOT = path.resolve(__dirname, '..');
const LOG_DIR = path.join(REPO_ROOT, 'logs');
const LOG_FILE = path.join(LOG_DIR, 'wewe-keeper.log');
const LOCK_FILE = path.join(LOG_DIR, 'wewe-keeper.lock');

const WEWE_BASE = (process.env.WEWE_BASE || 'http://localhost:4000').replace(/\/+$/, '');
const MIN_VALID_ACCOUNTS = parseInt(process.env.MIN_VALID_ACCOUNTS || '1', 10);
const QR_TIMEOUT_MIN = parseInt(process.env.QR_TIMEOUT_MINUTES || '20', 10);
const ARGS = new Set(process.argv.slice(2));
const FORCE = ARGS.has('--force');
const WANT_REFRESH = ARGS.has('--refresh');
const FORCE_BROWSER = ARGS.has('--browser');

/* ------------------------------------------------------------------ */
/* 日志                                                                */
/* ------------------------------------------------------------------ */

function log(msg) {
  const line = `[${new Date().toLocaleString('zh-CN', { hour12: false })}] ${msg}`;
  try {
    fs.mkdirSync(LOG_DIR, { recursive: true });
    const { size } = fs.existsSync(LOG_FILE) ? fs.statSync(LOG_FILE) : { size: 0 };
    if (size > 2 * 1024 * 1024) {
      try { fs.renameSync(LOG_FILE, LOG_FILE + '.old'); } catch { /* ignore */ }
    }
    fs.appendFileSync(LOG_FILE, line + '\n', 'utf8');
  } catch { /* ignore */ }
  console.log(line);
}

/* ------------------------------------------------------------------ */
/* 配置                                                                */
/* ------------------------------------------------------------------ */

function readAuthCode() {
  if (process.env.AUTH_CODE) return process.env.AUTH_CODE;
  try {
    const envFile = fs.readFileSync(path.join(REPO_ROOT, 'apps', 'server', '.env.local'), 'utf8');
    const m = envFile.match(/^\s*AUTH_CODE\s*=\s*(.+)\s*$/m);
    if (m) return m[1].trim();
  } catch { /* ignore */ }
  return '';
}

const AUTH_CODE = readAuthCode();

/* ------------------------------------------------------------------ */
/* tRPC 调用 (wewe-rss 服务端使用无 transformer 的 batch 格式)            */
/* ------------------------------------------------------------------ */

async function trpcQuery(proc, input, signal) {
  const url = `${WEWE_BASE}/trpc/${proc}?batch=1&input=${encodeURIComponent(JSON.stringify({ '0': input }))}`;
  const res = await fetch(url, { headers: { Authorization: AUTH_CODE }, signal });
  if (!res.ok) throw new Error(`HTTP ${res.status} on ${proc}`);
  const arr = await res.json();
  return arr[0];
}

async function trpcMutate(proc, input, signal) {
  const url = `${WEWE_BASE}/trpc/${proc}?batch=1`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { Authorization: AUTH_CODE, 'Content-Type': 'application/json' },
    body: JSON.stringify({ '0': input }),
    signal,
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} on ${proc}`);
  const arr = await res.json();
  return arr[0];
}

/* ------------------------------------------------------------------ */
/* 二维码渲染                                                           */
/* ------------------------------------------------------------------ */

function renderQrSvg(value) {
  const webModules = path.join(REPO_ROOT, 'apps', 'web', 'node_modules');
  const React = require(path.join(webModules, 'react'));
  const { renderToStaticMarkup } = require(path.join(webModules, 'react-dom', 'server'));
  const { QRCodeSVG } = require(path.join(webModules, 'qrcode.react'));
  return renderToStaticMarkup(React.createElement(QRCodeSVG, { value, size: 300, level: 'M' }));
}

// 从 pnpm 仓库中定位 sharp (用于 SVG -> PNG, 飞书图片消息需要位图)
function resolveSharp() {
  const pnpmDir = path.join(REPO_ROOT, 'node_modules', '.pnpm');
  const dir = fs.readdirSync(pnpmDir).find((d) => /^sharp@/.test(d));
  if (!dir) throw new Error('未找到 sharp 包, 无法生成 PNG 二维码');
  return require(path.join(pnpmDir, dir, 'node_modules', 'sharp'));
}

async function renderQrPng(value) {
  const sharp = resolveSharp();
  return sharp(Buffer.from(renderQrSvg(value)), { density: 220 }).png().toBuffer();
}

/* ------------------------------------------------------------------ */
/* 飞书推送 (凭据自动读取 openclaw 的飞书通道配置)                        */
/* ------------------------------------------------------------------ */

function loadFeishuConfig() {
  const cfg = {
    appId: process.env.FEISHU_APP_ID || '',
    appSecret: process.env.FEISHU_APP_SECRET || '',
    userId: process.env.FEISHU_USER_ID || '',
    apiBase: 'https://open.feishu.cn/open-apis',
  };
  if (!(cfg.appId && cfg.appSecret && cfg.userId)) {
    try {
      const oc = JSON.parse(
        fs.readFileSync(path.join(os.homedir(), '.openclaw', 'openclaw.json'), 'utf8'),
      );
      const fe = oc.channels && oc.channels.feishu;
      if (fe && fe.appId && fe.appSecret) {
        cfg.appId = cfg.appId || fe.appId;
        cfg.appSecret = cfg.appSecret || fe.appSecret;
        if (fe.domain === 'lark') cfg.apiBase = 'https://open.larksuite.com/open-apis';
        cfg.userId = cfg.userId || (Array.isArray(fe.allowFrom) && fe.allowFrom[0]) || '';
      }
    } catch { /* 无 openclaw 配置 */ }
  }
  return cfg.appId && cfg.appSecret && cfg.userId ? cfg : null;
}

class FeishuClient {
  constructor(cfg) {
    this.cfg = cfg;
    this.token = '';
    this.tokenExpireAt = 0;
  }

  async ensureToken() {
    if (this.token && Date.now() < this.tokenExpireAt) return;
    const res = await fetch(`${this.cfg.apiBase}/auth/v3/tenant_access_token/internal`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ app_id: this.cfg.appId, app_secret: this.cfg.appSecret }),
    }).then((r) => r.json());
    if (res.code !== 0) throw new Error(`飞书认证失败: ${res.msg} (code=${res.code})`);
    this.token = res.tenant_access_token;
    this.tokenExpireAt = Date.now() + (res.expire - 120) * 1000;
  }

  async uploadImage(pngBuffer) {
    await this.ensureToken();
    const form = new FormData();
    form.append('image_type', 'message');
    form.append('image', new Blob([pngBuffer], { type: 'image/png' }), 'qr.png');
    const res = await fetch(`${this.cfg.apiBase}/im/v1/images`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.token}` },
      body: form,
    }).then((r) => r.json());
    if (res.code !== 0) throw new Error(`飞书图片上传失败: ${res.msg} (code=${res.code})`);
    return res.data.image_key;
  }

  async sendMessage(msgType, content) {
    await this.ensureToken();
    const res = await fetch(`${this.cfg.apiBase}/im/v1/messages?receive_id_type=open_id`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        receive_id: this.cfg.userId,
        msg_type: msgType,
        content: JSON.stringify(content),
      }),
    }).then((r) => r.json());
    if (res.code !== 0) throw new Error(`飞书消息发送失败: ${res.msg} (code=${res.code})`);
    return res;
  }

  async sendText(text) {
    return this.sendMessage('text', { text });
  }

  async sendQrImage(pngBuffer) {
    const imageKey = await this.uploadImage(pngBuffer);
    return this.sendMessage('image', { image_key: imageKey });
  }
}

/* ------------------------------------------------------------------ */
/* Windows 通知 (balloon tip, 仅浏览器模式下有意义)                      */
/* ------------------------------------------------------------------ */

function notify(title, message) {
  try {
    const script = [
      'Add-Type -AssemblyName System.Windows.Forms',
      'Add-Type -AssemblyName System.Drawing',
      '$n = New-Object System.Windows.Forms.NotifyIcon',
      '$n.Icon = [System.Drawing.SystemIcons]::Information',
      '$n.Visible = $true',
      `$n.ShowBalloonTip(9000, ${JSON.stringify(title)}, ${JSON.stringify(message)}, [System.Windows.Forms.ToolTipIcon]::Info)`,
      'Start-Sleep -Seconds 10',
      '$n.Dispose()',
    ].join('; ');
    const encoded = Buffer.from(script, 'utf16le').toString('base64');
    spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    }).unref();
  } catch { /* ignore */ }
}

/* ------------------------------------------------------------------ */
/* 单实例锁                                                            */
/* ------------------------------------------------------------------ */

function acquireLock() {
  try {
    if (fs.existsSync(LOCK_FILE)) {
      const raw = JSON.parse(fs.readFileSync(LOCK_FILE, 'utf8'));
      const ageMs = Date.now() - new Date(raw.startedAt).getTime();
      let alive = false;
      try { process.kill(raw.pid, 0); alive = true; } catch { /* not running */ }
      if (alive && ageMs < 60 * 60 * 1000) return false;
    }
  } catch { /* broken lock, overwrite */ }
  fs.mkdirSync(LOG_DIR, { recursive: true });
  fs.writeFileSync(LOCK_FILE, JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }), 'utf8');
  return true;
}

function releaseLock() {
  try { fs.unlinkSync(LOCK_FILE); } catch { /* ignore */ }
}

/* ------------------------------------------------------------------ */
/* 浏览器模式的状态页                                                    */
/* ------------------------------------------------------------------ */

const PAGE_HTML = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>wewe-rss 账号登录</title>
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body { min-height: 100vh; display: flex; align-items: center; justify-content: center;
         background: #f4f4f5; font-family: "Segoe UI", "Microsoft YaHei", sans-serif; }
  .card { background: #fff; border: 1px solid #e4e4e7; border-radius: 8px; padding: 32px 40px;
          text-align: center; box-shadow: 0 2px 8px rgba(0,0,0,.06); max-width: 420px; width: 92%; }
  h1 { font-size: 18px; color: #18181b; margin-bottom: 6px; }
  .sub { font-size: 13px; color: #71717a; margin-bottom: 20px; }
  #qr { display: inline-block; padding: 12px; border: 1px solid #e4e4e7; border-radius: 8px; background: #fff; }
  #status { margin-top: 18px; font-size: 14px; color: #52525b; min-height: 22px; }
  #status.ok { color: #16a34a; font-weight: 600; }
  #status.err { color: #dc2626; }
  .spin { display: inline-block; width: 14px; height: 14px; border: 2px solid #d4d4d8;
          border-top-color: #3b82f6; border-radius: 50%; vertical-align: -2px; margin-right: 6px;
          animation: r 0.8s linear infinite; }
  @keyframes r { to { transform: rotate(360deg); } }
  button { margin-top: 14px; padding: 8px 20px; font-size: 14px; border: 1px solid #d4d4d8;
           border-radius: 6px; background: #18181b; color: #fff; cursor: pointer; display: none; }
  button:hover { background: #27272a; }
  .tip { margin-top: 16px; font-size: 12px; color: #a1a1aa; }
</style>
</head>
<body>
  <div class="card">
    <h1>wewe-rss 读书账号登录</h1>
    <div class="sub">检测到没有可用的读书账号, 请扫码添加</div>
    <div id="qr"></div>
    <div id="status"><span class="spin"></span>二维码加载中…</div>
    <button id="retry" onclick="regen()">重新生成二维码</button>
    <div class="tip">此页面由 wewe-keeper 自动生成, 扫码成功后账号与文章更新全自动完成</div>
  </div>
<script>
  async function poll() {
    try {
      const r = await fetch('/status');
      const s = await r.json();
      const el = document.getElementById('status');
      const btn = document.getElementById('retry');
      if (s.qr) document.getElementById('qr').innerHTML = s.qr;
      if (s.state === 'pending') {
        el.className = ''; el.innerHTML = '<span class="spin"></span>请使用微信扫码登录(二维码过期会自动刷新)'; btn.style.display = 'none';
      } else if (s.state === 'adding') {
        el.className = ''; el.innerHTML = '<span class="spin"></span>扫码成功, 正在写入账号并触发文章更新…'; btn.style.display = 'none';
      } else if (s.state === 'success') {
        el.className = 'ok'; el.textContent = '账号「' + s.accountName + '」添加成功, 文章更新已在后台运行, 可关闭本页'; btn.style.display = 'none';
      } else if (s.state === 'timeout') {
        el.className = 'err'; el.textContent = '等待超时, 可点击下方按钮重新生成二维码'; btn.style.display = 'inline-block';
      } else if (s.state === 'error') {
        el.className = 'err'; el.textContent = '出错了: ' + (s.message || '未知错误'); btn.style.display = 'inline-block';
      }
    } catch (e) { /* 服务已退出 */ }
    setTimeout(poll, 2000);
  }
  async function regen() { await fetch('/regenerate', { method: 'POST' }); }
  poll();
</script>
</body>
</html>`;

/* ------------------------------------------------------------------ */
/* 主流程                                                              */
/* ------------------------------------------------------------------ */

const session = {
  state: 'pending', // pending | adding | success | timeout | error
  message: '',
  accountName: '',
  qr: '',
  uuid: '',
  needNew: true,
  regenerations: 0,
};

async function newLoginSession() {
  const created = await trpcMutate('platform.createLoginUrl', null);
  const data = created.result && created.result.data;
  if (!data || !data.uuid) throw new Error('创建登录二维码失败: ' + JSON.stringify(created));
  session.uuid = data.uuid;
  session.scanUrl = data.scanUrl;
  session.needNew = false;
  session.regenerations += 1;
  log(`已生成登录二维码 (uuid=${data.uuid})`);
}

async function addAccountAndRefresh({ vid, token, username }) {
  const added = await trpcMutate('account.add', { id: String(vid), token, name: username });
  if (added.error) throw new Error('写入账号失败: ' + added.error.message);
  log(`账号添加成功: ${username} (${vid}), 触发文章更新`);
  // refreshArticles 会全量更新(耗时较长), 触发后不等待其完成
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 5000);
  try {
    await trpcMutate('feed.refreshArticles', {}, ctl.signal);
  } catch { /* 中止属预期, 服务端继续执行 */ }
  clearTimeout(timer);
}

async function getValidAccounts() {
  const listRes = await trpcQuery('account.list', {});
  const data = listRes.result && listRes.result.data;
  if (!data) throw new Error('查询账号列表失败: ' + JSON.stringify(listRes));
  const blocked = data.blocks || [];
  const items = data.items || [];
  const valid = items.filter((a) => a.status === 1 && !blocked.includes(a.id));
  return { total: items.length, valid };
}

function openBrowser(url) {
  spawn('cmd.exe', ['/c', 'start', '""', url], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
}

async function runQrLoginFlow(feishu) {
  const useFeishu = !!feishu;
  let feishuSends = 0;

  async function deliverQr() {
    if (useFeishu) {
      const png = await renderQrPng(session.scanUrl);
      await feishu.sendQrImage(png);
      feishuSends += 1;
      if (feishuSends === 1) {
        await feishu.sendText(
          '[wewe-rss] 没有可用的读书账号, 请用微信扫描上面的二维码登录(可在飞书中长按图片识别二维码)。' +
          `二维码过期会自动重发, 本次最多等待 ${QR_TIMEOUT_MIN} 分钟。`,
        );
      }
      log(`二维码已通过飞书发送 (第 ${feishuSends} 次)`);
    } else {
      session.qr = renderQrSvg(session.scanUrl);
      session.state = 'pending';
    }
  }

  // 浏览器模式: 起本地状态页并打开浏览器
  let server = null;
  if (!useFeishu) {
    server = http.createServer(async (req, res) => {
      try {
        if (req.url === '/') {
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(PAGE_HTML);
        } else if (req.url === '/status') {
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify(session));
        } else if (req.url === '/regenerate' && req.method === 'POST') {
          session.needNew = true;
          session.state = 'pending';
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end('{"ok":true}');
        } else {
          res.writeHead(404);
          res.end();
        }
      } catch (e) {
        res.writeHead(500);
        res.end(String(e));
      }
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const pageUrl = `http://127.0.0.1:${server.address().port}/`;
    log(`登录页面: ${pageUrl}`);
    openBrowser(pageUrl);
    notify('wewe-rss 需要扫码', '没有可用的读书账号, 请在浏览器中扫码登录(二维码已打开)');
  }

  const overallDeadline = Date.now() + QR_TIMEOUT_MIN * 60 * 1000;

  try {
    // 二维码服务端有效期有限(实测约 5 分钟), 连续轮询失败说明 uuid 已失效,
    // 达到阈值后自动重建并重新推送, 而不是死等旧二维码
    let consecutivePollErrors = 0;

    while (Date.now() < overallDeadline) {
      if (session.needNew) {
        const maxGen = useFeishu ? 6 : 12;
        if (session.regenerations >= maxGen) {
          session.state = 'error';
          session.message = '二维码刷新次数过多';
          break;
        }
        await newLoginSession();
        await deliverQr();
        consecutivePollErrors = 0;
      }

      let result;
      try {
        result = await trpcQuery('platform.getLoginResult', { id: session.uuid });
      } catch (e) {
        consecutivePollErrors += 1;
        log(`轮询登录结果失败(第 ${consecutivePollErrors} 次): ${e.message}`);
        if (consecutivePollErrors >= 3) {
          log('二维码可能已过期, 自动重建并重新推送');
          session.needNew = true;
        }
        await new Promise((r) => setTimeout(r, 5000));
        continue;
      }

      if (result.error) {
        consecutivePollErrors += 1;
        log(`登录结果返回错误(第 ${consecutivePollErrors} 次): ${result.error.message}`);
        if (consecutivePollErrors >= 3) {
          log('二维码可能已过期, 自动重建并重新推送');
          session.needNew = true;
        }
        await new Promise((r) => setTimeout(r, 5000));
        continue;
      }

      consecutivePollErrors = 0;

      const data = result.result && result.result.data;
      if (data && data.vid && data.token) {
        session.state = 'adding';
        session.accountName = data.username || String(data.vid);
        try {
          await addAccountAndRefresh({ vid: data.vid, token: data.token, username: session.accountName });
          session.state = 'success';
          if (useFeishu) {
            await feishu.sendText(`[wewe-rss] 扫码成功 ✅ 账号「${session.accountName}」已添加, 文章更新已在后台运行`).catch((e) => log('飞书成功通知发送失败: ' + e.message));
          } else {
            notify('wewe-rss 扫码成功', `账号「${session.accountName}」已添加, 文章更新已在后台运行`);
          }
        } catch (e) {
          session.state = 'error';
          session.message = e.message;
          log('账号写入失败: ' + e.message);
          if (useFeishu) {
            await feishu.sendText(`[wewe-rss] 扫码成功但写入账号失败: ${e.message}`).catch(() => {});
          }
        }
        // 浏览器模式下给用户留时间看到页面状态
        if (!useFeishu) await new Promise((r) => setTimeout(r, 15000));
        return session.state === 'success';
      }

      if (data && data.message === 'waiting') {
        await new Promise((r) => setTimeout(r, 4000));
        continue;
      }

      // 其它 message 视为二维码过期, 自动刷新并重发
      log(`二维码状态: ${(data && data.message) || '未知'}, 自动刷新二维码`);
      session.needNew = true;
      await new Promise((r) => setTimeout(r, 1000));
    }

    if (session.state === 'pending') session.state = 'timeout';
    log('等待扫码超时');
    if (useFeishu) {
      await feishu.sendText('[wewe-rss] 本次未检测到扫码, 二维码已失效, 下次定时检查时会重新发送').catch(() => {});
    } else {
      notify('wewe-rss 扫码超时', '本次未检测到扫码, 下次定时检查时会再次弹出二维码');
      // 留 3 分钟让用户可以点"重新生成"
      await new Promise((r) => setTimeout(r, 3 * 60 * 1000));
    }
    return false;
  } finally {
    if (server) server.close();
  }
}

async function main() {
  log(`--- 开始检查 (force=${FORCE}, refresh=${WANT_REFRESH}, browser=${FORCE_BROWSER}) ---`);

  if (!AUTH_CODE) {
    log('错误: 未找到 AUTH_CODE, 请设置环境变量或检查 apps/server/.env.local');
    process.exitCode = 1;
    return;
  }

  if (!acquireLock()) {
    log('已有另一个 keeper 实例在运行, 退出');
    return;
  }

  try {
    let status;
    try {
      status = await getValidAccounts();
    } catch (e) {
      log(`无法连接 wewe-rss 服务 (${WEWE_BASE}): ${e.message}`);
      notify('wewe-rss 连接失败', '无法连接后端服务, 请确认服务已启动');
      process.exitCode = 1;
      return;
    }

    log(`账号: 共 ${status.total} 个, 可用 ${status.valid.length} 个`);

    if (WANT_REFRESH) {
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), 5000);
      try {
        await trpcMutate('feed.refreshArticles', {}, ctl.signal);
        log('已触发全量文章更新(后台执行)');
      } catch { /* 中止属预期 */ }
      clearTimeout(timer);
    }

    if (!FORCE && status.valid.length >= MIN_VALID_ACCOUNTS) {
      log('账号状态正常, 无需处理');
      return;
    }

    // 选择推送通道: 默认飞书, 无飞书配置或显式 --browser 时用浏览器
    let feishu = null;
    if (!FORCE_BROWSER && process.env.FEISHU_DISABLED !== '1') {
      const cfg = loadFeishuConfig();
      if (cfg) {
        feishu = new FeishuClient(cfg);
        log(`使用飞书推送 (appId=${cfg.appId}, 用户=${cfg.userId})`);
      } else {
        log('未找到飞书配置, 回退到浏览器弹窗模式');
      }
    }

    const ok = await runQrLoginFlow(feishu);
    process.exitCode = ok ? 0 : 2;
  } finally {
    releaseLock();
  }
}

process.on('exit', releaseLock);
process.on('SIGINT', () => process.exit(130));
process.on('SIGTERM', () => process.exit(143));

main().catch((e) => {
  log('未处理异常: ' + (e && e.stack ? e.stack : String(e)));
  notify('wewe-keeper 异常', String(e && e.message ? e.message : e));
  process.exitCode = 1;
});
