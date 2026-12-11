'use strict';

const http = require('node:http');
const crypto = require('node:crypto');
const { WebSocketServer, WebSocket } = require('ws');

const HOST = process.env.HOST || '127.0.0.1';
const PORT = Number.parseInt(process.env.PORT || '8787', 10);
const WS_PATH = process.env.WS_PATH || '/ws';
const MAX_CLIENTS = Math.min(5000, Math.max(10, Number.parseInt(process.env.MAX_CLIENTS || '1000', 10)));
const MAX_SIGNAL_CHARS = 96_000;
const MAX_MESSAGES_PER_WINDOW = 24;
const RATE_WINDOW_MS = 10_000;
const PROTOCOL = 'skin512-matchmaking-v1';

const httpServer = http.createServer((request, response) => {
  if (request.url === '/health') {
    response.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
    response.end(JSON.stringify({ ok: true, service: 'skin512-matchmaking', serviceVersion: '1.1.0', protocol: 1, presence: true }));
    return;
  }
  response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
  response.end('Not found');
});

const wss = new WebSocketServer({
  server: httpServer,
  path: WS_PATH,
  maxPayload: MAX_SIGNAL_CHARS,
  perMessageDeflate: false,
});

const waiting = [];
const clients = new Set();
const presenceRooms = new Map();
const MAX_PRESENCE_PER_ROOM = 500;

function safeSend(client, payload) {
  if (client && client.readyState === WebSocket.OPEN) {
    client.send(JSON.stringify(payload));
  }
}

function cleanName(value) {
  if (typeof value !== 'string') return 'Minecraft Player';
  const name = value.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  if (!name) return 'Minecraft Player';
  return Array.from(name).slice(0, 32).join('');
}

function presenceSnapshot(roomKey) {
  const room = presenceRooms.get(roomKey);
  const players = room ? Array.from(room.entries()).map(([uuid, client]) => ({
    uuid,
    player: client.playerName,
  })) : [];
  if (!room) return;
  for (const client of room.values()) {
    safeSend(client, { type: 'presence_snapshot', players });
  }
}

function removePresence(socket) {
  if (!socket.presenceJoined || !socket.presenceRoom || !socket.presenceUuid) return;
  const roomKey = socket.presenceRoom;
  const room = presenceRooms.get(roomKey);
  if (room && room.get(socket.presenceUuid) === socket) {
    room.delete(socket.presenceUuid);
    if (room.size === 0) presenceRooms.delete(roomKey);
    else presenceSnapshot(roomKey);
  }
  socket.presenceJoined = false;
  socket.presenceRoom = null;
  socket.presenceUuid = null;
}

function removeFromQueue(client) {
  const index = waiting.indexOf(client);
  if (index !== -1) waiting.splice(index, 1);
}

function queueClient(client) {
  if (!client || client.readyState !== WebSocket.OPEN || !client.skin512Joined || client.partner) return;
  if (waiting.includes(client)) return;
  if (waiting.length >= MAX_CLIENTS) {
    safeSend(client, { type: 'error', message: 'The matchmaking queue is full. Try again later.' });
    return;
  }

  let remainingCandidates = waiting.length;
  while (remainingCandidates > 0) {
    remainingCandidates -= 1;
    const other = waiting.shift();
    if (!other || other.readyState !== WebSocket.OPEN || other.partner || !other.skin512Joined) continue;

    // Avoid immediately re-pairing the same two clients after a failed ICE attempt.
    const now = Date.now();
    if (other.lastPeerId === client.clientId && other.lastPeerUntil > now) {
      waiting.push(other);
      continue;
    }
    if (client.lastPeerId === other.clientId && client.lastPeerUntil > now) {
      waiting.push(other);
      continue;
    }

    other.partner = client;
    client.partner = other;
    other.role = 'offerer';
    client.role = 'answerer';
    other.pairId = client.pairId = crypto.randomUUID();
    other.lastPeerId = client.clientId;
    client.lastPeerId = other.clientId;
    other.lastPeerUntil = client.lastPeerUntil = now + 30_000;

    safeSend(other, { type: 'matched', role: 'offerer', peer: client.playerName });
    safeSend(client, { type: 'matched', role: 'answerer', peer: other.playerName });
    return;
  }

  waiting.push(client);
  safeSend(client, { type: 'waiting' });
}

function releasePair(client, reason, requeuePartner = true) {
  removeFromQueue(client);
  const other = client.partner;
  client.partner = null;
  client.role = null;
  client.pairId = null;
  if (other && other.partner === client) {
    other.partner = null;
    other.role = null;
    other.pairId = null;
    safeSend(other, { type: 'peer_left', reason: reason || 'The other user left.' });
    if (requeuePartner) queueClient(other);
  }
}

function parseMessage(data, isBinary) {
  if (isBinary) throw new Error('Binary messages are not accepted by the signaling service.');
  const raw = data.toString('utf8');
  if (raw.length > MAX_SIGNAL_CHARS) throw new Error('Signaling message is too large.');
  const message = JSON.parse(raw);
  if (!message || typeof message !== 'object' || Array.isArray(message)) {
    throw new Error('Invalid signaling message.');
  }
  return message;
}

function allowMessage(client) {
  const now = Date.now();
  if (now - client.rateWindowStart >= RATE_WINDOW_MS) {
    client.rateWindowStart = now;
    client.messageCount = 0;
  }
  client.messageCount += 1;
  return client.messageCount <= MAX_MESSAGES_PER_WINDOW;
}

