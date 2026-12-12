import fs from 'node:fs';
import http from 'node:http';
import express from 'express';
import cors from 'cors';
import path from 'path';
import { fileURLToPath } from 'url';
import jwt from 'jsonwebtoken';
import { Server } from 'socket.io';
import swaggerUi from 'swagger-ui-express';
import YAML from 'yaml';
import dotenv from 'dotenv';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

dotenv.config({ path: path.resolve(__dirname, '../.env') });

// Load .env values
const PORT = process.env.GATEWAY_PORT || 3000;
const JWT_SECRET = process.env.JWT_SECRET || 'secret';
const CLIENT_ORIGIN = process.env.CLIENT_ORIGIN || 'http://localhost:5173';
const ALLOWED_ORIGINS = [CLIENT_ORIGIN, /^http:\/\/localhost:517[3-9]$/].filter(
  Boolean,
);
const SERVICE_API_KEY = process.env.SERVICE_API_KEY || 'devrooms-internal-key';

const SERVICES = {
  users: process.env.USER_SERVICE_URL || 'http://localhost:4001',
  rooms: process.env.ROOM_SERVICE_URL || 'http://localhost:4002',
  ai: process.env.AI_SERVICE_URL || 'http://localhost:4003',
  wiki: process.env.WIKI_SERVICE_URL || 'http://localhost:4004',
};

// evaluate user payload and return a formatted object
const sendSchema = {
  safeParse(payload) {
    const roomId = payload?.roomId;
    const body = typeof payload?.body === 'string' ? payload.body.trim() : '';
    if (!roomId || !body) {
      return { success: false };
    }
    return { success: true, data: { roomId: String(roomId), body } };
  },
};

// create express server ensures only valid origins are accepted
const app = express();
app.use(express.static(path.join(__dirname, 'public')));
app.use(
  cors({
    origin: ALLOWED_ORIGINS,
  }),
);
app.use(express.json({ limit: '10kb' }));

// Swagger UI at /docs (public)
const openapiDoc = YAML.parse(
  fs.readFileSync(new URL('./openapi.yaml', import.meta.url), 'utf8'),
);
app.use('/docs', swaggerUi.serve, swaggerUi.setup(openapiDoc));

const server = http.createServer(app);
const io = attachSocket(server);

// Paths that do not require JWT authentication
const PUBLIC_PATHS = new Set(['/api/auth/register', '/api/auth/login']);

// Helper to preserve query strings when forwarding requests
const qs = (req) =>
  req.originalUrl.includes('?')
    ? req.originalUrl.slice(req.originalUrl.indexOf('?'))
    : '';

// ---------- Callback: for socket handlers & forward.js to call upstream services ----------
export async function callService(
  serviceName,
  requestPath,
  { method = 'GET', body, userId } = {},
) {
  const headers = { 'Content-Type': 'application/json' };
  if (userId) headers['x-user-id'] = userId;
  if (SERVICE_API_KEY) {
    headers['x-api-key'] = SERVICE_API_KEY;
  }

  const upstream = await fetch(`${SERVICES[serviceName]}${requestPath}`, {
    method,
    headers,
    body:
      body !== undefined && method !== 'GET' && method !== 'DELETE'
        ? JSON.stringify(body)
        : undefined,
  });

  const text = upstream.status === 204 ? '' : await upstream.text();
  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { message: text };
    }
  }

  return { status: upstream.status, data };
}

// ---------- Helper: forward a request to a service ----------
async function forward(res, serviceName, requestPath, options = {}) {
  try {
    const { status, data } = await callService(
      serviceName,
      requestPath,
      options,
    );
    if (status === 204) {
      return res.status(204).end();
    }
    return res.status(status).json(data);
  } catch {
    console.error(
      `[gateway] Error forwarding to ${serviceName}${requestPath} service.`,
    );
    return res.status(502).json({
      error: `The API Gateway could not reach the ${serviceName} service.`,
    });
  }
}

