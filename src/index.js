/**
 * CF-Sun-Panel: 轻量级网址导航面板 (Cloudflare Workers + KV)
 */

const SESSION_COOKIE_NAME = 'cf_nav_session';
const KV_DATA_KEY = 'nav_data_v2';
const KV_WEBDAV_KEY = 'webdav_config_v1';
const KV_LOGIN_FAIL_PREFIX = 'login_fail_ip:';
const MAX_LOGIN_FAILS = 3;

// 默认初始数据（默认分组为 APP）
const DEFAULT_DATA = {
  title: 'APP',
  bgUrl: 'https://images.unsplash.com/photo-1506744038136-46273834b3fb?auto=format&fit=crop&w=1920&q=80',
  bgOpacity: 0.35,
  colsPerRow: 8,
  activeGroupId: 'g_app',
  groups: [
    {
      id: 'g_app',
      name: 'APP',
      items: [
        { id: 'i1', title: 'GitHub', url: 'https://github.com', desc: '代码托管', icon: 'https://github.githubassets.com/favicons/favicon.svg' },
        { id: 'i2', title: 'Cloudflare', url: 'https://dash.cloudflare.com', desc: '控制台', icon: 'https://dash.cloudflare.com/favicon.ico' },
        { id: 'i3', title: 'Bilibili', url: 'https://www.bilibili.com', desc: '哔哩哔哩', icon: 'https://www.bilibili.com/favicon.ico' }
      ]
    }
  ]
};

function sanitizeBgUrl(url) {
  if (typeof url !== 'string') return '';
  const trimmed = url.trim();
  if (!trimmed) return '';
  const lower = trimmed.toLowerCase();
  if (lower.startsWith('https://') || lower.startsWith('http://') || lower.startsWith('data:image/')) {
    return trimmed.replace(/["'\\]/g, '');
  }
  return '';
}

function timingSafeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

async function generateToken(user, pass) {
  const encoder = new TextEncoder();
  const data = encoder.encode(user + ':' + pass + ':cf_nav_secret');
  const hashBuffer = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(hashBuffer)).map(b => b.toString(16).padStart(2, '0')).join('');
}

function getCookie(request, name) {
  const cookieHeader = request.headers.get('Cookie');
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(';')) {
    const trimmed = part.trim();
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    if (trimmed.slice(0, eq) === name) return trimmed.slice(eq + 1);
  }
  return null;
}

async function isAuthenticated(request, env) {
  const user = (env.ADMIN_USER || 'admin').trim();
  const pass = (env.ADMIN_PASS || '').trim();
  if (!pass) return false;
  const expectedToken = await generateToken(user, pass);
  const token = getCookie(request, SESSION_COOKIE_NAME);
  return Boolean(token) && timingSafeEqual(token, expectedToken);
}

function getClientIp(request) {
  return request.headers.get('CF-Connecting-IP') ||
    (request.headers.get('X-Forwarded-For') || '').split(',')[0].trim() ||
    'unknown';
}

