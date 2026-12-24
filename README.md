<p align="center">
  <img src="docs/assets/banner.png" alt="Hearthroom Hall — 给每张卡，一个自己的房间" width="100%">
</p>

<p align="center">
  <a href="README.en.md">English</a> ·
  <a href="docs/CARD_INTEGRATION.md">卡片接入</a> ·
  <a href="docs/PROTOCOL.md">协议</a> ·
  <a href="docs/SCALING.md">容量说明</a> ·
  <a href="#快速开始">快速开始</a> ·
  <a href="LICENSE">MIT License</a>
</p>

<p align="center">
  <img alt="Node.js 24" src="https://img.shields.io/badge/Node.js-24-5fa04e?style=flat-square&logo=nodedotjs&logoColor=white">
  <img alt="WebSocket" src="https://img.shields.io/badge/transport-WebSocket-7fb1d9?style=flat-square">
  <img alt="SQLite" src="https://img.shields.io/badge/storage-SQLite%20WAL-7fb1d9?style=flat-square&logo=sqlite&logoColor=white">
  <img alt="MIT License" src="https://img.shields.io/badge/license-MIT-e7c47c?style=flat-square">
</p>

## 给每张卡，一个自己的房间

**Hearthroom Hall** 是一个开源自托管的房间与聊天服务端，给卡片作者使用：给卡片配上账号、在线状态、共享频道、房间、好友私聊和群聊。部署一份实例，然后把你自己的卡片前端接到它上面。

仓库自带一个响应式网页大厅，开箱就能用，也可以作为嵌入卡片、或者自己写卡内界面的参考实现。**这不是官方公共入口**；默认网页只是演示客户端，每个部署实例有自己的数据。

> 服务端不能直接运行在卡片里。它需要运行在一台电脑、云服务器或容器里；卡片里放入口、界面或者连接配置。

## 它能做什么

| 模块 | 能力 |
| --- | --- |
| 账号 | 注册 / 登录 / 退出，scrypt 密码哈希，可过期会话令牌 |
| 大厅频道 | 公共文字聊天，带持久历史 |
| 房间 | 创建、列表、加入、离开、房主自动移交、房间聊天 |
| 在线状态 | 在线玩家列表、资料更新和实时状态同步 |
| 个人资料 | 个性签名、名字颜色、头像上传 |
| 好友 | 申请、接受、拒绝、删除 |
| 私聊 | 好友一对一会话，带历史记录 |
| 群聊 | 创建、邀请好友、改名、退出、解散 |
| 客户端 | 自带响应式网页大厅（`public/`），无外部 CDN |
| 精简模式 | 内置网页自动启用在线增量、受控在线名单和轻量房间摘要；旧客户端仍可全量对接 |
| 接入 | JSON REST + WebSocket 协议，方便卡片自己的前端接入 |

**不包含：** 狼人杀角色、游戏规则、板子、胜负统计、房间对局、语音/WebRTC/TURN、后台管理面板。

## 快速开始

需要 **Node.js 24 或更新版本**（使用内置的 `node:sqlite`，没有原生编译依赖）。

```bash
git clone https://github.com/bofshuim-bit/hearthroom-hall.git
cd hearthroom-hall
npm install
cp .env.example .env
npm start
```

Windows PowerShell：

```powershell
npm install
Copy-Item .env.example .env
npm start
```

打开 `http://127.0.0.1:8787/`。健康检查：`GET /api/health`。

默认监听 `::`（支持 IPv4 与 IPv6），数据保存在 `data/hall.sqlite`。`.env`、`data/` 和 `node_modules/` 已加入 `.gitignore`。房间在最后一人离开时删除；大厅、私聊和群聊记录保存在 SQLite。

## 放进自己的卡片

有两种接入方式，详细步骤见 [卡片接入指南](docs/CARD_INTEGRATION.md)：

1. **直接用自带网页大厅**：在卡片的网页区域里嵌入部署后的地址；如果卡片平台不允许内嵌，就放一个“进入房间”的按钮或二维码。
2. **自己写卡内界面**：调用服务端的 HTTP + WebSocket 协议，完全自定义外观。协议见 [PROTOCOL.md](docs/PROTOCOL.md)。

嵌入示例（是否允许 iframe 取决于卡片平台）：

```html
<iframe
  src="https://your-hall.example.com/"
  style="width:100%;height:680px;border:0;border-radius:16px"
  loading="lazy"
  allow="clipboard-write">
</iframe>
```

> 当前一个实例对应一套账号和一个共享大厅，不是多租户平台。多张卡如果共用一个实例，就会共用用户体系和大厅；要让每张卡完全独立，请分别部署实例。

## 界面预览