// attach websocket and attached socket.io event listeners (emits)
function attachSocket(httpServer) {
  const socketServer = new Server(httpServer, {
    cors: { origin: ALLOWED_ORIGINS, credentials: true },
  });

  // Verifies the handshake JWT and attaches userId to socket.data
  const authenticateSocket = (socket, next) => {
    try {
      const payload = jwt.verify(socket.handshake.auth?.token, JWT_SECRET, {
        algorithms: ['HS256'],
      });
      socket.data.userId = payload.sub || payload.id;
      return next();
    } catch {
      return next(new Error('unauthorized'));
    }
  };

  socketServer.use(authenticateSocket);

  // Handles individual socket connections and registers per-socket event listeners
  const handleConnection = (socket) => {
    const { userId } = socket.data;

    // Join a private per-user channel for targeted kick/leave notifications
    socket.join(`user:${userId}`);

    // Validates room membership and joins the socket to the room presence channel
    const handleRoomJoin = async ({ roomId } = {}, ack) => {
      const normalizedRoomId = roomId != null ? String(roomId) : '';
      if (!normalizedRoomId) {
        return ack?.({ ok: false, error: 'Missing roomId' });
      }
      try {
        const { status } = await callService(
          'rooms',
          `/rooms/${encodeURIComponent(normalizedRoomId)}`,
          { userId },
        );
        if (status !== 200) {
          return ack?.({ ok: false, error: 'Not a member of this room' });
        }

        await socket.join(`room:${normalizedRoomId}`);
        await broadcastRoomPresence(socketServer, normalizedRoomId);
        return ack?.({ ok: true });
      } catch {
        return ack?.({ ok: false, error: 'Room service unavailable' });
      }
    };

    // Removes the socket from a room channel and rebroadcasts room presence
    const handleRoomLeave = async ({ roomId } = {}, ack) => {
      const normalizedRoomId = roomId != null ? String(roomId) : '';
      if (!normalizedRoomId) {
        return ack?.({ ok: false, error: 'Missing roomId' });
      }
      try {
        await socket.leave(`room:${normalizedRoomId}`);
        await broadcastRoomPresence(socketServer, normalizedRoomId);
        return ack?.({ ok: true });
      } catch {
        return ack?.({ ok: false, error: 'Could not leave room' });
      }
    };

    // Defers presence updates slightly during disconnect so socket.rooms reflects the departure
    const handleDisconnecting = async () => {
      for (const roomName of socket.rooms) {
        if (roomName.startsWith('room:')) {
          const roomId = roomName.slice('room:'.length);
          // Schedules presence broadcast after the disconnecting socket is removed
          const deferPresenceBroadcast = () => {
            broadcastRoomPresence(socketServer, roomId);
          };
          setImmediate(deferPresenceBroadcast);
        }
      }
    };

    // Validates and broadcasts outgoing chat messages sent over the socket
    const handleChatSend = async (payload, ack) => {
      const parsed = sendSchema.safeParse(payload);
      if (!parsed.success) {
        return ack?.({ ok: false, error: 'Invalid message' });
      }

      const result = await saveAndBroadcast(
        socketServer,
        parsed.data.roomId,
        userId,
        parsed.data.body,
      );
      return ack?.(result);
    };

    socket.on('room:join', handleRoomJoin);
    socket.on('room:leave', handleRoomLeave);
    socket.on('disconnecting', handleDisconnecting);
    socket.on('chat:send', handleChatSend);
  };

  socketServer.on('connection', handleConnection);

  return socketServer;
}

// Helper function to compute online user IDs in a socket room and emit presence
async function broadcastRoomPresence(socketIo, roomId) {
  if (!roomId) return;
  const normalizedRoomId = String(roomId);
  const sockets = await socketIo.in(`room:${normalizedRoomId}`).fetchSockets();

  // Extracts a string user ID from a connected socket
  const extractSocketUserId = (s) =>
    s.data?.userId != null ? String(s.data.userId) : '';

  const onlineUsersIds = [
    ...new Set(sockets.map(extractSocketUserId).filter(Boolean)),
  ];
  socketIo.to(`room:${normalizedRoomId}`).emit('room:presence', {
    roomId: normalizedRoomId,
    onlineUsersIds,
  });
}

// Shared broadcasting so socket handler and REST route can both behave the same (calls service on api-gateway)
async function saveAndBroadcast(socketIo, roomId, userId, body) {
  try {
    const { status, data } = await callService(
      'rooms',
      `/rooms/${encodeURIComponent(roomId)}/messages`,
      { method: 'POST', body: { body }, userId },
    );
    if (status !== 201) {
      return { ok: false, error: data?.error ?? 'Failed to send message' };
    }

    const message = data?.data || data;
    socketIo.to(`room:${roomId}`).emit('chat:message', {
      ...message,
      room_id: message.room_id || message.roomId || roomId,
    });
    return { ok: true, message };
  } catch (err) {
    console.error('[saveAndBroadcast] Error:', err);
    return { ok: false, error: 'Failed to send message' };
  }
}

// ---------- JWT ----------
const verifyJwtMiddleware = (req, res, next) => {
  const reqPath = req.originalUrl.split('?')[0];
  if (PUBLIC_PATHS.has(reqPath)) return next();

  const header = req.get('authorization') ?? '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) return res.status(401).json({ error: 'Missing token' });

  try {
    const payload = jwt.verify(token, JWT_SECRET, {
      algorithms: ['HS256'],
    });
    req.userId = payload.sub || payload.id;
    return next();
  } catch {
    return res.status(401).json({ error: 'Invalid or expired token' });
  }
};

