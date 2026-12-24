# Hearthroom Hall — 通用公共大厅服务端

一个干净、可自托管的公共大厅后端。它保留现有绮梦公共大厅的账号、资料、公共聊天、房间、在线状态、好友、私聊和群聊接口；**不包含狼人杀规则、游戏逻辑、角色素材和语音/TURN**。

许可证：[MIT](LICENSE)。

[协议说明](docs/PROTOCOL.md) 记录了当前实现的消息格式。现有绮梦公共大厅客户端登录、大厅、房间、好友、私聊、群聊等大厅功能可以对接；涉及狼人杀、板子、语音的消息会收到 `unsupported` 错误。

## 功能

- 账号注册/登录、退出登录；scrypt 密码哈希
- 会话令牌与 SQLite 存储；令牌只保存 SHA-256 哈希
- 公共大厅聊天（含持久历史）
- 在线状态、玩家资料页、个性签名/颜色、头像上传与读取
- 房间：创建、列表、加入、离开、房主自动移交、房间聊天
- 好友：申请、接受、拒绝、删除
- 私聊：好友私聊、历史消息
- 群聊：创建、邀请好友、改名、退出、解散、群消息
- 可配置房间/人数/消息长度等限制；JSON REST + WebSocket
- 自带响应式网页客户端（`public/`），不依赖外部 CDN
- 集成测试与无原生依赖的 SQLite（Node 24 内置 `node:sqlite`）

明确不包含：狼人杀角色、板子、胜负统计、房间对局流程、语音/WebRTC/TURN、后台管理面板。

## 运行

要求 Node.js 24 或更新版本（需要内置的 `node:sqlite`）。

```bash
npm install
cp .env.example .env
npm start
```

Windows PowerShell 对应：

```powershell
npm install
Copy-Item .env.example .env
npm start
```

打开 `http://127.0.0.1:8787/`。默认监听 `::`，支持 IPv6 和 IPv4 客户端。健康检查：`http://127.0.0.1:8787/api/health`。

数据文件默认是 `data/hall.sqlite`。`data/` 和 `.env` 已被 `.gitignore` 忽略。房间在最后一名成员离开时删除，房间聊天也会随房间删除；公共大厅、私聊和群聊记录保存在 SQLite。

## 测试

```bash
npm test
```

当前集成测试覆盖：HTTP 注册/登录/错误密码/重名、WebSocket 认证、在线状态、公共聊天、房间创建/加入/聊天/离开、重连历史、资料更新、好友申请/接受、私聊历史、群聊创建/邀请/消息/退出/解散、头像上传/重置、退出登录吊销会话、无效登录被拒，以及未启用游戏消息的错误。

自带网页客户端另用无头 Chrome 做过双用户烟测：注册、公共聊天、创建/加入/离开房间、好友申请/接受、私聊、保存资料均通过。

## 配置

见 [`.env.example`](.env.example)，常用项：

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `HOST` | `::` | 监听地址，`::` 同时接受 IPv4/IPv6（取决于系统双栈设置） |
| `PORT` | `8787` | HTTP / WebSocket 端口 |
| `DB_PATH` | `./data/hall.sqlite` | SQLite 文件；`:memory:` 仅用于测试 |
| `CORS_ORIGINS` | `*` | 允许跨域访问大厅 API 的来源，逗号分隔 |
| `MAX_ROOMS` | `200` | 房间上限 |
| `MAX_ROOM_PLAYERS` | `12` | 每房间人数上限 |
| `MESSAGE_MAX_LEN` | `500` | 消息最大字符数 |
| `HALL_HISTORY_LIMIT` | `100` | 登录时下发的大厅历史条数 |
| `SESSION_TTL_DAYS` | `30` | 登录会话有效期 |
| `AVATAR_MAX_BYTES` | `2097152` | 头像大小上限 |

## 架构

```
src/index.js       启动入口、读取 .env
src/config.js      环境配置和默认颜色
src/db.js          SQLite schema、事务
src/security.js    scrypt、随机会话令牌
src/auth.js        用户查询、会话签发与吊销
src/hall.js        WebSocket 大厅协议、在线状态、房间、好友、私聊、群聊
src/server.js      HTTP API、头像、静态文件、WebSocket 升级
public/            自带网页客户端
test/              集成测试
```

技术选择：

- 单 Node 进程 + `ws` + SQLite（WAL），无 Redis、无原生依赖
- 用户、会话、公共聊天、好友关系、私聊、群聊保存在 SQLite
- 在线连接只存在内存中；WebSocket 断开时自动退出房间并广播在线状态
- 单进程适合先跑起来和做小规模验证；面向 2000 并发时，在线状态全量广播、房间列表全量广播和 SQLite 单写者仍是后续需要优化的点

## 协议

见 [`docs/PROTOCOL.md`](docs/PROTOCOL.md)。客户端通过 `/ws` 发送 `{ type: 'auth', token }` 后，服务端返回 `auth:ok`；其它消息按类型分发。当前不支持的消息类型会返回：

```json
{ "type": "error", "code": "unsupported", "message": "这是通用公共大厅服务器，未启用狼人杀、语音或其他游戏玩法。" }
```

## 部署

生产使用时应放在 HTTPS 反向代理后面（Caddy/Nginx），不要直接暴露明文 HTTP。可以部署在双栈 VPS、家里的常开 Linux/Windows 机器，或 IPv6 主机上。

- [Caddyfile.example](deploy/Caddyfile.example)：自动 HTTPS + WebSocket 反代
- [hearthroom-hall.service.example](deploy/hearthroom-hall.service.example)：systemd 服务示例
- [Dockerfile](Dockerfile)：Node 24 镜像（未在本机测试 Docker 构建，因为当前 Windows 环境没有 Docker）

部署时在 `.env` 里配置 `HOST`、`PORT`、`DB_PATH` 和 `CORS_ORIGINS`；用 Caddy 指向本服务的端口。数据目录需要持久化并定期备份。面向公网时建议把 `CORS_ORIGINS` 限定为你的卡片域名。

后续需要补充的发布项：

- 速率限制、封禁和管理员入口
- 在线状态增量同步、消息过期清理
- UI 的更多无障碍/移动端细节与浏览器端到端测试

## 许可证

本项目采用 [MIT License](LICENSE)。你可以使用、修改、再分发和商用，只需要在副本或主要部分中保留版权和许可声明。

本项目是独立的通用大厅实现，不是绮梦官方项目，也不包含绮梦官方角色卡、图片、音频、角色规则或狼人杀游戏内容。项目名称中的 “Hearthroom” 只用于说明与现有大厅接口的兼容性；“绮梦”等名称和商标归其各自权利人所有。