![Hearthroom Hall 内置网页大厅](docs/assets/screenshot-hall.png)

![Hearthroom Hall 房间聊天](docs/assets/screenshot-room.png)

## 配置

完整配置见 [`.env.example`](.env.example)。常用项：

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `HOST` | `::` | 监听地址，`::` 同时接受 IPv4/IPv6（取决于系统双栈设置） |
| `PORT` | `8787` | HTTP / WebSocket 端口 |
| `DB_PATH` | `./data/hall.sqlite` | SQLite 文件；`:memory:` 仅用于测试 |
| `CORS_ORIGINS` | `*` | 允许跨域访问 API 的来源，逗号分隔 |
| `MAX_ROOMS` | `200` | 房间上限 |
| `MAX_ROOM_PLAYERS` | `12` | 每房间人数上限 |
| `MESSAGE_MAX_LEN` | `500` | 消息最大字符数 |
| `HALL_HISTORY_LIMIT` | `100` | 登录时下发的频道历史条数 |
| `SESSION_TTL_DAYS` | `30` | 登录会话有效期 |
| `AVATAR_MAX_BYTES` | `2097152` | 头像大小上限 |
| `COMPACT_ONLINE_LIST_LIMIT` | `200` | 精简模式每次认证最多下发的在线名单条数；真实在线人数不受影响 |

## 架构

```mermaid
flowchart LR
  Card["你的卡片前端"] -->|HTTPS + WSS| Hall["Hearthroom Hall"]
  Web["自带网页大厅"] -->|HTTPS + WSS| Hall
  Hall --> DB[(SQLite)]
```

```
src/index.js       启动入口、读取 .env
src/config.js      环境配置
src/db.js          SQLite schema、事务
src/security.js    scrypt、随机会话令牌
src/auth.js        用户查询、会话签发与吊销
src/hall.js        大厅协议、在线状态、房间、好友、私聊、群聊
src/server.js      HTTP API、头像、静态文件、WebSocket 升级
public/            自带网页客户端
docs/              协议与卡片接入文档
test/              集成测试
scripts/           本地压测脚本
```

- 单 Node 进程 + `ws` + SQLite（WAL）；无 Redis、无原生编译依赖
- 用户、会话、聊天记录、好友关系保存在 SQLite；在线连接保存在内存
- WebSocket 正常断开时自动退出房间并广播在线状态
- 适合小规模自托管；手机 + Quick Tunnel 只能用于试用。当前实测与 2 万人目标的差距见 [docs/SCALING.md](docs/SCALING.md)

## 测试

```bash
npm test
```

当前有 6 组集成测试，覆盖注册/登录、WebSocket 认证与在线状态、大厅聊天、房间与房间聊天、断线重连历史、资料更新、好友申请/接受、私聊与群聊、头像上传/重置、退出登录吊销会话、无效登录和未启用游戏消息的错误；另外覆盖了精简模式的在线增量、在线人数上限和两种客户端共存。自带网页客户端另做过无头 Chrome 双用户烟测，注册、大厅、房间、好友、私聊和保存资料均通过。

本机精简模式负载烟测（不代表手机/公网容量）：

```bash
npm run loadtest -- 1000
```

## 部署

生产环境应放在 HTTPS 反向代理后，不要长期直接暴露明文 HTTP。推荐使用一台长期开机的云服务器并配置域名；HTTPS 证书可以用 Let's Encrypt 免费申请。

- [Caddyfile.example](deploy/Caddyfile.example)：自动 HTTPS + WebSocket 反向代理
- [hearthroom-hall.service.example](deploy/hearthroom-hall.service.example)：systemd 服务示例
- [Dockerfile](Dockerfile)：Node 24 容器镜像（当前环境没有 Docker，未在本地构建验证）

部署时按需设置 `HOST`、`PORT`、`DB_PATH`、`CORS_ORIGINS`；数据目录要持久化并定期备份。面向公网时建议把 `CORS_ORIGINS` 限定为使用你 API 的卡片或网页来源。

当前仍待补充：速率限制、封禁和管理员入口；在线状态的批量合帧、房间列表按需更新、消息过期清理；更多移动端细节与浏览器端到端测试。运行容量细节见 [docs/SCALING.md](docs/SCALING.md)。

## 许可证

本项目采用 [MIT License](LICENSE)。你可以使用、修改、再分发和商用，只需要在副本或主要部分中保留版权和许可声明。

本项目是独立的开源实现，不是绮梦官方项目，也不包含绮梦官方角色卡、图片、音频、角色规则或狼人杀游戏内容。项目名称中的 “Hearthroom” 只用于说明与现有大厅接口的兼容性；“绮梦”等名称和商标归其各自权利人所有。