app.use('/api', verifyJwtMiddleware);

// ---------- Health ----------
app.get('/api/health', async (req, res) => {
  const results = {};

  for (const [name, url] of Object.entries(SERVICES)) {
    try {
      const response = await fetch(`${url}/health`);
      results[name] = response.ok ? 'up' : 'down';
    } catch {
      results[name] = 'down';
    }
  }
  // Checks whether every upstream microservice reported healthy status
  const isServiceUp = (status) => status === 'up';
  const allUp = Object.values(results).every(isServiceUp);
  return res
    .status(allUp ? 200 : 503)
    .json({ gateway: 'up', services: results });
});

// ---------- User ----------
app.get('/api/auth/me', async (req, res) => {
  await forward(res, 'users', '/auth/me', { userId: req.userId });
});

app.post('/api/auth/register', async (req, res) => {
  await forward(res, 'users', '/auth/register', {
    method: 'POST',
    body: req.body,
  });
});

app.post('/api/auth/login', async (req, res) => {
  await forward(res, 'users', '/auth/login', {
    method: 'POST',
    body: req.body,
  });
});

app.get('/api/users/me', async (req, res) => {
  await forward(res, 'users', '/users/me', { userId: req.userId });
});

// ---------- Room ----------
app.get('/api/rooms', async (req, res) => {
  await forward(res, 'rooms', '/rooms', { userId: req.userId });
});

app.get('/api/rooms/:id', async (req, res) => {
  await forward(res, 'rooms', `/rooms/${encodeURIComponent(req.params.id)}`, {
    userId: req.userId,
  });
});

app.post('/api/rooms', async (req, res) => {
  await forward(res, 'rooms', '/rooms', {
    method: 'POST',
    body: req.body,
    userId: req.userId,
  });
});

app.patch('/api/rooms/:id', async (req, res) => {
  await forward(res, 'rooms', `/rooms/${encodeURIComponent(req.params.id)}`, {
    method: 'PATCH',
    body: req.body,
    userId: req.userId,
  });
});

app.delete('/api/rooms/:id', async (req, res) => {
  const { id } = req.params;
  try {
    const { status, data } = await callService(
      'rooms',
      `/rooms/${encodeURIComponent(id)}`,
      { method: 'DELETE', userId: req.userId },
    );

    if (status === 204) {
      io.in(`room:${id}`).socketsLeave(`room:${id}`);
      io.to(`room:${id}`).emit('room:deleted', { roomId: id });

      // Logs cleanup failures without failing the room deletion response
      const logAiCleanupError = (err) => {
        console.error(
          '[gateway] Failed to clean up AI data for deleted room:',
          err,
        );
      };

      await callService('ai', `/internal/rooms/${encodeURIComponent(id)}`, {
        method: 'DELETE',
        userId: req.userId,
      }).catch(logAiCleanupError);
      return res.status(204).end();
    }

    return res.status(status).json(data);
  } catch {
    return res
      .status(502)
      .json({ error: 'The API Gateway could not reach the rooms service.' });
  }
});

// --- Members ---
app.get('/api/rooms/:id/members', async (req, res) => {
  await forward(
    res,
    'rooms',
    `/rooms/${encodeURIComponent(req.params.id)}/members`,
    {
      userId: req.userId,
    },
  );
});

app.delete('/api/rooms/:id/members/me', async (req, res) => {
  const { id } = req.params;
  try {
    const { status, data } = await callService(
      'rooms',
      `/rooms/${encodeURIComponent(id)}/members/me`,
      { method: 'DELETE', userId: req.userId },
    );

    if (status === 204) {
      io.in(`user:${req.userId}`).socketsLeave(`room:${id}`);
      io.to(`user:${req.userId}`).emit('room:member:left', {
        roomId: id,
        userId: req.userId,
      });
      return res.status(204).end();
    }

    return res.status(status).json(data);
  } catch {
    return res
      .status(502)
      .json({ error: 'The API Gateway could not reach the rooms service.' });
  }
});

app.delete('/api/rooms/:id/members/:memberId', async (req, res) => {
  const { id, memberId } = req.params;
  try {
    const { status, data } = await callService(
      'rooms',
      `/rooms/${encodeURIComponent(id)}/members/${encodeURIComponent(memberId)}`,
      { method: 'DELETE', userId: req.userId },
    );

    if (status === 204) {
      io.in(`user:${memberId}`).socketsLeave(`room:${id}`);
      io.to(`user:${memberId}`).emit('room:removed', { roomId: id });
      return res.status(204).end();
    }

    return res.status(status).json(data);
  } catch {
    return res
      .status(502)
      .json({ error: 'The API Gateway could not reach the rooms service.' });
  }
});

