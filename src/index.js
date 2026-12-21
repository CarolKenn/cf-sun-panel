/**
 * CF-Sun-Panel: 轻量级网址导航面板 (Cloudflare Workers + KV)
 */

const SESSION_COOKIE_NAME = 'cf_nav_session';
const KV_DATA_KEY = 'nav_data_v2';
const KV_WEBDAV_KEY = 'webdav_config_v1';

// 默认初始数据（默认分组为 APP）
const DEFAULT_DATA = {
  title: 'APP',
  bgUrl: 'https://images.unsplash.com/photo-1506744038136-46273834b3fb?auto=format&fit=crop&w=1920&q=80',
  bgOpacity: 0.35,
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

async function generateToken(user, pass) {
  const encoder = new TextEncoder();
  const data = encoder.encode(user + ':' + pass + ':cf_nav_secret');
  const hashBuffer = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(hashBuffer)).map(b => b.toString(16).padStart(2, '0')).join('');
}

function getCookie(request, name) {
  const cookieHeader = request.headers.get('Cookie');
  if (!cookieHeader) return null;
  const cookies = cookieHeader.split(';');
  for (let cookie of cookies) {
    const [k, v] = cookie.trim().split('=');
    if (k === name) return v;
  }
  return null;
}

async function isAuthenticated(request, env) {
  const user = (env.ADMIN_USER || 'admin').trim();
  const pass = (env.ADMIN_PASS || '123456').trim();
  const expectedToken = await generateToken(user, pass);
  const token = getCookie(request, SESSION_COOKIE_NAME);
  return token === expectedToken;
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

  return {
    title: base.title || 'APP',
    bgUrl: typeof base.bgUrl === 'string' ? base.bgUrl : DEFAULT_DATA.bgUrl,
    bgOpacity,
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
      const { username, password } = await request.json();
      const adminUser = (env.ADMIN_USER || 'admin').trim();
      const adminPass = (env.ADMIN_PASS || '123456').trim();
      if (username === adminUser && password === adminPass) {
        const token = await generateToken(adminUser, adminPass);
        return new Response(JSON.stringify({ ok: true }), {
          headers: {
            'Content-Type': 'application/json',
            'Set-Cookie': SESSION_COOKIE_NAME + '=' + token + '; Path=/; HttpOnly; SameSite=Lax; Max-Age=604800'
          }
        });
      }
      return new Response(JSON.stringify({ ok: false, error: '用户名或密码错误' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' }
      });
    }

    if (path === '/api/logout' && method === 'POST') {
      return new Response(JSON.stringify({ ok: true }), {
        headers: {
          'Content-Type': 'application/json',
          'Set-Cookie': SESSION_COOKIE_NAME + '=; Path=/; HttpOnly; Max-Age=0'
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
        let data = await env.NAV_KV.get(KV_DATA_KEY, { type: 'json' });
        if (!data) {
          data = await env.NAV_KV.get('nav_data_v1', { type: 'json' });
        }
        return new Response(JSON.stringify(normalizeData(data || DEFAULT_DATA)), {
          headers: { 'Content-Type': 'application/json' }
        });
      }
      if (method === 'POST') {
        const body = await request.json();
        const normalized = normalizeData(body);
        await env.NAV_KV.put(KV_DATA_KEY, JSON.stringify(normalized));
        return new Response(JSON.stringify({ ok: true }), {
          headers: { 'Content-Type': 'application/json' }
        });
      }
    }

    if (path === '/api/webdav/config') {
      if (method === 'GET') {
        const cfg = await env.NAV_KV.get(KV_WEBDAV_KEY, { type: 'json' });
        return new Response(JSON.stringify(cfg || { url: '', username: '', password: '', path: '/cf-sun-panel-backup.json' }), {
          headers: { 'Content-Type': 'application/json' }
        });
      }
      if (method === 'POST') {
        const cfg = await request.json();
        await env.NAV_KV.put(KV_WEBDAV_KEY, JSON.stringify(cfg));
        return new Response(JSON.stringify({ ok: true }), {
          headers: { 'Content-Type': 'application/json' }
        });
      }
    }

    if (path === '/api/webdav/backup' && method === 'POST') {
      const cfg = await env.NAV_KV.get(KV_WEBDAV_KEY, { type: 'json' });
      if (!cfg || !cfg.url) return new Response(JSON.stringify({ ok: false, error: '请先配置 WebDAV 地址' }), { status: 400 });
      const data = await env.NAV_KV.get(KV_DATA_KEY) || JSON.stringify(DEFAULT_DATA);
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
      const cfg = await env.NAV_KV.get(KV_WEBDAV_KEY, { type: 'json' });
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
        const parsed = normalizeData(JSON.parse(dataText));
        await env.NAV_KV.put(KV_DATA_KEY, JSON.stringify(parsed));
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
  return '<!DOCTYPE html>' +
    '<html lang="zh-CN">' +
    '<head>' +
    '<meta charset="UTF-8">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1.0">' +
    '<title>登录 - 导航面板</title>' +
    '<script src="https://cdn.tailwindcss.com"></script>' +
    '</head>' +
    '<body class="bg-slate-900 min-h-screen flex items-center justify-center bg-cover bg-center" style="background-image: url(\'https://images.unsplash.com/photo-1506744038136-46273834b3fb?auto=format&fit=crop&w=1920&q=80\')">' +
    '<div class="bg-white/15 backdrop-blur-xl border border-white/20 p-8 rounded-2xl shadow-2xl w-full max-w-sm text-white">' +
    '<h1 class="text-2xl font-bold text-center mb-6">欢迎回来</h1>' +
    '<form id="loginForm" class="space-y-4">' +
    '<div>' +
    '<label class="block text-sm mb-1 text-white/80">用户名</label>' +
    '<input type="text" id="username" required class="w-full px-4 py-2 rounded-lg bg-white/10 border border-white/20 focus:outline-none focus:ring-2 focus:ring-blue-400 text-white placeholder-white/50" placeholder="admin">' +
    '</div>' +
    '<div>' +
    '<label class="block text-sm mb-1 text-white/80">密码</label>' +
    '<input type="password" id="password" required class="w-full px-4 py-2 rounded-lg bg-white/10 border border-white/20 focus:outline-none focus:ring-2 focus:ring-blue-400 text-white placeholder-white/50" placeholder="••••••">' +
    '</div>' +
    '<p id="errMsg" class="text-red-300 text-sm hidden"></p>' +
    '<button type="submit" class="w-full py-2.5 rounded-lg bg-blue-600 hover:bg-blue-500 transition font-medium shadow-lg">登录</button>' +
    '</form>' +
    '</div>' +
    '<script>' +
    'document.getElementById("loginForm").onsubmit = async function(e) {' +
    '  e.preventDefault();' +
    '  const username = document.getElementById("username").value;' +
    '  const password = document.getElementById("password").value;' +
    '  const res = await fetch("/api/login", {' +
    '    method: "POST",' +
    '    headers: { "Content-Type": "application/json" },' +
    '    body: JSON.stringify({ username: username, password: password })' +
    '  });' +
    '  if (res.ok) {' +
    '    location.reload();' +
    '  } else {' +
    '    const d = await res.json();' +
    '    const err = document.getElementById("errMsg");' +
    '    err.textContent = d.error || "登录失败";' +
    '    err.classList.remove("hidden");' +
    '  }' +
    '};' +
    '</script>' +
    '</body>' +
    '</html>';
}

function getAppHTML() {
  return '<!DOCTYPE html>' +
    '<html lang="zh-CN">' +
    '<head>' +
    '<meta charset="UTF-8">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1.0">' +
    '<title>APP</title>' +
    '<script src="https://cdn.tailwindcss.com"></script>' +
    '<style>' +
    '.glass { background: rgba(255, 255, 255, 0.14); backdrop-filter: blur(14px); border: 1px solid rgba(255, 255, 255, 0.18); }' +
    '.glass-dark { background: rgba(15, 23, 42, 0.88); backdrop-filter: blur(18px); border: 1px solid rgba(255, 255, 255, 0.14); }' +
    '.card-hover:hover { transform: translateY(-2px); background: rgba(255, 255, 255, 0.24); }' +
    '.group-tab:hover .group-add-btn { opacity: 1; pointer-events: auto; }' +
    '.group-tab.active .group-add-btn { opacity: 0.75; pointer-events: auto; }' +
    '</style>' +
    '</head>' +
    '<body class="min-h-screen bg-slate-900 text-white relative overflow-x-hidden">' +
    '<div id="bgLayer" class="fixed inset-0 bg-cover bg-center bg-no-repeat -z-20 transition-all duration-500"></div>' +
    '<div id="bgOverlay" class="fixed inset-0 -z-10 transition-opacity duration-300" style="background: rgba(15, 23, 42, 0.35);"></div>' +
    '<div class="min-h-screen flex flex-col">' +
    '<header class="px-6 py-4 flex justify-end items-center">' +
    '<div class="flex gap-2">' +
    '<button onclick="openModal(\'settingsModal\')" class="glass px-3 py-1.5 rounded-lg text-sm hover:bg-white/25 transition">⚙ 设置/备份</button>' +
    '<button onclick="logout()" class="glass px-3 py-1.5 rounded-lg text-sm hover:bg-red-500/50 transition">退出</button>' +
    '</div>' +
    '</header>' +
    '<section class="flex flex-col items-center justify-center mt-2 mb-8 px-4 select-none text-center">' +
    '<div id="clockTime" class="text-5xl sm:text-6xl font-light tracking-wider drop-shadow-lg tabular-nums">00:00:00</div>' +
    '<div id="clockDate" class="mt-2 text-sm sm:text-base text-white/80 tracking-wide drop-shadow"></div>' +
    '</section>' +
    '<nav id="groupsBar" class="flex flex-wrap items-center justify-center gap-2.5 px-6 mb-8"></nav>' +
    '<main class="flex-1 w-full max-w-6xl mx-auto px-6 pb-16">' +
    '<div id="cardsGrid" class="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-3.5"></div>' +
    '</main>' +
    '</div>' +
    '<div id="contextMenu" class="hidden fixed z-50 glass-dark rounded-xl py-1.5 w-36 shadow-2xl text-sm">' +
    '<button onclick="editContextItem()" class="w-full text-left px-3.5 py-2 hover:bg-white/15 flex items-center gap-2">✏️ 编辑标签</button>' +
    '<button onclick="deleteContextItem()" class="w-full text-left px-3.5 py-2 hover:bg-red-500/30 text-red-300 flex items-center gap-2">🗑 删除标签</button>' +
    '</div>' +
    '<div id="itemModal" class="hidden fixed inset-0 bg-black/60 flex items-center justify-center p-4 z-50">' +
    '<div class="glass-dark rounded-2xl p-6 w-full max-w-md space-y-4">' +
    '<h2 id="itemModalTitle" class="text-lg font-bold">添加网站</h2>' +
    '<div>' +
    '<label class="block text-xs text-white/70 mb-1">所属分组</label>' +
    '<select id="itemGroupDropdown" class="w-full px-3 py-2 rounded-lg bg-slate-800 border border-white/20 text-sm"></select>' +
    '</div>' +
    '<input id="itemTitle" type="text" placeholder="网站名称" class="w-full px-3 py-2 rounded-lg bg-white/10 border border-white/20 text-sm">' +
    '<input id="itemUrl" type="url" placeholder="https://..." class="w-full px-3 py-2 rounded-lg bg-white/10 border border-white/20 text-sm">' +
    '<input id="itemDesc" type="text" placeholder="简短描述（可选）" class="w-full px-3 py-2 rounded-lg bg-white/10 border border-white/20 text-sm">' +
    '<input id="itemIcon" type="text" placeholder="图标 URL（留空自动获取）" class="w-full px-3 py-2 rounded-lg bg-white/10 border border-white/20 text-sm">' +
    '<div class="flex justify-end gap-2 pt-2">' +
    '<button onclick="closeModal(\'itemModal\')" class="px-4 py-2 rounded-lg bg-white/10 hover:bg-white/20 text-sm">取消</button>' +
    '<button onclick="saveItemModal()" class="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-sm">保存</button>' +
    '</div>' +
    '</div>' +
    '</div>' +
    '<div id="settingsModal" class="hidden fixed inset-0 bg-black/60 flex items-center justify-center p-4 z-50">' +
    '<div class="glass-dark rounded-2xl p-6 w-full max-w-lg space-y-5 max-h-[90vh] overflow-y-auto">' +
    '<div class="flex justify-between items-center">' +
    '<h2 class="text-lg font-bold">设置与数据备份</h2>' +
    '<button onclick="closeModal(\'settingsModal\')" class="text-white/60 hover:text-white">✕</button>' +
    '</div>' +
    '<div class="space-y-2.5 border-b border-white/10 pb-4">' +
    '<h3 class="text-sm font-semibold text-sky-300">分组管理</h3>' +
    '<div class="flex gap-2">' +
    '<input id="newGroupName" type="text" placeholder="新分组名称（如：工作、AI）" class="flex-1 px-3 py-1.5 rounded-lg bg-white/10 border border-white/20 text-sm">' +
    '<button onclick="addGroup()" class="px-3 py-1.5 rounded-lg bg-sky-600 text-sm hover:bg-sky-500">新增分组</button>' +
    '</div>' +
    '<div id="groupManageList" class="space-y-1.5 pt-1"></div>' +
    '</div>' +
    '<div class="space-y-2.5 border-b border-white/10 pb-4">' +
    '<h3 class="text-sm font-semibold text-blue-300">背景设置</h3>' +
    '<input id="cfgBgUrl" type="text" placeholder="背景图片 URL 或本地上传" class="w-full px-3 py-2 rounded-lg bg-white/10 border border-white/20 text-sm">' +
    '<div class="flex items-center gap-2">' +
    '<label class="px-3 py-1.5 rounded-lg bg-white/15 text-sm hover:bg-white/25 cursor-pointer">上传本地背景图<input type="file" accept="image/*" onchange="uploadLocalBg(event)" class="hidden"></label>' +
    '<span class="text-xs text-white/60">建议 < 1.5MB 以免超出 KV 写入限制</span>' +
    '</div>' +
    '<div class="pt-1">' +
    '<div class="flex justify-between text-xs text-white/75 mb-1"><span>遮罩透明度</span><span id="opacityValue">35%</span></div>' +
    '<input id="cfgOpacity" type="range" min="0" max="0.9" step="0.05" value="0.35" oninput="previewOpacity(this.value)" class="w-full accent-blue-500">' +
    '</div>' +
    '<button onclick="saveAppearance()" class="px-3 py-1.5 rounded-lg bg-blue-600 text-sm hover:bg-blue-500">保存外观</button>' +
    '</div>' +
    '<div class="space-y-2 border-b border-white/10 pb-4">' +
    '<h3 class="text-sm font-semibold text-emerald-300">本地备份与恢复</h3>' +
    '<div class="flex gap-2">' +
    '<button onclick="exportLocal()" class="px-3 py-1.5 rounded-lg bg-emerald-600 text-sm hover:bg-emerald-500">导出 JSON</button>' +
    '<label class="px-3 py-1.5 rounded-lg bg-white/15 text-sm hover:bg-white/25 cursor-pointer">导入 JSON<input type="file" accept=".json" onchange="importLocal(event)" class="hidden"></label>' +
    '</div>' +
    '</div>' +
    '<div class="space-y-2">' +
    '<h3 class="text-sm font-semibold text-amber-300">WebDAV 备份与恢复</h3>' +
    '<input id="wdUrl" type="url" placeholder="WebDAV 地址 (如 https://dav.jianguoyun.com/dav/)" class="w-full px-3 py-1.5 rounded-lg bg-white/10 border border-white/20 text-sm">' +
    '<div class="grid grid-cols-2 gap-2">' +
    '<input id="wdUser" type="text" placeholder="账号" class="px-3 py-1.5 rounded-lg bg-white/10 border border-white/20 text-sm">' +
    '<input id="wdPass" type="password" placeholder="密码/应用授权码" class="px-3 py-1.5 rounded-lg bg-white/10 border border-white/20 text-sm">' +
    '</div>' +
    '<input id="wdPath" type="text" placeholder="备份文件路径 (/cf-sun-panel-backup.json)" class="w-full px-3 py-1.5 rounded-lg bg-white/10 border border-white/20 text-sm">' +
    '<div class="flex flex-wrap gap-2 pt-1">' +
    '<button onclick="saveWebDAV()" class="px-3 py-1.5 rounded-lg bg-white/15 text-sm hover:bg-white/25">保存配置</button>' +
    '<button onclick="webdavBackup()" class="px-3 py-1.5 rounded-lg bg-amber-600 text-sm hover:bg-amber-500">立即备份到 WebDAV</button>' +
    '<button onclick="webdavRestore()" class="px-3 py-1.5 rounded-lg bg-purple-600 text-sm hover:bg-purple-500">从 WebDAV 恢复</button>' +
    '</div>' +
    '</div>' +
    '</div>' +
    '</div>' +
    '<script>' +
    'let appData = { title: "APP", bgUrl: "", bgOpacity: 0.35, activeGroupId: "g_app", groups: [{ id: "g_app", name: "APP", items: [] }] };' +
    'let editingTarget = null;' +
    'let contextTarget = null;' +
    'function pad2(n) { return String(n).padStart(2, "0"); }' +
    'function updateClock() {' +
    '  const now = new Date();' +
    '  document.getElementById("clockTime").textContent = pad2(now.getHours()) + ":" + pad2(now.getMinutes()) + ":" + pad2(now.getSeconds());' +
    '  const weekdays = ["星期日", "星期一", "星期二", "星期三", "星期四", "星期五", "星期六"];' +
    '  document.getElementById("clockDate").textContent = now.getFullYear() + "年" + (now.getMonth() + 1) + "月" + now.getDate() + "日 " + weekdays[now.getDay()];' +
    '}' +
    'async function init() {' +
    '  updateClock();' +
    '  setInterval(updateClock, 1000);' +
    '  const res = await fetch("/api/data");' +
    '  appData = await res.json();' +
    '  if (!appData.groups || appData.groups.length === 0) appData.groups = [{ id: "g_app", name: "APP", items: [] }];' +
    '  if (!appData.activeGroupId || !appData.groups.some(function(g) { return g.id === appData.activeGroupId; })) appData.activeGroupId = appData.groups[0].id;' +
    '  render();' +
    '  const wdRes = await fetch("/api/webdav/config");' +
    '  const wd = await wdRes.json();' +
    '  document.getElementById("wdUrl").value = wd.url || "";' +
    '  document.getElementById("wdUser").value = wd.username || "";' +
    '  document.getElementById("wdPass").value = wd.password || "";' +
    '  document.getElementById("wdPath").value = wd.path || "/cf-sun-panel-backup.json";' +
    '}' +
    'function applyBackground() {' +
    '  const bgLayer = document.getElementById("bgLayer");' +
    '  const bgOverlay = document.getElementById("bgOverlay");' +
    '  bgLayer.style.backgroundImage = appData.bgUrl ? "url(\\"" + appData.bgUrl + "\\")" : "none";' +
    '  const op = Number.isFinite(Number(appData.bgOpacity)) ? Number(appData.bgOpacity) : 0.35;' +
    '  bgOverlay.style.background = "rgba(15, 23, 42, " + op + ")";' +
    '  document.getElementById("cfgBgUrl").value = appData.bgUrl || "";' +
    '  document.getElementById("cfgOpacity").value = op;' +
    '  document.getElementById("opacityValue").textContent = Math.round(op * 100) + "%";' +
    '}' +
    'function previewOpacity(val) {' +
    '  const op = Number(val);' +
    '  document.getElementById("bgOverlay").style.background = "rgba(15, 23, 42, " + op + ")";' +
    '  document.getElementById("opacityValue").textContent = Math.round(op * 100) + "%";' +
    '}' +
    'function renderGroupsBar() {' +
    '  const bar = document.getElementById("groupsBar");' +
    '  bar.innerHTML = "";' +
    '  appData.groups.forEach(function(g, gi) {' +
    '    const isActive = g.id === appData.activeGroupId;' +
    '    const wrap = document.createElement("div");' +
    '    wrap.className = "group-tab " + (isActive ? "active glass bg-white/25 ring-1 ring-white/40" : "glass hover:bg-white/20") + " relative flex items-center gap-1.5 px-4 py-1.5 rounded-full text-sm transition cursor-pointer";' +
    '    wrap.onclick = function() { appData.activeGroupId = g.id; renderCards(); renderGroupsBar(); saveData(false); };' +
    '    const label = document.createElement("span");' +
    '    label.textContent = g.name;' +
    '    label.className = "font-medium";' +
    '    const addBtn = document.createElement("button");' +
    '    addBtn.type = "button";' +
    '    addBtn.title = "向 " + g.name + " 添加网址";' +
    '    addBtn.textContent = "+";' +
    '    addBtn.className = 'group-add-btn opacity-0 pointer-events-none ml-0.5 w-5 h-5 rounded-full bg-blue-500/80 hover:bg-blue-400 text-white text-xs flex items-center justify-center transition-opacity duration-150';