wss.on('connection', (socket) => {
  if (clients.size >= MAX_CLIENTS) {
    safeSend(socket, { type: 'error', message: 'The matchmaking service is at capacity.' });
    socket.close(1013, 'At capacity');
    return;
  }

  socket.skin512Joined = false;
  socket.presenceJoined = false;
  socket.presenceRoom = null;
  socket.presenceUuid = null;
  socket.clientId = crypto.randomUUID();
  socket.lastPeerId = null;
  socket.lastPeerUntil = 0;
  socket.playerName = 'Minecraft Player';
  socket.partner = null;
  socket.role = null;
  socket.pairId = null;
  socket.rateWindowStart = Date.now();
  socket.messageCount = 0;
  clients.add(socket);

  socket.on('message', (data, isBinary) => {
    try {
      if (!allowMessage(socket)) throw new Error('Message rate limit exceeded.');
      const message = parseMessage(data, isBinary);
      const type = typeof message.type === 'string' ? message.type : '';

      if (type === 'presence_join') {
        if (socket.presenceJoined || socket.skin512Joined) throw new Error('This connection has already joined a service.');
        if (message.protocol !== 1 || message.client !== 'skin512-presence-v1') {
          throw new Error('Incompatible Skin 512 presence protocol.');
        }
        const uuid = typeof message.uuid === 'string' ? message.uuid.toLowerCase() : '';
        const roomKey = typeof message.room === 'string' ? message.room.toLowerCase() : '';
        if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(uuid)) {
          throw new Error('Invalid player UUID for presence.');
        }
        if (!/^[0-9a-f]{64}$/.test(roomKey)) throw new Error('Invalid server room key.');
        let room = presenceRooms.get(roomKey);
        if (!room) {
          room = new Map();
          presenceRooms.set(roomKey, room);
        }
        if (!room.has(uuid) && room.size >= MAX_PRESENCE_PER_ROOM) {
          throw new Error('This Minecraft server has reached the presence limit.');
        }
        const previous = room.get(uuid);
        if (previous && previous !== socket) {
          previous.presenceJoined = false;
          previous.presenceRoom = null;
          previous.presenceUuid = null;
          previous.close(4001, 'Presence superseded by a newer session');
        }
        socket.presenceJoined = true;
        socket.presenceRoom = roomKey;
        socket.presenceUuid = uuid;
        socket.playerName = cleanName(message.player);
        room.set(uuid, socket);
        presenceSnapshot(roomKey);
        return;
      }

      if (type === 'presence_ping' && socket.presenceJoined) {
        safeSend(socket, { type: 'presence_pong' });
        return;
      }

      if (type === 'join') {
        if (socket.skin512Joined || socket.presenceJoined) throw new Error('This client has already joined a service.');
        if (message.protocol !== 1 || message.client !== PROTOCOL) {
          throw new Error('Incompatible Skin 512 matchmaking protocol.');
        }
        socket.skin512Joined = true;
        socket.playerName = cleanName(message.player);
        queueClient(socket);
        return;
      }

      if (!socket.skin512Joined) throw new Error('Join the matchmaking service first.');

      if (type === 'requeue') {
        releasePair(socket, 'The peer is looking for another match.', true);
        queueClient(socket);
        return;
      }

      if (type === 'offer' || type === 'answer') {
        if (!socket.partner || socket.partner.readyState !== WebSocket.OPEN) {
          safeSend(socket, { type: 'peer_left', reason: 'The matched peer is no longer available.' });
          queueClient(socket);
          return;
        }
        if ((type === 'offer' && socket.role !== 'offerer') ||
            (type === 'answer' && socket.role !== 'answerer')) {
          throw new Error('Unexpected signaling role.');
        }
        if (typeof message.sdp !== 'string' || message.sdp.length < 20 || message.sdp.length > MAX_SIGNAL_CHARS) {
          throw new Error('Invalid SDP description.');
        }
        safeSend(socket.partner, { type, sdp: message.sdp });
        return;
      }

      throw new Error('Unknown signaling message type.');
    } catch (error) {
      safeSend(socket, { type: 'error', message: error.message || 'Invalid signaling request.' });
      if (/rate limit|too large|Invalid|Unexpected/.test(error.message || '')) {
        socket.close(1008, 'Invalid signaling request');
      }
    }
  });

  socket.on('close', () => {
    removePresence(socket);
    releasePair(socket, 'The other user disconnected.', true);
    removeFromQueue(socket);
    clients.delete(socket);
  });

  socket.on('error', () => {
    removePresence(socket);
    releasePair(socket, 'The other user disconnected.', true);
    removeFromQueue(socket);
    clients.delete(socket);
  });
});

const heartbeat = setInterval(() => {
  for (const socket of clients) {
    if (socket.isAlive === false) {
      socket.terminate();
      continue;
    }
    socket.isAlive = false;
    socket.ping();
  }
}, 30_000);

wss.on('connection', (socket) => {
  socket.isAlive = true;
  socket.on('pong', () => { socket.isAlive = true; });
});

httpServer.listen(PORT, HOST, () => {
  console.log(`Skin 512 matchmaking listening on http://${HOST}:${PORT}${WS_PATH}`);
});

function shutdown() {
  clearInterval(heartbeat);
  for (const socket of clients) socket.close(1001, 'Server shutting down');
  wss.close(() => httpServer.close(() => process.exit(0)));
  setTimeout(() => process.exit(1), 5_000).unref();
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