function normalizeData(raw) {
  const base = raw && typeof raw === 'object' ? raw : {};
  const groups = Array.isArray(base.groups) && base.groups.length > 0
    ? base.groups.map((g, idx) => ({
        id: g.id || ('g_' + idx + '_' + Date.now()),
        name: (g.name || 'APP').trim() || 'APP',
        items: Array.isArray(g.items) ? g.items.map((it, i) => ({
          id: it.id || ('i_' + idx + '_' + i + '_' + Date.now()),
          title: it.title || '未命名',
          url: it.url || 'https://example.com',
          desc: it.desc || '',
          icon: it.icon || ''
        })) : []
      }))
    : DEFAULT_DATA.groups;

  const activeGroupId = groups.some(g => g.id === base.activeGroupId)
    ? base.activeGroupId
    : groups[0].id;

  const opacityNum = Number(base.bgOpacity);
  const bgOpacity = Number.isFinite(opacityNum) ? Math.min(0.9, Math.max(0, opacityNum)) : 0.35;

  const colsNum = Number(base.colsPerRow);
  const colsPerRow = colsNum === 10 ? 10 : 8;

  const bgUrl = typeof base.bgUrl === 'string' ? sanitizeBgUrl(base.bgUrl) : DEFAULT_DATA.bgUrl;

  return {
    title: base.title || 'APP',
    bgUrl,
    bgOpacity,
    colsPerRow,
    activeGroupId,
    groups
  };
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname;
    const method = request.method;

    if (path === '/api/login' && method === 'POST') {
      const adminUser = (env.ADMIN_USER || 'admin').trim();
      const adminPass = (env.ADMIN_PASS || '').trim();
      if (!adminPass) {
        return new Response(JSON.stringify({ ok: false, error: '服务端未配置 ADMIN_PASS 环境变量，已拒绝登录' }), {
          status: 503,
          headers: { 'Content-Type': 'application/json' }
        });
      }

      const ip = getClientIp(request);
      const failKey = KV_LOGIN_FAIL_PREFIX + ip;
      const failCount = Number(await env['cf-nav-nav'].get(failKey)) || 0;

      if (failCount >= MAX_LOGIN_FAILS) {
        return new Response(JSON.stringify({ ok: false, error: '连续登录失败已达 3 次，当前 IP 已被永久锁定' }), {
          status: 403,
          headers: { 'Content-Type': 'application/json' }
        });
      }

      const body = await request.json().catch(() => ({}));
      const username = typeof body.username === 'string' ? body.username : '';
      const password = typeof body.password === 'string' ? body.password : '';

      const userOk = timingSafeEqual(username, adminUser);
      const passOk = timingSafeEqual(password, adminPass);

      if (userOk && passOk) {
        if (failCount > 0) {
          await env['cf-nav-nav'].delete(failKey);
        }
        const token = await generateToken(adminUser, adminPass);
        return new Response(JSON.stringify({ ok: true }), {
          headers: {
            'Content-Type': 'application/json',
            'Set-Cookie': SESSION_COOKIE_NAME + '=' + token + '; Path=/; HttpOnly; SameSite=Lax; Max-Age=604800'
          }
        });
      }

      const nextCount = failCount + 1;
      await env['cf-nav-nav'].put(failKey, String(nextCount));
      const remaining = Math.max(0, MAX_LOGIN_FAILS - nextCount);
      const msg = remaining === 0
        ? '连续登录失败已达 3 次，当前 IP 已被永久锁定'
        : ('用户名或密码错误（剩余 ' + remaining + ' 次机会）');

      return new Response(JSON.stringify({ ok: false, error: msg }), {
        status: remaining === 0 ? 403 : 401,
        headers: { 'Content-Type': 'application/json' }
      });
    }

    if (path === '/api/logout' && method === 'POST') {
      return new Response(JSON.stringify({ ok: true }), {
        headers: {
          'Content-Type': 'application/json',
          'Set-Cookie': SESSION_COOKIE_NAME + '=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0'
        }
      });
    }

    const authed = await isAuthenticated(request, env);

    if (path.startsWith('/api/') && !authed) {
      return new Response(JSON.stringify({ error: 'Unauthorized' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' }
      });
    }

    if (path === '/api/data') {
      if (method === 'GET') {
        let data = await env['cf-nav-nav'].get(KV_DATA_KEY, { type: 'json' });
        if (!data) {
          data = await env['cf-nav-nav'].get('nav_data_v1', { type: 'json' });
        }
        return new Response(JSON.stringify(normalizeData(data || DEFAULT_DATA)), {
          headers: { 'Content-Type': 'application/json' }
        });
      }
      if (method === 'POST') {
        const body = await request.json();
        const normalized = normalizeData(body);
        await env['cf-nav-nav'].put(KV_DATA_KEY, JSON.stringify(normalized));
        return new Response(JSON.stringify({ ok: true }), {
          headers: { 'Content-Type': 'application/json' }
        });
      }
    }

    if (path === '/api/webdav/config') {
      if (method === 'GET') {
        const cfg = await env['cf-nav-nav'].get(KV_WEBDAV_KEY, { type: 'json' });
        return new Response(JSON.stringify(cfg || { url: '', username: '', password: '', path: '/cf-sun-panel-backup.json' }), {
          headers: { 'Content-Type': 'application/json' }
        });
      }
      if (method === 'POST') {
        const cfg = await request.json();
        await env['cf-nav-nav'].put(KV_WEBDAV_KEY, JSON.stringify(cfg));
        return new Response(JSON.stringify({ ok: true }), {
          headers: { 'Content-Type': 'application/json' }
        });
      }
    }

    if (path === '/api/webdav/backup' && method === 'POST') {
      const cfg = await env['cf-nav-nav'].get(KV_WEBDAV_KEY, { type: 'json' });
      if (!cfg || !cfg.url) return new Response(JSON.stringify({ ok: false, error: '请先配置 WebDAV 地址' }), { status: 400 });
      const rawData = await env['cf-nav-nav'].get(KV_DATA_KEY, { type: 'json' }) || DEFAULT_DATA;
      const backupObj = normalizeData(rawData);
      delete backupObj.bgUrl;
      const data = JSON.stringify(backupObj);
      const targetUrl = cfg.url.replace(/\/$/, '') + (cfg.path.startsWith('/') ? cfg.path : '/' + cfg.path);
      const authHeader = 'Basic ' + btoa(cfg.username + ':' + cfg.password);
      try {
        const res = await fetch(targetUrl, {
          method: 'PUT',
          headers: { Authorization: authHeader, 'Content-Type': 'application/json' },
          body: data
        });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return new Response(JSON.stringify({ ok: true }), { headers: { 'Content-Type': 'application/json' } });
      } catch (e) {
        return new Response(JSON.stringify({ ok: false, error: 'WebDAV 上传失败: ' + e.message }), { status: 500 });
      }
    }

    if (path === '/api/webdav/restore' && method === 'POST') {
      const cfg = await env['cf-nav-nav'].get(KV_WEBDAV_KEY, { type: 'json' });
      if (!cfg || !cfg.url) return new Response(JSON.stringify({ ok: false, error: '请先配置 WebDAV 地址' }), { status: 400 });
      const targetUrl = cfg.url.replace(/\/$/, '') + (cfg.path.startsWith('/') ? cfg.path : '/' + cfg.path);
      const authHeader = 'Basic ' + btoa(cfg.username + ':' + cfg.password);
      try {
        const res = await fetch(targetUrl, {
          method: 'GET',
          headers: { Authorization: authHeader }
        });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const dataText = await res.text();
        const incoming = JSON.parse(dataText);
        if (typeof incoming.bgUrl !== 'string') {
          const current = await env['cf-nav-nav'].get(KV_DATA_KEY, { type: 'json' });
          incoming.bgUrl = (current && typeof current.bgUrl === 'string') ? current.bgUrl : DEFAULT_DATA.bgUrl;
        }
        const parsed = normalizeData(incoming);
        await env['cf-nav-nav'].put(KV_DATA_KEY, JSON.stringify(parsed));
        return new Response(JSON.stringify({ ok: true, data: parsed }), { headers: { 'Content-Type': 'application/json' } });
      } catch (e) {
        return new Response(JSON.stringify({ ok: false, error: 'WebDAV 恢复失败: ' + e.message }), { status: 500 });
      }
    }

    if (!authed) {
      return new Response(getLoginHTML(), { headers: { 'Content-Type': 'text/html;charset=UTF-8' } });
    }
    return new Response(getAppHTML(), { headers: { 'Content-Type': 'text/html;charset=UTF-8' } });
  }
};

