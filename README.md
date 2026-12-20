# CF-Sun-Panel

类似 Sun-Panel 的轻量级网址导航面板，基于 **Cloudflare Workers + KV**，支持登录认证、本地 JSON 备份与 WebDAV 备份恢复。

## 一键部署到 Cloudflare Workers

[![Deploy to Cloudflare Workers](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/CarolKenn//cf-sun-panel)

> **部署后必做配置：**
> 1. 登录 [Cloudflare 控制台](https://dash.cloudflare.com/) -> **Workers & Pages** -> 找到 `cf-sun-panel`。
> 2. 进入 **设置 (Settings)** -> **绑定 (Bindings)**，确认已绑定一个名为 `NAV_KV` 的 KV 命名空间（若未自动创建，请手动创建一个 KV 并绑定，变量名必须为 `NAV_KV`）。
> 3. 进入 **设置 (Settings)** -> **变量和机密 (Variables and Secrets)**，添加或修改：
>    - `ADMIN_USER`：登录用户名（默认 `admin`）
>    - `ADMIN_PASS`：登录密码（默认 `123456`）
> 4. 重新部署一次或直接访问分配的 `*.workers.dev` 域名即可使用。
