/**
 * CF-Sun-Panel: 轻量级网址导航面板 (Cloudflare Workers + KV)
 */

const SESSION_COOKIE_NAME = 'cf_nav_session';
const KV_DATA_KEY = 'nav_data_v1';
const KV_WEBDAV_KEY = 'webdav_config_v1';

// 默认初始数据
const DEFAULT_DATA = {
  title: "我的导航面板",
  bgUrl: "https://images.unsplash.com/photo-1506744038136-46273834b3fb?auto=format&fit=crop&w=1920&q=80",
  groups: [
    {
      id: "g1",
      name: "常用工具",
      items: [
        { id: "i1", title: "GitHub", url: "https://github.com", desc: "代码托管平台", icon: "https://github.githubassets.com/favicons/favicon.svg" },
        { id: "i2", title: "Cloudflare", url: "https://dash.cloudflare.com", desc: "控制台", icon: "https://dash.cloudflare.com/favicon.ico" },
        { id: "i3", title: "Google", url: "https://www.google.com", desc: "搜索引擎", icon: "https://www.google.com/favicon.ico" }
      ]
    },
    {
      id: "g2",
      name: "影音娱乐",
      items: [
        { id: "i4", title: "Bilibili", url: "https://www.bilibili.com", desc: "哔哩哔哩", icon: "https://www.bilibili.com/favicon.ico" },
        { id: "i5", title: "YouTube", url: "https://www.youtube.com", desc: "视频平台", icon: "https://www.youtube.com/favicon.ico" }
      ]
    }
  ]
};

// 生成简单的 Session Token
async function generateToken(user, pass) {
  const encoder = new TextEncoder();
  const data = encoder.encode(`${user}:${pass}:cf_nav_secret`);
  const hashBuffer = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(hashBuffer)).map(b => b.toString(16).padStart(2, '0')).join('');
}

// 解析 Cookie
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

