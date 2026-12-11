# Skin 512 Enhanced — matchmaking server

This service provides two features for Skin 512 Enhanced clients: (1) opt-in one-to-one WebRTC matchmaking/signaling, and (2) a same-server presence roster used to show the aqua `✦` badge in TAB and in-world nameplates. It does not store accounts, skins, avatar ZIPs, or chat. Presence UUID/name records and room membership exist in memory only while a WebSocket is connected.

## Important limits

- It pairs users **one-to-one**. Each client has one peer at a time; it does not create a group mesh.
- Both players must press **Auto Connect** and use the same server URL.
- The service must be publicly reachable over TLS as `wss://your-domain.example/ws`.
- WebRTC uses STUN only in this build. Some CGNAT, VPN, firewall, or restrictive NAT networks will still fail to connect because no TURN relay is configured.
- Auto Connect is opt-in. A matched peer may learn ICE network candidates/IP address during direct WebRTC negotiation. Do not enable it on a network where that disclosure is unacceptable.
- File transfer is not automatic. A peer must offer a ZIP, the receiver must accept it, and the verification code must be checked separately before file sharing is enabled.
- Presence only groups clients that use the exact same Minecraft server address string (including port) and the same WSS service URL. The mod sends the player UUID and name; the server receives the client IP as part of the network connection. The server room key is a SHA-256 hash of the server address.
- Presence is informational and can be spoofed by a custom client; it is not proof of a trusted/official mod binary.

## Run locally for testing

Requires Node.js 20 or newer.

```bash
npm install
HOST=0.0.0.0 PORT=8787 npm start
```

Health check: `http://127.0.0.1:8787/health` (the updated service reports `presence: true` and `serviceVersion: 1.1.0`).

For a local-only test, use this endpoint in the mod:

```text
ws://127.0.0.1:8787/ws
```

The mod deliberately allows unencrypted `ws://` only for localhost. It requires `wss://` for public hosts.

## Public deployment on a Linux VPS

1. Point a DNS name (for example `signal.yourdomain.example`) to your VPS public IP.
2. Install Docker and Caddy on the VPS.
3. From this directory, build and run the container bound only to localhost:

```bash
docker build -t skin512-matchmaking .
docker run -d --name skin512-matchmaking --restart unless-stopped \
  -e HOST=0.0.0.0 -e PORT=8787 -p 127.0.0.1:8787:8787 skin512-matchmaking
```

4. Add the contents of `Caddyfile.example` to your Caddy configuration, replacing the example host with your real DNS name. Caddy will terminate HTTPS and proxy WebSocket connections to port 8787.
5. Confirm `https://signal.yourdomain.example/health` returns JSON with `ok: true`.
6. In Minecraft, press `K` → Multiplayer → enter `wss://signal.yourdomain.example/ws` → **Auto Connect**. Your friends enter the same URL and press **Auto Connect** too.

Keep the service behind TLS. Do not expose port 8787 directly to the public internet; expose only the HTTPS/WSS reverse proxy. Use firewall rules, OS updates, and monitoring as you would for any public service.

## Protocol

- P2P matchmaking clients open `/ws` and send `join` with protocol version 1.
- Presence clients open a separate `/ws` connection and send `presence_join` with protocol version 1, UUID, player name, and a 64-character hashed server-room key. The server replies with `presence_snapshot` and broadcasts updated snapshots when users join or leave. Roster state is in-memory only.
- Server queues opted-in clients and sends each a `matched` message with `offerer` or `answerer` role.
- The offerer creates a WebRTC SDP offer; the server forwards it to the answerer.
- The answerer returns its SDP answer; the server forwards it to the offerer.
- Signaling stops there. The WebRTC DataChannel carries the peer-to-peer payload.

The server is intentionally stateless regarding avatar content and discards pairing state when sockets close.
