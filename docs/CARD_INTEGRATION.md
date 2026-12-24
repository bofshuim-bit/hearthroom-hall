# 把 Hearthroom Hall 接进你的卡片

Hearthroom Hall 是一个房间与聊天**服务端**。卡片里放的是界面或入口，服务器本身要运行在一台电脑、云服务器或容器里。

## 先弄清楚：什么能放进卡片

- 可以把自带网页大厅的地址放进卡片：用 iframe 嵌入，或用一个按钮打开。
- 也可以让卡片自己的前端调用 `/api/auth`、`/api/avatar` 和 `/ws`，界面完全自定义。
- 不能把这一整个 Node 服务直接塞进卡片里运行。每张卡打开时各跑各的进程，就不能和其他人进入同一个共享房间。需要多人共享，必须有一个大家都能访问的实例。
- 是否允许 iframe、是否需要卡片平台声明外部网络权限，取决于卡片平台。平台不允许时，退回到“按钮跳转网页”。

## 方案一：使用自带网页大厅（最快）

1. 先部署一个实例，拿到一个可访问的 HTTPS 地址，例如 `https://hall.example.com/`。
2. 如果平台支持嵌入，把网页放进卡片的网页区域：

   ```html
   <iframe
     src="https://hall.example.com/"
     style="width:100%;height:680px;border:0;border-radius:16px"
     loading="lazy"
     allow="clipboard-write">
   </iframe>
   ```

3. 如果平台不允许 iframe，在卡片里放按钮或二维码：

   ```html
   <a href="https://hall.example.com/" target="_blank" rel="noopener">
     进入房间
   </a>
   ```

自带页面是响应式布局，手机和桌面都能用；数据存储在服务端的 SQLite 里，换设备也能继续登录同一个账号。浏览器登录信息存在本地存储中；被第三方 iframe 隔离时，重新登录即可。

## 方案二：卡片自带聊天界面

在卡片前端直接连接服务端，可以完全控制外观和交互：

1. 登录注册：

   ```js
   const res = await fetch('https://hall.example.com/api/auth', {
     method: 'POST',
     headers: { 'content-type': 'application/json' },
     body: JSON.stringify({ name: '小满', password: '你的密码', mode: 'login' })
   })
   const { token, user } = await res.json()
   ```

2. 建立 WebSocket 连接并认证：

   ```js
   const ws = new WebSocket('wss://hall.example.com/ws')
   ws.addEventListener('open', () => {
     ws.send(JSON.stringify({ type: 'auth', token }))
   })
   ws.addEventListener('message', (event) => {
     const message = JSON.parse(event.data)
     // 处理 auth:ok / hall:msg / room:state / dm:msg / group:msg...
   })
   ```

3. 其余消息名称、字段和示例见 [PROTOCOL.md](PROTOCOL.md)。发送聊天内容使用 `hall:send`、`room:chat`、`dm:send`、`group:send`。

如果卡片前端运行在另一个域名，请把该域名加入服务端 `.env` 的 `CORS_ORIGINS`（逗号分隔）。协议说明中也列出了当前会返回 `unsupported` 的狼人杀和语音消息。

## 部署建议

- **一个实例 = 一套用户数据 + 一个共享大厅。** 当前没有多租户隔离；想让每张卡完全独立，请为每张卡部署自己的实例。
- 长期在线建议租用一台云服务器并绑定域名。HTTPS 证书可以用 Let's Encrypt，经由 Caddy 自动申请和续期，不需要购买证书。
- 目前自带网页大厅的页面标题和品牌文案在 `public/` 里，可以自行修改成你的卡片名字；这里还没有多套主题或后台配置面板。
- 服务端目前没有速率限制、封禁和管理员入口；小范围测试可以，正式对陌生人开放前应补上。

## 常见问题

**能只发一个链接给别人吗？**

可以。链接指向你部署的实例；请使用 HTTPS 地址，并确保那台机器一直开机在线。

**能所有卡共用我这一台服务器吗？**

当前一个实例里的用户、好友关系和共享大厅是全局的。不同卡片直接连同一实例会混在一起；要独立空间，分别部署实例。真正的多租户（每张卡独立空间）尚未实现。

**可以把 GitHub 仓库地址直接放进卡片吗？**

不行。GitHub 上只是源代码和网页文件，不会替你运行 Node 服务。卡片需要的是已经部署好的实例地址，或者你自己写的卡内界面。
