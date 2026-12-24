<p align="center">
  <img src="docs/assets/banner.png" alt="Hearthroom Hall — a room of your own for every card" width="100%">
</p>

<p align="center">
  <a href="README.md">中文</a> ·
  <a href="docs/CARD_INTEGRATION.md">Card integration</a> ·
  <a href="docs/PROTOCOL.md">Protocol</a> ·
  <a href="LICENSE">MIT License</a>
</p>

# Hearthroom Hall

**A self-hosted room and chat backend for Hearthroom cards.**

Hearthroom Hall gives card authors a small backend they can run themselves: accounts, presence, a shared hall channel, rooms with room chat, friends, private messages and group chats. Deploy one instance, then point your card's frontend at it.

A responsive web hall is included so you can try everything immediately and use it as an embedding target. It is a demo client, not a hosted public lobby. Each deployment has its own users and data.

> A Node.js server cannot run inside a card itself. Host it on a computer, a cloud server or a container; the card only holds the entry point, UI or connection settings.

## Features

- Accounts with scrypt password hashing and hashed, expiring session tokens
- Shared hall chat with persistent history
- Rooms: create, list, join, leave, owner transfer and room chat
- Live presence and player profiles, avatars, colors and taglines
- Friends: request, accept, decline and remove
- Direct messages and group chats
- JSON REST + WebSocket protocol for your own card UI
- Responsive built-in web UI with no external CDN
- Opt-in compact mode used by the built-in web UI: delta presence, a capped online list and lighter room summaries; legacy protocol clients are unchanged
- SQLite via Node 24's built-in `node:sqlite`; the only npm dependency is `ws`
- Integration tests and Docker/systemd/Caddy examples

**Not included:** werewolf game rules, roles, boards, game stats, voice/RTC/TURN or an admin panel.

## Quick start

Requires Node.js 24 or newer.

```bash
git clone https://github.com/bofshuim-bit/hearthroom-hall.git
cd hearthroom-hall
npm install
cp .env.example .env
npm start
```

On Windows PowerShell, use `Copy-Item .env.example .env` instead of `cp`.

Open `http://127.0.0.1:8787/`; health check: `GET /api/health`. The default database is `data/hall.sqlite` (ignored by Git). See [README.md](README.md) for the full configuration table and Chinese documentation.

## Use it in your card

1. **Built-in web hall:** embed the deployed URL in an iframe if your card platform allows it, or add a button/link that opens it.
2. **Your own card UI:** talk to the HTTP API and WebSocket endpoint directly. See [the protocol](docs/PROTOCOL.md).

```html
<iframe
  src="https://your-hall.example.com/"
  style="width:100%;height:680px;border:0;border-radius:16px"
  loading="lazy">
</iframe>
```

See [docs/CARD_INTEGRATION.md](docs/CARD_INTEGRATION.md) (Chinese) for deployment and integration details.

> One instance currently has one user base and one shared hall; it is not a multi-tenant platform. Deploy a separate instance for each card community that needs isolated users and data.

## Screenshots

![Built-in web hall](docs/assets/screenshot-hall.png)

![Room chat](docs/assets/screenshot-room.png)

## Production notes

Put the service behind HTTPS (for example with the included [Caddyfile example](deploy/Caddyfile.example)), persist the data directory, back it up, and restrict `CORS_ORIGINS` when using a custom frontend. Rate limiting, moderation tools and verified scaling to thousands of concurrent users are not implemented yet.

For the 20,000-concurrent-user target, the current phone + Quick Tunnel setup is far from sufficient. See [docs/SCALING.md](docs/SCALING.md) (Chinese) for measured bottlenecks, what compact mode improves, and the work still required.

## License

[MIT](LICENSE). This is an independent open-source implementation, not an official Hearthroom/Qimeng project. It contains no official card art, audio, character rules or werewolf game content.
