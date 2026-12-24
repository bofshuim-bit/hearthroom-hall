# Hearthroom Hall 协议

本协议基于现有绮梦大厅客户端使用的接口整理，只实现通用大厅部分。狼人杀/游戏/语音消息不属于这个服务端的功能。

## HTTP

所有响应均为 JSON，除非特别说明。错误响应形如：

```json
{ "ok": false, "error": "密码不对", "code": "bad_password" }
```

### POST /api/auth

注册、登录或自动判断（`auto`）：

```json
{ "name": "alice", "password": "1234", "mode": "register" }
```

`mode` 可为 `register`、`login` 或 `auto`。成功返回：

```json
{
  "ok": true,
  "token": "会话令牌",
  "user": {
    "id": "用户 ID",
    "name": "alice",
    "color": "#e7c47c",
    "tag": "",
    "avatarV": 0
  }
}
```

名字 2–16 个字符，密码 4–64 位。注册重名返回 409，登录不存在返回 404，密码错误返回 401。

### POST /api/logout

需要 `Authorization: Bearer <token>`。吊销会话并关闭该会话的 WebSocket。

### POST /api/avatar

需要登录。请求体二选一：

```json
{ "data": "data:image/png;base64,..." }
```

或重置头像：

```json
{ "reset": true }
```

成功返回 `{ "ok": true, "avatarV": 1 }`。

### GET /api/avatar/:uid

返回头像二进制；没有头像返回 404。`avatarV` 可用于避免浏览器缓存旧头像。

### GET /api/health

返回服务版本、用户数、房间数、在线连接数和服务端运行时间。

### POST /api/ice 和 /api/turn

需要登录，当前返回空 ICE 列表。此项目不提供语音中继。

## WebSocket

连接 `ws://<host>:<port>/ws`（HTTPS 下为 `wss://`）。

### 认证

连接后的第一条业务消息：

```json
{ "type": "auth", "token": "会话令牌" }
```

成功后服务端发送：

```json
{
  "type": "auth:ok",
  "user": { "id": "...", "name": "...", "color": "...", "tag": "", "avatarV": 0 },
  "hallMsgs": [ ... ],
  "rooms": [ ... ],
  "online": ["alice", "bob"],
  "onlineUsers": [ ... ],
  "onlineCount": 2,
  "social": { "friends": [], "incoming": [], "outgoing": [], "groups": [] },
  "room": null
}
```

令牌无效时发送 `error`（`code: "auth_failed"`）并以 4001 关闭连接。同一令牌再次连接会关闭旧连接（4002）。

### 精简模式（内置网页客户端使用）

认证消息可以带 `"compact": true`：

```json
{ "type": "auth", "token": "会话令牌", "compact": true }
```

服务端对这个连接返回的 `auth:ok` 会带 `"compact": true`：

- 不返回 `online` 名字数组
- `onlineCount` 是真实在线人数
- `onlineUsers` 最多包含 `COMPACT_ONLINE_LIST_LIMIT`（默认 200）条，新连接自己排在第一位；`onlineTruncated` 表示是否被截断，`onlineListLimit` 是该限制
- `rooms` 是精简房间摘要，保留 `playerCount` 等字段，但**没有 `players` 数组**；`room:state` 仍然包含完整的当前房间信息

之后的其他在线变化不再发送全量 `presence`，而是发给这个连接：

```json
{ "type": "presence:delta", "joined": [用户对象], "left": ["用户ID"], "onlineCount": 123 }
```

`joined` 和 `left` 可以是空数组，也可能同时出现。`profile:set` 和其他资料更新仍然收到 `profile:updated`，但精简模式不会再补发全量 `presence`。`room:list` 的响应同样不含 `players`。旧客户端不传 `compact` 时，保持原有全量 `presence`、全量 `onlineUsers` 和完整房间摘要。

这种模式主要为内置网页和后续卡片前端减负，不等于支持 2 万人同时在线；容量边界见 [SCALING.md](SCALING.md)。

### 通用消息

- 任意时刻 `{ "type": "ping", "t": 123 }` → `{ "type": "pong", "t": 123 }`
- 错误：`{ "type": "error", "message": "...", "code": "..." }`
- 在线状态：`{ "type": "presence", "online": ["名字"], "onlineUsers": [用户对象] }`

用户对象：

```json
{ "id": "8 位十六进制", "name": "alice", "color": "#e7c47c", "tag": "", "avatarV": 0 }
```

### 资料