function getLoginHTML() {
  return [
    '<!DOCTYPE html>',
    '<html lang="zh-CN">',
    '<head>',
    '  <meta charset="UTF-8">',
    '  <meta name="viewport" content="width=device-width, initial-scale=1.0">',
    '  <title>登录 - 导航面板</title>',
    '  <script src="https://cdn.tailwindcss.com"></script>',
    '</head>',
    '<body class="bg-slate-900 min-h-screen flex items-center justify-center bg-cover bg-center" style="background-image: url(\'https://images.unsplash.com/photo-1506744038136-46273834b3fb?auto=format&fit=crop&w=1920&q=80\')">',
    '  <div class="bg-white/15 backdrop-blur-xl border border-white/20 p-8 rounded-2xl shadow-2xl w-full max-w-sm text-white">',
    '    <h1 class="text-2xl font-bold text-center mb-6">欢迎回来</h1>',
    '    <form id="loginForm" class="space-y-4">',
    '      <div>',
    '        <label class="block text-sm mb-1 text-white/80">用户名</label>',
    '        <input type="text" id="username" required class="w-full px-4 py-2 rounded-lg bg-white/10 border border-white/20 focus:outline-none focus:ring-2 focus:ring-blue-400 text-white placeholder-white/50" placeholder="admin">',
    '      </div>',
    '      <div>',
    '        <label class="block text-sm mb-1 text-white/80">密码</label>',
    '        <input type="password" id="password" required class="w-full px-4 py-2 rounded-lg bg-white/10 border border-white/20 focus:outline-none focus:ring-2 focus:ring-blue-400 text-white placeholder-white/50" placeholder="••••••">',
    '      </div>',
    '      <p id="errMsg" class="text-red-300 text-sm hidden"></p>',
    '      <button type="submit" class="w-full py-2.5 rounded-lg bg-blue-600 hover:bg-blue-500 transition font-medium shadow-lg">登录</button>',
    '    </form>',
    '  </div>',
    '  <script>',
    '    document.getElementById("loginForm").onsubmit = async function(e) {',
    '      e.preventDefault();',
    '      var username = document.getElementById("username").value;',
    '      var password = document.getElementById("password").value;',
    '      var res = await fetch("/api/login", {',
    '        method: "POST",',
    '        headers: { "Content-Type": "application/json" },',
    '        body: JSON.stringify({ username: username, password: password })',
    '      });',
    '      if (res.ok) {',
    '        location.reload();',
    '      } else {',
    '        var d = await res.json();',
    '        var err = document.getElementById("errMsg");',
    '        err.textContent = d.error || "登录失败";',
    '        err.classList.remove("hidden");',
    '      }',
    '    };',
    '  </script>',
    '</body>',
    '</html>'
  ].join('\n');
}