// 验证身份
async function isAuthenticated(request, env) {
  const user = env.ADMIN_USER || 'admin';
  const pass = env.ADMIN_PASS || '123456';
  const expectedToken = await generateToken(user, pass);
  const token = getCookie(request, SESSION_COOKIE_NAME);
  return token === expectedToken;
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname;
    const method = request.method;

    // 登录接口
    if (path === '/api/login' && method === 'POST') {
      const { username, password } = await request.json();
      const adminUser = env.ADMIN_USER || 'admin';
      const adminPass = env.ADMIN_PASS || '123456';
      if (username === adminUser && password === adminPass) {
        const token = await generateToken(adminUser, adminPass);
        return new Response(JSON.stringify({ ok: true }), {
          headers: {
            'Content-Type': 'application/json',
            'Set-Cookie': `${SESSION_COOKIE_NAME}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=604800`
          }
        });
      }
      return new Response(JSON.stringify({ ok: false, error: '用户名或密码错误' }), { status: 401, headers: { 'Content-Type': 'application/json' } });
    }

    // 登出接口
    if (path === '/api/logout' && method === 'POST') {
      return new Response(JSON.stringify({ ok: true }), {
        headers: {
          'Content-Type': 'application/json',
          'Set-Cookie': `${SESSION_COOKIE_NAME}=; Path=/; HttpOnly; Max-Age=0`
        }
      });
    }

    // 鉴权检查
    const authed = await isAuthenticated(request, env);

    // 未登录访问 API 返回 401
    if (path.startsWith('/api/') && !authed) {
      return new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401, headers: { 'Content-Type': 'application/json' } });
    }

    // API 路由处理
    if (path === '/api/data') {
      if (method === 'GET') {
        const data = await env.NAV_KV.get(KV_DATA_KEY, { type: 'json' });
        return new Response(JSON.stringify(data || DEFAULT_DATA), { headers: { 'Content-Type': 'application/json' } });
      }
      if (method === 'POST') {
        const body = await request.json();
        await env.NAV_KV.put(KV_DATA_KEY, JSON.stringify(body));
        return new Response(JSON.stringify({ ok: true }), { headers: { 'Content-Type': 'application/json' } });
      }
    }

    // WebDAV 配置读写
    if (path === '/api/webdav/config') {
      if (method === 'GET') {
        const cfg = await env.NAV_KV.get(KV_WEBDAV_KEY, { type: 'json' });
        return new Response(JSON.stringify(cfg || { url: '', username: '', password: '', path: '/cf-sun-panel-backup.json' }), { headers: { 'Content-Type': 'application/json' } });
      }
      if (method === 'POST') {
        const cfg = await request.json();
        await env.NAV_KV.put(KV_WEBDAV_KEY, JSON.stringify(cfg));
        return new Response(JSON.stringify({ ok: true }), { headers: { 'Content-Type': 'application/json' } });
      }
    }

    // WebDAV 备份上传
    if (path === '/api/webdav/backup' && method === 'POST') {
      const cfg = await env.NAV_KV.get(KV_WEBDAV_KEY, { type: 'json' });
      if (!cfg || !cfg.url) return new Response(JSON.stringify({ ok: false, error: '请先配置 WebDAV 地址' }), { status: 400 });
      const data = await env.NAV_KV.get(KV_DATA_KEY) || JSON.stringify(DEFAULT_DATA);
      const targetUrl = cfg.url.replace(/\/$/, '') + (cfg.path.startsWith('/') ? cfg.path : '/' + cfg.path);
      const authHeader = 'Basic ' + btoa(`${cfg.username}:${cfg.password}`);
      try {
        const res = await fetch(targetUrl, {
          method: 'PUT',
          headers: { 'Authorization': authHeader, 'Content-Type': 'application/json' },
          body: data
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return new Response(JSON.stringify({ ok: true }), { headers: { 'Content-Type': 'application/json' } });
      } catch (e) {
        return new Response(JSON.stringify({ ok: false, error: 'WebDAV 上传失败: ' + e.message }), { status: 500 });
      }
    }

    // WebDAV 恢复下载
    if (path === '/api/webdav/restore' && method === 'POST') {
      const cfg = await env.NAV_KV.get(KV_WEBDAV_KEY, { type: 'json' });
      if (!cfg || !cfg.url) return new Response(JSON.stringify({ ok: false, error: '请先配置 WebDAV 地址' }), { status: 400 });
      const targetUrl = cfg.url.replace(/\/$/, '') + (cfg.path.startsWith('/') ? cfg.path : '/' + cfg.path);
      const authHeader = 'Basic ' + btoa(`${cfg.username}:${cfg.password}`);
      try {
        const res = await fetch(targetUrl, {
          method: 'GET',
          headers: { 'Authorization': authHeader }
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const dataText = await res.text();
        JSON.parse(dataText); // 校验是否为合法 JSON
        await env.NAV_KV.put(KV_DATA_KEY, dataText);
        return new Response(JSON.stringify({ ok: true, data: JSON.parse(dataText) }), { headers: { 'Content-Type': 'application/json' } });
      } catch (e) {
        return new Response(JSON.stringify({ ok: false, error: 'WebDAV 恢复失败: ' + e.message }), { status: 500 });
      }
    }

    // 前端页面渲染：未登录显示登录页，已登录显示导航主界面
    if (!authed) {
      return new Response(getLoginHTML(), { headers: { 'Content-Type': 'text/html;charset=UTF-8' } });
    }
    return new Response(getAppHTML(), { headers: { 'Content-Type': 'text/html;charset=UTF-8' } });
  }
};

// 登录页面 HTML
function getLoginHTML() {
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>登录 - 导航面板</title>
  <script src="https://cdn.tailwindcss.com"></script>
</head>
<body class="bg-slate-900 min-h-screen flex items-center justify-center bg-cover bg-center" style="background-image: url('https://images.unsplash.com/photo-1506744038136-46273834b3fb?auto=format&fit=crop&w=1920&q=80')">
  <div class="bg-white/15 backdrop-blur-xl border border-white/20 p-8 rounded-2xl shadow-2xl w-full max-w-sm text-white">
    <h1 class="text-2xl font-bold text-center mb-6">欢迎回来</h1>
    <form id="loginForm" class="space-y-4">
      <div>
        <label class="block text-sm mb-1 text-white/80">用户名</label>
        <input type="text" id="username" required class="w-full px-4 py-2 rounded-lg bg-white/10 border border-white/20 focus:outline-none focus:ring-2 focus:ring-blue-400 text-white placeholder-white/50" placeholder="admin">
      </div>
      <div>
        <label class="block text-sm mb-1 text-white/80">密码</label>
        <input type="password" id="password" required class="w-full px-4 py-2 rounded-lg bg-white/10 border border-white/20 focus:outline-none focus:ring-2 focus:ring-blue-400 text-white placeholder-white/50" placeholder="••••••">
      </div>
      <p id="errMsg" class="text-red-300 text-sm hidden"></p>
      <button type="submit" class="w-full py-2.5 rounded-lg bg-blue-600 hover:bg-blue-500 transition font-medium shadow-lg">登录</button>
    </form>
  </div>
  <script>
    document.getElementById('loginForm').onsubmit = async (e) => {
      e.preventDefault();
      const username = document.getElementById('username').value;
      const password = document.getElementById('password').value;
      const res = await fetch('/api/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password })
      });
      if (res.ok) {
        location.reload();
      } else {
        const d = await res.json();
        const err = document.getElementById('errMsg');
        err.textContent = d.error || '登录失败';
        err.classList.remove('hidden');
      }
    };
  </script>
</body>
</html>`;
}

// 主界面 HTML
function getAppHTML() {
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>导航面板</title>
  <script src="https://cdn.tailwindcss.com"></script>
  <style>
    .glass { background: rgba(255, 255, 255, 0.14); backdrop-filter: blur(14px); border: 1px solid rgba(255, 255, 255, 0.18); }
    .glass-dark { background: rgba(15, 23, 42, 0.78); backdrop-filter: blur(16px); border: 1px solid rgba(255, 255, 255, 0.12); }
    .card-hover:hover { transform: translateY(-3px); background: rgba(255, 255, 255, 0.24); }
  </style>
</head>
<body id="bgBody" class="min-h-screen bg-slate-900 bg-cover bg-center bg-fixed text-white transition-all duration-500">
  <div class="min-h-screen bg-black/30 flex flex-col">
    <!-- 顶部栏 -->
    <header class="px-6 py-4 flex justify-between items-center">
      <h1 id="siteTitle" class="text-xl font-bold tracking-wide drop-shadow">我的导航面板</h1>
      <div class="flex gap-2">
        <button onclick="openModal('addModal')" class="glass px-3 py-1.5 rounded-lg text-sm hover:bg-white/25 transition">+ 添加网站</button>
        <button onclick="openModal('settingsModal')" class="glass px-3 py-1.5 rounded-lg text-sm hover:bg-white/25 transition">⚙ 设置/备份</button>
        <button onclick="logout()" class="glass px-3 py-1.5 rounded-lg text-sm hover:bg-red-500/50 transition">退出</button>
      </div>
    </header>

    <!-- 搜索框 -->
    <div class="flex justify-center mt-6 mb-10 px-4">
      <form onsubmit="doSearch(event)" class="w-full max-w-2xl relative">
        <input id="searchInput" type="text" placeholder="输入关键词搜索 (Google)..." class="glass w-full px-6 py-3.5 rounded-full text-white placeholder-white/70 focus:outline-none focus:ring-2 focus:ring-white/40 shadow-xl">
        <button type="submit" class="absolute right-4 top-1/2 -translate-y-1/2 text-white/80 hover:text-white">🔍</button>
      </form>
    </div>

    <!-- 分组内容区 -->
    <main id="groupsContainer" class="flex-1 w-full max-w-6xl mx-auto px-6 pb-16 space-y-10"></main>
  </div>

  <!-- 添加网站/分组弹窗 -->
  <div id="addModal" class="hidden fixed inset-0 bg-black/60 flex items-center justify-center p-4 z-50">
    <div class="glass-dark rounded-2xl p-6 w-full max-w-md space-y-4">
      <h2 class="text-lg font-bold">添加网站</h2>
      <input id="itemGroup" type="text" placeholder="分组名称（如：常用工具）" class="w-full px-3 py-2 rounded-lg bg-white/10 border border-white/20">
      <input id="itemTitle" type="text" placeholder="网站名称" class="w-full px-3 py-2 rounded-lg bg-white/10 border border-white/20">
      <input id="itemUrl" type="url" placeholder="https://..." class="w-full px-3 py-2 rounded-lg bg-white/10 border border-white/20">
      <input id="itemDesc" type="text" placeholder="简短描述（可选）" class="w-full px-3 py-2 rounded-lg bg-white/10 border border-white/20">
      <input id="itemIcon" type="text" placeholder="图标 URL（留空自动获取）" class="w-full px-3 py-2 rounded-lg bg-white/10 border border-white/20">
      <div class="flex justify-end gap-2 pt-2">
        <button onclick="closeModal('addModal')" class="px-4 py-2 rounded-lg bg-white/10 hover:bg-white/20">取消</button>
        <button onclick="addItem()" class="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500">保存</button>
      </div>
    </div>
  </div>

  <!-- 设置与备份弹窗 -->
  <div id="settingsModal" class="hidden fixed inset-0 bg-black/60 flex items-center justify-center p-4 z-50">
    <div class="glass-dark rounded-2xl p-6 w-full max-w-lg space-y-5 max-h-[90vh] overflow-y-auto">
      <div class="flex justify-between items-center">
        <h2 class="text-lg font-bold">设置与数据备份</h2>
        <button onclick="closeModal('settingsModal')" class="text-white/60 hover:text-white">✕</button>
      </div>

      <!-- 基础设置 -->
      <div class="space-y-2 border-b border-white/10 pb-4">
        <h3 class="text-sm font-semibold text-blue-300">外观设置</h3>
        <input id="cfgTitle" type="text" placeholder="面板标题" class="w-full px-3 py-2 rounded-lg bg-white/10 border border-white/20 text-sm">
        <input id="cfgBg" type="text" placeholder="背景图片 URL" class="w-full px-3 py-2 rounded-lg bg-white/10 border border-white/20 text-sm">
        <button onclick="saveAppearance()" class="px-3 py-1.5 rounded-lg bg-blue-600 text-sm hover:bg-blue-500">保存外观</button>
      </div>

      <!-- 本地备份 -->
      <div class="space-y-2 border-b border-white/10 pb-4">
        <h3 class="text-sm font-semibold text-emerald-300">本地备份与恢复</h3>
        <div class="flex gap-2">
          <button onclick="exportLocal()" class="px-3 py-1.5 rounded-lg bg-emerald-600 text-sm hover:bg-emerald-500">导出 JSON</button>
          <label class="px-3 py-1.5 rounded-lg bg-white/15 text-sm hover:bg-white/25 cursor-pointer">
            导入 JSON
            <input type="file" accept=".json" onchange="importLocal(event)" class="hidden">
          </label>
        </div>
      </div>

      <!-- WebDAV 备份 -->
      <div class="space-y-2">
        <h3 class="text-sm font-semibold text-amber-300">WebDAV 备份与恢复</h3>
        <input id="wdUrl" type="url" placeholder="WebDAV 地址 (如 https://dav.jianguoyun.com/dav/)" class="w-full px-3 py-1.5 rounded-lg bg-white/10 border border-white/20 text-sm">
        <div class="grid grid-cols-2 gap-2">
          <input id="wdUser" type="text" placeholder="账号" class="px-3 py-1.5 rounded-lg bg-white/10 border border-white/20 text-sm">
          <input id="wdPass" type="password" placeholder="密码/应用授权码" class="px-3 py-1.5 rounded-lg bg-white/10 border border-white/20 text-sm">
        </div>
        <input id="wdPath" type="text" placeholder="备份文件路径 (/cf-sun-panel-backup.json)" class="w-full px-3 py-1.5 rounded-lg bg-white/10 border border-white/20 text-sm">
        <div class="flex flex-wrap gap-2 pt-1">
          <button onclick="saveWebDAV()" class="px-3 py-1.5 rounded-lg bg-white/15 text-sm hover:bg-white/25">保存配置</button>
          <button onclick="webdavBackup()" class="px-3 py-1.5 rounded-lg bg-amber-600 text-sm hover:bg-amber-500">立即备份到 WebDAV</button>
          <button onclick="webdavRestore()" class="px-3 py-1.5 rounded-lg bg-purple-600 text-sm hover:bg-purple-500">从 WebDAV 恢复</button>
        </div>
      </div>
    </div>
  </div>

  <script>
    let appData = { title: '我的导航面板', bgUrl: '', groups: [] };

    async function init() {
      const res = await fetch('/api/data');
      appData = await res.json();
      render();
      const wdRes = await fetch('/api/webdav/config');
      const wd = await wdRes.json();
      document.getElementById('wdUrl').value = wd.url || '';
      document.getElementById('wdUser').value = wd.username || '';
      document.getElementById('wdPass').value = wd.password || '';
      document.getElementById('wdPath').value = wd.path || '/cf-sun-panel-backup.json';
    }

    function render() {
      document.title = appData.title;
      document.getElementById('siteTitle').textContent = appData.title;
      document.getElementById('cfgTitle').value = appData.title;
      document.getElementById('cfgBg').value = appData.bgUrl || '';
      if (appData.bgUrl) document.getElementById('bgBody').style.backgroundImage = \`url('\${appData.bgUrl}')\`;

      const container = document.getElementById('groupsContainer');
      container.innerHTML = '';
      appData.groups.forEach((g, gi) => {
        const section = document.createElement('section');
        section.innerHTML = \`
          <div class="flex items-center justify-between mb-4">
            <h2 class="text-lg font-semibold drop-shadow">\${g.name}</h2>
          </div>
          <div class="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-4">
            \${g.items.map((item, ii) => {
              const icon = item.icon || \`https://www.google.com/s2/favicons?domain=\${encodeURIComponent(item.url)}&sz=64\`;
              return \`
                <div class="relative group">
                  <a href="\${item.url}" target="_blank" class="glass card-hover rounded-xl p-4 flex items-center gap-3 transition duration-200 block h-full">
                    <img src="\${icon}" onerror="this.src='https://www.google.com/favicon.ico'" class="w-10 h-10 rounded-lg object-contain bg-white/10 p-1 shrink-0">
                    <div class="min-w-0">
                      <div class="font-medium text-sm truncate">\${item.title}</div>
                      <div class="text-xs text-white/60 truncate">\${item.desc || ''}</div>
                    </div>
                  </a>
                  <button onclick="deleteItem(\${gi}, \${ii})" title="删除" class="hidden group-hover:flex absolute -top-2 -right-2 w-6 h-6 bg-red-500 rounded-full items-center justify-center text-xs shadow hover:bg-red-400">✕</button>
                </div>
              \`;
            }).join('')}
          </div>
        \`;
        container.appendChild(section);
      });
    }

    async function saveData() {
      await fetch('/api/data', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(appData) });
      render();
    }

    function addItem() {
      const gName = document.getElementById('itemGroup').value.trim() || '默认分组';
      const title = document.getElementById('itemTitle').value.trim();
      const url = document.getElementById('itemUrl').value.trim();
      if (!title || !url) return alert('请填写名称和网址');
      let group = appData.groups.find(g => g.name === gName);
      if (!group) {
        group = { id: 'g_' + Date.now(), name: gName, items: [] };
        appData.groups.push(group);
      }
      group.items.push({
        id: 'i_' + Date.now(),
        title, url,
        desc: document.getElementById('itemDesc').value.trim(),
        icon: document.getElementById('itemIcon').value.trim()
      });
      closeModal('addModal');
      saveData();
    }

    function deleteItem(gi, ii) {
      if (!confirm('确定删除此书签？')) return;
      appData.groups[gi].items.splice(ii, 1);
      if (appData.groups[gi].items.length === 0) appData.groups.splice(gi, 1);
      saveData();
    }

    function saveAppearance() {
      appData.title = document.getElementById('cfgTitle').value.trim() || '我的导航面板';
      appData.bgUrl = document.getElementById('cfgBg').value.trim();
      saveData();
      alert('外观已保存');
    }

    function exportLocal() {
      const blob = new Blob([JSON.stringify(appData, null, 2)], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'cf-sun-panel-backup.json';
      a.click();
    }

    function importLocal(e) {
      const file = e.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = async (ev) => {
        try {
          appData = JSON.parse(ev.target.result);
          await saveData();
          alert('本地导入成功！');
        } catch {
          alert('JSON 格式错误');
        }
      };
      reader.readAsText(file);
    }

    async function saveWebDAV() {
      const cfg = {
        url: document.getElementById('wdUrl').value.trim(),
        username: document.getElementById('wdUser').value.trim(),
        password: document.getElementById('wdPass').value,
        path: document.getElementById('wdPath').value.trim() || '/cf-sun-panel-backup.json'
      };
      await fetch('/api/webdav/config', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(cfg) });
      alert('WebDAV 配置已保存');
    }

    async function webdavBackup() {
      const res = await fetch('/api/webdav/backup', { method: 'POST' });
      const d = await res.json();
      alert(d.ok ? 'WebDAV 备份成功！' : d.error);
    }

    async function webdavRestore() {
      if (!confirm('恢复将覆盖当前面板数据，确定继续？')) return;
      const res = await fetch('/api/webdav/restore', { method: 'POST' });
      const d = await res.json();
      if (d.ok) { appData = d.data; render(); alert('WebDAV 恢复成功！'); }
      else alert(d.error);
    }

    function doSearch(e) {
      e.preventDefault();
      const q = document.getElementById('searchInput').value.trim();
      if (q) window.open('https://www.google.com/search?q=' + encodeURIComponent(q), '_blank');
    }

    async function logout() {
      await fetch('/api/logout', { method: 'POST' });
      location.reload();
    }

    function openModal(id) { document.getElementById(id).classList.remove('hidden'); }
    function closeModal(id) { document.getElementById(id).classList.add('hidden'); }

    init();
  </script>
</body>
</html>`;
}