// --- Messages ---
app.get('/api/rooms/:id/messages', async (req, res) => {
  await forward(
    res,
    'rooms',
    `/rooms/${encodeURIComponent(req.params.id)}/messages${qs(req)}`,
    {
      userId: req.userId,
    },
  );
});

app.post('/api/rooms/:id/messages', async (req, res) => {
  try {
    const result = await saveAndBroadcast(
      io,
      req.params.id,
      req.userId,
      req.body?.body,
    );
    if (!result.ok) {
      return res.status(400).json({ error: result.error });
    }
    return res.status(201).json(result.message);
  } catch {
    return res
      .status(502)
      .json({ error: 'The API Gateway could not reach the rooms service.' });
  }
});

app.patch('/api/rooms/:id/messages/:messageId', async (req, res) => {
  const { id, messageId } = req.params;
  try {
    const { status, data } = await callService(
      'rooms',
      `/rooms/${encodeURIComponent(id)}/messages/${encodeURIComponent(messageId)}`,
      { method: 'PATCH', body: req.body, userId: req.userId },
    );

    const updated = data?.data || data;
    if (status === 200) {
      io.to(`room:${id}`).emit('chat:message:updated', updated);
    }
    return res.status(status).json(updated);
  } catch {
    return res
      .status(502)
      .json({ error: 'The API Gateway could not reach the rooms service.' });
  }
});

app.delete('/api/rooms/:id/messages/:messageId', async (req, res) => {
  const { id, messageId } = req.params;
  try {
    const { status, data } = await callService(
      'rooms',
      `/rooms/${encodeURIComponent(id)}/messages/${encodeURIComponent(messageId)}`,
      { method: 'DELETE', userId: req.userId },
    );

    if (status === 204) {
      io.to(`room:${id}`).emit('chat:message:deleted', {
        roomId: id,
        messageId,
      });
      return res.status(204).end();
    }
    return res.status(status).json(data);
  } catch {
    return res
      .status(502)
      .json({ error: 'The API Gateway could not reach the rooms service.' });
  }
});

// --- Invites ---
app.post('/api/rooms/:id/invites', async (req, res) => {
  await forward(
    res,
    'rooms',
    `/rooms/${encodeURIComponent(req.params.id)}/invites`,
    {
      method: 'POST',
      body: req.body,
      userId: req.userId,
    },
  );
});

app.post('/api/invites/join', async (req, res) => {
  await forward(res, 'rooms', '/invites/join', {
    method: 'POST',
    body: req.body,
    userId: req.userId,
  });
});

// ---------- Wikipedia Wrapper ----------
app.get('/api/wiki/summary/:term', (req, res) => {
  forward(res, 'wiki', `/wiki/summary/${encodeURIComponent(req.params.term)}`, {
    userId: req.userId,
  });
});

// ---------- AI Summaries ----------
app.get('/api/rooms/:id/summary', (req, res) => {
  forward(res, 'ai', `/rooms/${encodeURIComponent(req.params.id)}/summary`, {
    userId: req.userId,
  });
});

app.post('/api/rooms/:id/summary', async (req, res) => {
  const { id } = req.params;
  try {
    const { status, data } = await callService(
      'ai',
      `/rooms/${encodeURIComponent(id)}/summary`,
      {
        method: 'POST',
        body: req.body,
        userId: req.userId,
      },
    );

    if (status === 200 && data) {
      const liveMessage = data.postedMessage || {
        id: `summary-${Date.now()}`,
        room_id: id,
        poster_id: req.userId,
        body: data.summary ? `[AI Summary] ${data.summary}` : '',
        message: data.summary ? `[AI Summary] ${data.summary}` : '',
        isAgent: true,
        is_ai: true,
        created_at: new Date().toISOString(),
      };

      io.to(`room:${id}`).emit('chat:message', liveMessage);
    }

    return res.status(status).json(data);
  } catch {
    return res
      .status(502)
      .json({ error: 'The API Gateway could not reach the AI service.' });
  }
});

// ---------- Other ----------
app.use((err, req, res, next) => {
  const status = err.status || 500;
  const message =
    err.exposeMessage ||
    (status === 400
      ? 'Request body is not valid JSON.'
      : 'Internal server error');
  return res.status(status).json({ error: message });
});

server.listen(PORT, () => {
  console.log(`api-gateway listening on port ${PORT}`);
});