function getAppHTML() {
  return [
    '<!DOCTYPE html>',
    '<html lang="zh-CN">',
    '<head>',
    '  <meta charset="UTF-8">',
    '  <meta name="viewport" content="width=device-width, initial-scale=1.0">',
    '  <title>APP</title>',
    '  <script src="https://cdn.tailwindcss.com"></script>',
    '  <style>',
    '    .glass { background: rgba(255, 255, 255, 0.14); backdrop-filter: blur(14px); border: 1px solid rgba(255, 255, 255, 0.18); }',
    '    .glass-dark { background: rgba(15, 23, 42, 0.88); backdrop-filter: blur(18px); border: 1px solid rgba(255, 255, 255, 0.14); }',
    '    .card-hover:hover { transform: translateY(-2px); background: rgba(255, 255, 255, 0.24); }',
    '    .card-dragging { opacity: 0.45; transform: scale(0.95); }',
    '    .card-drag-over { outline: 2px dashed rgba(96, 165, 250, 0.9); outline-offset: 2px; background: rgba(59, 130, 246, 0.22); }',
    '    .group-tab:hover .group-add-btn { opacity: 1; pointer-events: auto; }',
    '    .group-tab.active .group-add-btn { opacity: 0.75; pointer-events: auto; }',
    '    /* 紧凑卡片：相对原尺寸整体缩短约 1.5cm (~57px)，保持图标和标题清晰居中/紧凑 */',
    '    .nav-card { padding: 0.45rem 0.6rem; min-height: 2.8rem; max-width: 100%; }',
    '  </style>',
    '</head>',
    '<body class="min-h-screen bg-slate-900 text-white relative overflow-x-hidden">',
    '  <div id="bgLayer" class="fixed inset-0 bg-cover bg-center bg-no-repeat -z-20 transition-all duration-500"></div>',
    '  <div id="bgOverlay" class="fixed inset-0 -z-10 transition-opacity duration-300" style="background: rgba(15, 23, 42, 0.35);"></div>',
    '  <div class="min-h-screen flex flex-col">',
    '    <header class="px-6 py-4 flex justify-end items-center">',
    '      <div class="flex gap-2">',
    '        <button onclick="openModal(\'settingsModal\')" class="glass px-3 py-1.5 rounded-lg text-sm hover:bg-white/25 transition">⚙ 设置/备份</button>',
    '        <button onclick="logout()" class="glass px-3 py-1.5 rounded-lg text-sm hover:bg-red-500/50 transition">退出</button>',
    '      </div>',
    '    </header>',
    '    <section class="flex flex-col items-center justify-center mt-2 mb-8 px-4 select-none text-center">',
    '      <div id="clockTime" class="text-5xl sm:text-6xl font-light tracking-wider drop-shadow-lg tabular-nums">00:00:00</div>',
    '      <div id="clockDate" class="mt-2 text-sm sm:text-base text-white/80 tracking-wide drop-shadow"></div>',
    '    </section>',
    '    <nav id="groupsBar" class="flex flex-wrap items-center justify-center gap-2.5 px-6 mb-8"></nav>',
    '    <main class="flex-1 w-full max-w-6xl mx-auto px-4 pb-16">',
    '      <div id="cardsGrid" class="grid gap-3"></div>',
    '    </main>',
    '  </div>',
    '  <div id="contextMenu" class="hidden fixed z-50 glass-dark rounded-xl py-1.5 w-36 shadow-2xl text-sm">',
    '    <button onclick="editContextItem()" class="w-full text-left px-3.5 py-2 hover:bg-white/15 flex items-center gap-2">✏️ 编辑标签</button>',
    '    <button onclick="deleteContextItem()" class="w-full text-left px-3.5 py-2 hover:bg-red-500/30 text-red-300 flex items-center gap-2">🗑 删除标签</button>',
    '  </div>',
    '  <div id="itemModal" class="hidden fixed inset-0 bg-black/60 flex items-center justify-center p-4 z-50">',
    '    <div class="glass-dark rounded-2xl p-6 w-full max-w-md space-y-4">',
    '      <h2 id="itemModalTitle" class="text-lg font-bold">添加网站</h2>',
    '      <div>',
    '        <label class="block text-xs text-white/70 mb-1">所属分组</label>',
    '        <select id="itemGroupDropdown" class="w-full px-3 py-2 rounded-lg bg-slate-800 border border-white/20 text-sm"></select>',
    '      </div>',
    '      <input id="itemTitle" type="text" placeholder="网站名称" class="w-full px-3 py-2 rounded-lg bg-white/10 border border-white/20 text-sm">',
    '      <input id="itemUrl" type="url" placeholder="https://..." class="w-full px-3 py-2 rounded-lg bg-white/10 border border-white/20 text-sm">',
    '      <input id="itemDesc" type="text" placeholder="简短描述（可选）" class="w-full px-3 py-2 rounded-lg bg-white/10 border border-white/20 text-sm">',
    '      <input id="itemIcon" type="text" placeholder="图标 URL（留空自动获取）" class="w-full px-3 py-2 rounded-lg bg-white/10 border border-white/20 text-sm">',
    '      <div class="flex justify-end gap-2 pt-2">',
    '        <button onclick="closeModal(\'itemModal\')" class="px-4 py-2 rounded-lg bg-white/10 hover:bg-white/20 text-sm">取消</button>',
    '        <button onclick="saveItemModal()" class="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-sm">保存</button>',
    '      </div>',
    '    </div>',
    '  </div>',
    '  <div id="settingsModal" class="hidden fixed inset-0 bg-black/60 flex items-center justify-center p-4 z-50">',
    '    <div class="glass-dark rounded-2xl p-6 w-full max-w-lg space-y-5 max-h-[90vh] overflow-y-auto">',
    '      <div class="flex justify-between items-center">',
    '        <h2 class="text-lg font-bold">设置与数据备份</h2>',
    '        <button onclick="closeModal(\'settingsModal\')" class="text-white/60 hover:text-white">✕</button>',
    '      </div>',
    '      <div class="space-y-2.5 border-b border-white/10 pb-4">',
    '        <h3 class="text-sm font-semibold text-indigo-300">布局设置</h3>',
    '        <div class="flex items-center justify-between gap-3">',
    '          <span class="text-sm text-white/80">每行最多显示标签数</span>',
    '          <select id="cfgColsPerRow" onchange="previewCols(this.value)" class="px-3 py-1.5 rounded-lg bg-slate-800 border border-white/20 text-sm">',
    '            <option value="8">8 个 / 行</option>',
    '            <option value="10">10 个 / 行</option>',
    '          </select>',
    '        </div>',
    '        <button onclick="saveLayout()" class="px-3 py-1.5 rounded-lg bg-indigo-600 text-sm hover:bg-indigo-500">保存布局</button>',
    '      </div>',
    '      <div class="space-y-2.5 border-b border-white/10 pb-4">',
    '        <h3 class="text-sm font-semibold text-sky-300">分组管理</h3>',
    '        <div class="flex gap-2">',
    '          <input id="newGroupName" type="text" placeholder="新分组名称（如：工作、AI）" class="flex-1 px-3 py-1.5 rounded-lg bg-white/10 border border-white/20 text-sm">',
    '          <button onclick="addGroup()" class="px-3 py-1.5 rounded-lg bg-sky-600 text-sm hover:bg-sky-500">新增分组</button>',
    '        </div>',
    '        <div id="groupManageList" class="space-y-1.5 pt-1"></div>',
    '      </div>',
    '      <div class="space-y-2.5 border-b border-white/10 pb-4">',
    '        <h3 class="text-sm font-semibold text-blue-300">背景设置</h3>',
    '        <input id="cfgBgUrl" type="text" placeholder="背景图片 URL 或本地上传" class="w-full px-3 py-2 rounded-lg bg-white/10 border border-white/20 text-sm">',
    '        <div class="flex items-center gap-2">',
    '          <label class="px-3 py-1.5 rounded-lg bg-white/15 text-sm hover:bg-white/25 cursor-pointer">上传本地背景图<input type="file" accept="image/*" onchange="uploadLocalBg(event)" class="hidden"></label>',
    '          <span class="text-xs text-white/60">建议 &lt; 1.5MB 以免超出 KV 写入限制</span>',
    '        </div>',
    '        <div class="pt-1">',
    '          <div class="flex justify-between text-xs text-white/75 mb-1"><span>遮罩透明度</span><span id="opacityValue">35%</span></div>',
    '          <input id="cfgOpacity" type="range" min="0" max="0.9" step="0.05" value="0.35" oninput="previewOpacity(this.value)" class="w-full accent-blue-500">',
    '        </div>',
    '        <button onclick="saveAppearance()" class="px-3 py-1.5 rounded-lg bg-blue-600 text-sm hover:bg-blue-500">保存外观</button>',
    '      </div>',
    '      <div class="space-y-2 border-b border-white/10 pb-4">',
    '        <h3 class="text-sm font-semibold text-emerald-300">本地备份与恢复</h3>',
    '        <div class="flex gap-2">',
    '          <button onclick="exportLocal()" class="px-3 py-1.5 rounded-lg bg-emerald-600 text-sm hover:bg-emerald-500">导出 JSON</button>',
    '          <label class="px-3 py-1.5 rounded-lg bg-white/15 text-sm hover:bg-white/25 cursor-pointer">导入 JSON<input type="file" accept=".json" onchange="importLocal(event)" class="hidden"></label>',
    '        </div>',
    '      </div>',
    '      <div class="space-y-2">',
    '        <h3 class="text-sm font-semibold text-amber-300">WebDAV 备份与恢复</h3>',
    '        <input id="wdUrl" type="url" placeholder="WebDAV 地址 (如 https://dav.jianguoyun.com/dav/)" class="w-full px-3 py-1.5 rounded-lg bg-white/10 border border-white/20 text-sm">',
    '        <div class="grid grid-cols-2 gap-2">',
    '          <input id="wdUser" type="text" placeholder="账号" class="px-3 py-1.5 rounded-lg bg-white/10 border border-white/20 text-sm">',
    '          <input id="wdPass" type="password" placeholder="密码/应用授权码" class="px-3 py-1.5 rounded-lg bg-white/10 border border-white/20 text-sm">',
    '        </div>',
    '        <input id="wdPath" type="text" placeholder="备份文件路径 (/cf-sun-panel-backup.json)" class="w-full px-3 py-1.5 rounded-lg bg-white/10 border border-white/20 text-sm">',
    '        <div class="flex flex-wrap gap-2 pt-1">',
    '          <button onclick="saveWebDAV()" class="px-3 py-1.5 rounded-lg bg-white/15 text-sm hover:bg-white/25">保存配置</button>',
    '          <button onclick="webdavBackup()" class="px-3 py-1.5 rounded-lg bg-amber-600 text-sm hover:bg-amber-500">立即备份到 WebDAV</button>',
    '          <button onclick="webdavRestore()" class="px-3 py-1.5 rounded-lg bg-purple-600 text-sm hover:bg-purple-500">从 WebDAV 恢复</button>',
    '        </div>',
    '      </div>',
    '    </div>',
    '  </div>',
    '  <script>',
    '    var appData = { title: "APP", bgUrl: "", bgOpacity: 0.35, colsPerRow: 8, activeGroupId: "g_app", groups: [{ id: "g_app", name: "APP", items: [] }] };',
    '    var editingTarget = null;',
    '    var contextTarget = null;',
    '    var dragSrcIndex = null;',
    '    function safeBgUrl(url) {',
    '      if (typeof url !== "string") return "";',
    '      var t = url.trim();',
    '      if (!t) return "";',
    '      var l = t.toLowerCase();',
    '      if (l.indexOf("https://") === 0 || l.indexOf("http://") === 0 || l.indexOf("data:image/") === 0) {',
    '        return t.replace(/["\'\\\\]/g, "");',
    '      }',
    '      return "";',
    '    }',
    '    function pad2(n) { return String(n).padStart(2, "0"); }',
    '    function updateClock() {',
    '      var now = new Date();',
    '      document.getElementById("clockTime").textContent = pad2(now.getHours()) + ":" + pad2(now.getMinutes()) + ":" + pad2(now.getSeconds());',
    '      var weekdays = ["星期日", "星期一", "星期二", "星期三", "星期四", "星期五", "星期六"];',
    '      document.getElementById("clockDate").textContent = now.getFullYear() + "年" + (now.getMonth() + 1) + "月" + now.getDate() + "日 " + weekdays[now.getDay()];',
    '    }',
    '    async function init() {',
    '      updateClock();',
    '      setInterval(updateClock, 1000);',
    '      var res = await fetch("/api/data");',
    '      appData = await res.json();',
    '      if (!appData.groups || appData.groups.length === 0) appData.groups = [{ id: "g_app", name: "APP", items: [] }];',
    '      if (!appData.activeGroupId || !appData.groups.some(function(g) { return g.id === appData.activeGroupId; })) appData.activeGroupId = appData.groups[0].id;',
    '      if (appData.colsPerRow !== 10) appData.colsPerRow = 8;',
    '      render();',
    '      var wdRes = await fetch("/api/webdav/config");',
    '      var wd = await wdRes.json();',
    '      document.getElementById("wdUrl").value = wd.url || "";',
    '      document.getElementById("wdUser").value = wd.username || "";',
    '      document.getElementById("wdPass").value = wd.password || "";',
    '      document.getElementById("wdPath").value = wd.path || "/cf-sun-panel-backup.json";',
    '    }',
    '    function applyBackground() {',
    '      var bgLayer = document.getElementById("bgLayer");',
    '      var bgOverlay = document.getElementById("bgOverlay");',
    '      var cleanUrl = safeBgUrl(appData.bgUrl);',
    '      bgLayer.style.backgroundImage = cleanUrl ? "url(\\"" + cleanUrl + "\\")" : "none";',
    '      var op = Number.isFinite(Number(appData.bgOpacity)) ? Number(appData.bgOpacity) : 0.35;',
    '      bgOverlay.style.background = "rgba(15, 23, 42, " + op + ")";',
    '      document.getElementById("cfgBgUrl").value = cleanUrl;',
    '      document.getElementById("cfgOpacity").value = op;',
    '      document.getElementById("opacityValue").textContent = Math.round(op * 100) + "%";',
    '    }',
    '    function previewOpacity(val) {',
    '      var op = Number(val);',
    '      document.getElementById("bgOverlay").style.background = "rgba(15, 23, 42, " + op + ")";',
    '      document.getElementById("opacityValue").textContent = Math.round(op * 100) + "%";',
    '    }',
    '    function applyGridCols(cols) {',
    '      var grid = document.getElementById("cardsGrid");',
    '      var c = Number(cols) === 10 ? 10 : 8;',
    '      grid.className = "grid gap-2.5 grid-cols-2 sm:grid-cols-4 md:grid-cols-6 " + (c === 10 ? "lg:grid-cols-10" : "lg:grid-cols-8");',
    '      document.getElementById("cfgColsPerRow").value = String(c);',
    '    }',
    '    function previewCols(val) {',
    '      applyGridCols(val);',
    '    }',
    '    function saveLayout() {',
    '      appData.colsPerRow = Number(document.getElementById("cfgColsPerRow").value) === 10 ? 10 : 8;',
    '      saveData();',
    '      alert("布局设置已保存（每行最多 " + appData.colsPerRow + " 个标签）");',
    '    }',
    '    function renderGroupsBar() {',
    '      var bar = document.getElementById("groupsBar");',
    '      bar.innerHTML = "";',
    '      appData.groups.forEach(function(g, gi) {',
    '        var isActive = g.id === appData.activeGroupId;',
    '        var wrap = document.createElement("div");',
    '        wrap.className = "group-tab " + (isActive ? "active glass bg-white/25 ring-1 ring-white/40" : "glass hover:bg-white/20") + " relative flex items-center gap-1.5 px-4 py-1.5 rounded-full text-sm transition cursor-pointer";',
    '        wrap.onclick = function() { appData.activeGroupId = g.id; renderCards(); renderGroupsBar(); saveData(false); };',
    '        var label = document.createElement("span");',
    '        label.textContent = g.name;',
    '        label.className = "font-medium";',
    '        var addBtn = document.createElement("button");',
    '        addBtn.type = "button";',
    '        addBtn.title = "向 " + g.name + " 添加网址";',
    '        addBtn.textContent = "+";',
    '        addBtn.className = "group-add-btn opacity-0 pointer-events-none ml-0.5 w-5 h-5 rounded-full bg-blue-500/80 hover:bg-blue-400 text-white text-xs flex items-center justify-center transition-opacity duration-150";',
    '        addBtn.onclick = function(e) { e.stopPropagation(); openAddItemModal(gi); };',
    '        wrap.appendChild(label);',
    '        wrap.appendChild(addBtn);',
    '        bar.appendChild(wrap);',
    '      });',
    '    }',
    '    function renderCards() {',
    '      var grid = document.getElementById("cardsGrid");',
    '      applyGridCols(appData.colsPerRow);',
    '      grid.innerHTML = "";',
    '      var gi = Math.max(0, appData.groups.findIndex(function(g) { return g.id === appData.activeGroupId; }));',
    '      var group = appData.groups[gi];',
    '      if (!group) return;',
    '      group.items.forEach(function(item, ii) {',
    '        var icon = item.icon || ("https://www.google.com/s2/favicons?domain=" + encodeURIComponent(item.url) + "&sz=64");',
    '        var a = document.createElement("a");',
    '        a.href = item.url;',
    '        a.target = "_blank";',
    '        a.rel = "noopener noreferrer";',
    '        a.draggable = true;',
    '        a.dataset.index = String(ii);',
    '        a.className = "glass card-hover nav-card rounded-xl flex items-center gap-2 transition duration-150 min-w-0 select-none cursor-pointer";',
    '        a.oncontextmenu = function(e) { e.preventDefault(); showContextMenu(e.clientX, e.clientY, gi, ii); };',
    '        a.ondragstart = function(e) {',
    '          dragSrcIndex = ii;',
    '          a.classList.add("card-dragging");',
    '          if (e.dataTransfer) {',
    '            e.dataTransfer.effectAllowed = "move";',
    '            e.dataTransfer.setData("text/plain", String(ii));',
    '          }',
    '        };',
    '        a.ondragend = function() {',
    '          dragSrcIndex = null;',
    '          a.classList.remove("card-dragging");',
    '          var all = grid.querySelectorAll(".card-drag-over");',
    '          for (var k = 0; k < all.length; k++) all[k].classList.remove("card-drag-over");',
    '        };',
    '        a.ondragover = function(e) {',
    '          e.preventDefault();',
    '          if (e.dataTransfer) e.dataTransfer.dropEffect = "move";',
    '          if (dragSrcIndex !== null && dragSrcIndex !== ii) a.classList.add("card-drag-over");',
    '        };',
    '        a.ondragleave = function() {',
    '          a.classList.remove("card-drag-over");',
    '        };',
    '        a.ondrop = function(e) {',
    '          e.preventDefault();',
    '          e.stopPropagation();',
    '          a.classList.remove("card-drag-over");',
    '          var fromIdx = dragSrcIndex;',
    '          if (fromIdx === null && e.dataTransfer) fromIdx = Number(e.dataTransfer.getData("text/plain"));',
    '          if (!Number.isInteger(fromIdx) || fromIdx === ii || fromIdx < 0 || fromIdx >= group.items.length) return;',
    '          var moved = group.items.splice(fromIdx, 1)[0];',
    '          group.items.splice(ii, 0, moved);',
    '          renderCards();',
    '          saveData(false);',
    '        };',
    '        var img = document.createElement("img");',
    '        img.src = icon;',
    '        img.draggable = false;',
    '        img.onerror = function() { this.src = "https://www.google.com/favicon.ico"; };',
    '        img.className = "w-6 h-6 rounded-md object-contain bg-white/10 p-0.5 shrink-0";',
    '        var textWrap = document.createElement("div");',
    '        textWrap.className = "min-w-0 flex-1";',
    '        var titleEl = document.createElement("div");',
    '        titleEl.textContent = item.title;',
    '        titleEl.className = "text-xs font-medium truncate";',
    '        textWrap.appendChild(titleEl);',
    '        a.appendChild(img);',
    '        a.appendChild(textWrap);',
    '        grid.appendChild(a);',
    '      });',
    '    }',
    '    function renderGroupManageList() {',
    '      var list = document.getElementById("groupManageList");',
    '      list.innerHTML = "";',
    '      appData.groups.forEach(function(g, gi) {',
    '        var row = document.createElement("div");',
    '        row.className = "flex items-center justify-between bg-white/10 px-3 py-1.5 rounded-lg text-sm";',
    '        var nameSpan = document.createElement("span");',
    '        nameSpan.textContent = g.name + " (" + g.items.length + ")";',
    '        var actions = document.createElement("div");',
    '        actions.className = "flex gap-2";',
    '        var renameBtn = document.createElement("button");',
    '        renameBtn.textContent = "重命名";',
    '        renameBtn.className = "text-xs text-sky-300 hover:underline";',
    '        renameBtn.onclick = function() {',
    '          var next = prompt("输入新的分组名称：", g.name);',
    '          if (next && next.trim()) { g.name = next.trim(); saveData(); }',
    '        };',
    '        actions.appendChild(renameBtn);',
    '        if (appData.groups.length > 1) {',
    '          var delBtn = document.createElement("button");',
    '          delBtn.textContent = "删除";',
    '          delBtn.className = "text-xs text-red-300 hover:underline";',
    '          delBtn.onclick = function() {',
    '            if (!confirm("确定删除分组“" + g.name + "”及其下所有网址？")) return;',
    '            appData.groups.splice(gi, 1);',
    '            if (!appData.groups.some(function(x) { return x.id === appData.activeGroupId; })) appData.activeGroupId = appData.groups[0].id;',
    '            saveData();',
    '          };',
    '          actions.appendChild(delBtn);',
    '        }',
    '        row.appendChild(nameSpan);',
    '        row.appendChild(actions);',
    '        list.appendChild(row);',
    '      });',
    '    }',
    '    function render() {',
    '      var activeGroup = appData.groups.find(function(g) { return g.id === appData.activeGroupId; }) || appData.groups[0];',
    '      document.title = activeGroup ? activeGroup.name : "APP";',
    '      applyBackground();',
    '      renderGroupsBar();',
    '      renderCards();',
    '      renderGroupManageList();',
    '    }',
    '    async function saveData(shouldRender) {',
    '      if (shouldRender === undefined) shouldRender = true;',
    '      await fetch("/api/data", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(appData) });',
    '      if (shouldRender) render();',
    '    }',
    '    function populateGroupDropdown(selectedGi) {',
    '      var sel = document.getElementById("itemGroupDropdown");',
    '      sel.innerHTML = "";',
    '      appData.groups.forEach(function(g, idx) {',
    '        var opt = document.createElement("option");',
    '        opt.value = String(idx);',
    '        opt.textContent = g.name;',
    '        if (idx === selectedGi) opt.selected = true;',
    '        sel.appendChild(opt);',
    '      });',
    '    }',
    '    function openAddItemModal(gi) {',
    '      editingTarget = null;',
    '      document.getElementById("itemModalTitle").textContent = "添加网站";',
    '      populateGroupDropdown(gi);',
    '      document.getElementById("itemTitle").value = "";',
    '      document.getElementById("itemUrl").value = "";',
    '      document.getElementById("itemDesc").value = "";',
    '      document.getElementById("itemIcon").value = "";',
    '      openModal("itemModal");',
    '    }',
    '    function showContextMenu(x, y, gi, ii) {',
    '      contextTarget = { groupIdx: gi, itemIdx: ii };',
    '      var menu = document.getElementById("contextMenu");',
    '      menu.style.left = Math.min(x, window.innerWidth - 160) + "px";',
    '      menu.style.top = Math.min(y, window.innerHeight - 100) + "px";',
    '      menu.classList.remove("hidden");',
    '    }',
    '    function hideContextMenu() { document.getElementById("contextMenu").classList.add("hidden"); }',
    '    function editContextItem() {',
    '      hideContextMenu();',
    '      if (!contextTarget) return;',
    '      var item = appData.groups[contextTarget.groupIdx] && appData.groups[contextTarget.groupIdx].items[contextTarget.itemIdx];',
    '      if (!item) return;',
    '      editingTarget = { groupIdx: contextTarget.groupIdx, itemIdx: contextTarget.itemIdx };',
    '      document.getElementById("itemModalTitle").textContent = "编辑标签";',
    '      populateGroupDropdown(contextTarget.groupIdx);',
    '      document.getElementById("itemTitle").value = item.title || "";',
    '      document.getElementById("itemUrl").value = item.url || "";',
    '      document.getElementById("itemDesc").value = item.desc || "";',
    '      document.getElementById("itemIcon").value = item.icon || "";',
    '      openModal("itemModal");',
    '    }',
    '    function deleteContextItem() {',
    '      hideContextMenu();',
    '      if (!contextTarget) return;',
    '      var item = appData.groups[contextTarget.groupIdx] && appData.groups[contextTarget.groupIdx].items[contextTarget.itemIdx];',
    '      if (!item) return;',
    '      if (!confirm("确定删除标签“" + item.title + "”？")) return;',
    '      appData.groups[contextTarget.groupIdx].items.splice(contextTarget.itemIdx, 1);',
    '      saveData();',
    '    }',
    '    function saveItemModal() {',
    '      var targetGi = Number(document.getElementById("itemGroupDropdown").value);',
    '      var title = document.getElementById("itemTitle").value.trim();',
    '      var url = document.getElementById("itemUrl").value.trim();',
    '      var desc = document.getElementById("itemDesc").value.trim();',
    '      var icon = document.getElementById("itemIcon").value.trim();',
    '      if (!title || !url) return alert("请填写名称和网址");',
    '      var newItem = { id: editingTarget ? appData.groups[editingTarget.groupIdx].items[editingTarget.itemIdx].id : ("i_" + Date.now()), title: title, url: url, desc: desc, icon: icon };',
    '      if (editingTarget) { appData.groups[editingTarget.groupIdx].items.splice(editingTarget.itemIdx, 1); appData.groups[targetGi].items.push(newItem); }',
    '      else { appData.groups[targetGi].items.push(newItem); }',
    '      appData.activeGroupId = appData.groups[targetGi].id;',
    '      closeModal("itemModal");',
    '      saveData();',
    '    }',
    '    function addGroup() {',
    '      var name = document.getElementById("newGroupName").value.trim();',
    '      if (!name) return alert("请输入分组名称");',
    '      var g = { id: "g_" + Date.now(), name: name, items: [] };',
    '      appData.groups.push(g);',
    '      appData.activeGroupId = g.id;',
    '      document.getElementById("newGroupName").value = "";',
    '      saveData();',
    '    }',
    '    function uploadLocalBg(e) {',
    '      var file = e.target.files[0];',
    '      if (!file) return;',
    '      if (file.size > 1.5 * 1024 * 1024) alert("图片超过 1.5MB，建议使用更小的图片或压缩后再上传。");',
    '      var reader = new FileReader();',
    '      reader.onload = function(ev) { appData.bgUrl = safeBgUrl(ev.target.result); applyBackground(); };',
    '      reader.readAsDataURL(file);',
    '    }',
    '    function saveAppearance() {',
    '      appData.bgUrl = safeBgUrl(document.getElementById("cfgBgUrl").value);',
    '      appData.bgOpacity = Number(document.getElementById("cfgOpacity").value);',
    '      saveData();',
    '      alert("背景设置已保存");',
    '    }',
    '    function exportLocal() {',
    '      var backupData = Object.assign({}, appData);',
    '      delete backupData.bgUrl;',
    '      var blob = new Blob([JSON.stringify(backupData, null, 2)], { type: "application/json" });',
    '      var a = document.createElement("a");',
    '      a.href = URL.createObjectURL(blob);',
    '      a.download = "cf-sun-panel-backup.json";',
    '      a.click();',
    '    }',
    '    function importLocal(e) {',
    '      var file = e.target.files[0];',
    '      if (!file) return;',
    '      var reader = new FileReader();',
    '      reader.onload = async function(ev) {',
    '        try { var imported = JSON.parse(ev.target.result); if (typeof imported.bgUrl !== "string") { imported.bgUrl = appData.bgUrl || ""; } appData = imported; await saveData(); alert("本地导入成功！（已保留当前背景图）"); } catch (err) { alert("JSON 格式错误"); }',
    '      };',
    '      reader.readAsText(file);',
    '    }',
    '    async function saveWebDAV() {',
    '      var cfg = { url: document.getElementById("wdUrl").value.trim(), username: document.getElementById("wdUser").value.trim(), password: document.getElementById("wdPass").value, path: document.getElementById("wdPath").value.trim() || "/cf-sun-panel-backup.json" };',
    '      await fetch("/api/webdav/config", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(cfg) });',
    '      alert("WebDAV 配置已保存");',
    '    }',
    '    async function webdavBackup() {',
    '      var res = await fetch("/api/webdav/backup", { method: "POST" });',
    '      var d = await res.json();',
    '      alert(d.ok ? "WebDAV 备份成功！" : d.error);',
    '    }',
    '    async function webdavRestore() {',
    '      if (!confirm("恢复将覆盖当前面板数据，确定继续？")) return;',
    '      var res = await fetch("/api/webdav/restore", { method: "POST" });',
    '      var d = await res.json();',
    '      if (d.ok) { appData = d.data; render(); alert("WebDAV 恢复成功！"); } else { alert(d.error); }',
    '    }',
    '    async function logout() { await fetch("/api/logout", { method: "POST" }); location.reload(); }',
    '    function openModal(id) { document.getElementById(id).classList.remove("hidden"); }',
    '    function closeModal(id) { document.getElementById(id).classList.add("hidden"); }',
    '    document.addEventListener("click", function(e) { if (!e.target.closest("#contextMenu")) hideContextMenu(); });',
    '    init();',
    '  </script>',
    '</body>',
    '</html>'
  ].join('\n');
}