| 客户端发送 | 服务端响应 |
| --- | --- |
| `{ "type": "profile:get", "uid": "..." }` | `{ "type": "profile:data", "uid": "...", "profile": {..., "isSelf": false, "online": true, "stats": {"games":0,"wins":0,"boards":{},"roles":{}}} }` |
| `{ "type": "profile:set", "tag": "...", "color": "#rrggbb" }` | 向在线用户广播 `{ "type": "profile:updated", "user": { ... } }` 及 `presence` |

`profile` 不存在时为 `null`。`stats` 字段保留给现有客户端结构；通用大厅不产生游戏统计。

### 大厅频道和房间

| 客户端发送 | 服务端响应 |
| --- | --- |
| `{ "type": "hall:send", "text": "..." }` | 广播 `{ "type": "hall:msg", "message": {"id","seq","from","name","text","ts"} }` |
| `{ "type": "room:list" }` | `{ "type": "room:list", "rooms": [房间摘要] }` |
| `{ "type": "room:create", "name": "..." }` | 自动加入并把 `room:state` 发给成员；广播 `room:list` |
| `{ "type": "room:join", "id": "..." }` | 把最新 `room:state` 发给房间成员；广播 `room:list` |
| `{ "type": "room:leave", "id": "..." }` | 向离开者发送 `room:left`；向剩余成员发送 `room:state` |
| `{ "type": "room:chat", "id": "...", "text": "..." }` | 向房间成员广播 `{ "type": "room:chat", "roomId": "...", "message": {...,"from","name","text","ts"} }` |

房间摘要：

```json
{
  "id": "房间 ID",
  "name": "测试房",
  "ownerId": "用户 ID",
  "ownerName": "alice",
  "maxPlayers": 12,
  "players": [{ "id": "...", "name": "alice", "alive": true, "role": null, "isOwner": true }],
  "playerCount": 1,
  "phase": "lobby",
  "phaseLabel": "等待中",
  "boardId": "generic",
  "boardName": "Hearthroom Hall",
  "round": 0,
  "createdAt": 0
}
```

`room:state` 的 `room` 在摘要字段基础上增加 `chats` 和 `you`。`you` 是当前连接对应的玩家对象。当前实现没有游戏阶段，`phase` 始终是 `lobby`。房主离开时由最早加入的剩余成员接任；最后一人离开时房间及房间聊天记录被删除。

### 好友、私聊和群聊

| 客户端发送 | 服务端响应 |
| --- | --- |
| `{ "type": "social:get" }` | `{ "type": "social:snapshot", "social": {friends,incoming,outgoing,groups} }` |
| `{ "type": "friend:request", "to": "uid" }` | 双方收到最新 `social:snapshot` |
| `{ "type": "friend:accept", "from": "uid" }` | 双方收到最新 `social:snapshot` |
| `{ "type": "friend:decline", "from": "uid" }` | 双方收到最新 `social:snapshot` |
| `{ "type": "friend:remove", "id": "uid" }` | 双方收到最新 `social:snapshot` |
| `{ "type": "dm:open", "with": "uid" }` | `{ "type": "dm:history", "with": "uid", "messages": [{"id","from","to","name","text","ts"}] }` |
| `{ "type": "dm:send", "to": "uid", "text": "..." }` | 双方收到 `{ "type": "dm:msg", "message": {...,"from","to","name","text","ts"} }` |
| `{ "type": "group:create", "name": "..." }` | 自己收到 `social:snapshot` |
| `{ "type": "group:invite", "id": "group", "uid": "uid" }` | 群成员收到 `social:snapshot` |
| `{ "type": "group:rename", "id": "group", "name": "..." }` | 群成员收到 `social:snapshot` |
| `{ "type": "group:leave", "id": "group" }` | 自己及剩余成员收到 `social:snapshot` |
| `{ "type": "group:disband", "id": "group" }` | 成员收到 `group:removed` 和最新 `social:snapshot` |
| `{ "type": "group:send", "id": "group", "text": "..." }` | 群成员收到 `{ "type": "group:msg", "id": "group", "message": {...,"from","name","text","ts"} }` |

好友私聊要求双方已是好友。群聊只有群主能邀请、改名和解散；只能邀请群主的好友；群主退出前需解散。`group:create` 会创建只有群主一人的群，随后由群主邀请好友。

## 不支持的现有消息

以下类型会返回 `{ "type": "error", "code": "unsupported", ... }`，不改变任何状态：

`room:start`、`room:advance`、`room:restart`、`room:board`、`room:action`、`room:grab`、`wolf:send`、`room:voice`、`voice:speaking`、`rtc:signal`。

如果你要把服务端接入现有绮梦卡片，客户端里的狼人杀界面和游戏逻辑需要移除或替换；大厅部分的消息名称和字段尽量保持兼容。
