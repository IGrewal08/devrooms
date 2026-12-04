import 'dotenv/config';
import http from 'node:http';
import express from 'express';
import cors from 'cors';
import path from 'path';
import { fileURLToPath } from 'url';
import jwt from 'jsonwebtoken';
import { attachSocket } from './socket';
import { forward } from './forward';
import { attachSocket, saveAndBroadcast } from './socket';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = process.env.PORT || 4000;

app.use(express.static(path.join(__dirname, 'public')));
app.use(cors({ origin: 'http://localhost:5173' }));
app.use(express.json({ limit: '10kb' }));

const server = http.createServer(app);
const io = attachSocket(server);

const SERVICES = {
  users: process.env.user || 'http://localhost:4001',
  rooms: process.env.room || 'http://localhost:4002',
  ai: process.env.ai || 'http://localhost:4003',
};

// paths that do not require JWT authentication
const PUBLIC_PATHS = new Set(['/api/auth/register', '/api/auth/login']);

// ---------- Callback: for socket handlers to fetch back data ----------
export async function callService(
  serviceName,
  path,
  { method = 'GET', body, userId } = {},
) {
  const headers = { 'Content-Type': 'application/json' };
  if (userId) headers['x-user-id'] = userId;

  const upstream = await fetch(`${SERVICES[serviceName]}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });

  const text = upstream.status === 204 ? '' : await upstream.text();
  return { status: upstream.status, data: text ? JSON.parse(text) : null };
}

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
  const allUp = Object.values(results).every((s) => s === 'up');
  res.status(allUp ? 200 : 503).json({ gateway: 'up', services: results });
});

// ---------- JWT ----------
app.use('/api', (req, res, next) => {
  const path = req.originalUrl.split('?')[0];
  if (PUBLIC_PATHS.has(path)) return next();

  const header = req.get('authorization') ?? '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) return res.status(401).json({ error: 'Missing token' });

  try {
    const payload = jwt.verify(token, process.env.JWT_SECRET, {
      algorithms: ['HS256'],
    });
    req.userId = payload.sub;
    next();
  } catch {
    res.status(401).json({ error: 'Invalid or expired token' });
  }
});

// ---------- Helper: forward a request to a service ----------
async function forward(res, serviceName, path, options = {}) {
  // set pre-defined and defaults
  const { method = 'GET', body, userId } = options;
  const headers = { 'Content-Type': 'application/json' };
  if (userId) headers['x-user-id'] = userId; // attach userId to header
  if (process.env.SERVICE_API_KEY) {
    headers['x-api-key'] = process.env.SERVICE_API_KEY; // internal routes validation only
  }

  let upstream;
  try {
    upstream = await fetch(`${SERVICES[serviceName]}${path}`, {
      method,
      headers,
      body:
        body !== undefined && method !== 'GET' && method !== 'DELETE'
          ? JSON.stringify(body)
          : undefined,
    });
  } catch {
    return res.status(502).json({
      error: `The API Gateway could not reach the ${serviceName} service.`,
    });
  }

  // for no body on delete simply return status code
  const rawText = await upstream.text();
  let data;
  try {
    data = rawText ? JSON.parse(rawText) : null;
  } catch {
    data = rawText;
  }

  return res.status(upstream.status).json(data);
}

// ---------- User ----------
app.get('/api/auth/me', async (req, res) => {
  await forward(res, 'users', '/auth/me', { userId: req.userId });
});

app.post('/api/auth/register', async (req, res) => {
  await forward(res, 'users', 'auth/register', {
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

app.get('/api/rooms', (req, res) => {
  forward(res, 'rooms', '/rooms', { userId: req.userId });
});

app.get('/api/rooms/:id', (req, res) => {
  forward(res, 'rooms', `/rooms/${encodeURIComponent(req.params.id)}`, {
    userId: req.userId,
  });
});

app.post('/api/rooms', (req, res) => {
  forward(res, 'rooms', '/rooms', {
    method: 'POST',
    body: req.body,
    userId: req.userId,
  });
});

app.patch('/api/rooms/:id', (req, res) => {
  forward(res, 'rooms', `/rooms/${encodeURIComponent(req.params.id)}`, {
    method: 'PATCH',
    body: req.body,
    userId: req.userId,
  });
});

app.delete('/api/rooms/:id', (req, res) => {
  forward(res, 'rooms'`/rooms/${encodeURIComponent(req.params.id)}`, {
    method: 'DELETE',
    userId: req.userId,
  });
  callService('ai', `internal/rooms/${encodeURIComponent(req.params.id)}`, {
    method: 'DELETE',
    userId: req.userId,
  });
});

// --- Members ---
app.get('/api/rooms/:id/members', (req, res) => {
  forward(res, 'rooms', `/rooms/${encodeURIComponent(req.params.id)}/members`, {
    userId: req.userId,
  });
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
    res.status(status).json(data);
  } catch {
    res
      .status(502)
      .json({ error: 'The API Gateway could not reach the rooms service.' });
  }
});

app.delete('/api/rooms/:id/members/me', (req, res) => {
  forward(
    res,
    'rooms',
    `/rooms/${encodeURIComponent(req.params.id)}/members/me`,
    {
      method: 'DELETE',
      userId: req.userId,
    },
  );
});

// --- Messages ---
app.get('/api/rooms/:id/messages', (req, res) => {
  forward(
    res,
    'rooms',
    `/rooms/${encodeURIComponent(req.params.id)}/messages${qs(req)}`,
    {
      userId: req.userId,
    },
  );
});

app.post('/api/rooms/:id/messages', async (req, res) => {
  const result = await saveAndBroadcast(
    io,
    req.params.id,
    req.userId,
    req.body?.body,
  );
  res
    .status(result.ok ? 201 : 400)
    .json(result.ok ? result.message : { error: result.error });
  forward(
    res,
    'rooms',
    `/rooms/${encodeURIComponent(req.params.id)}/messages`,
    {
      method: 'POST',
      body: req.body,
      userId: req.userId,
    },
  );
});

app.patch('/api/rooms/:id/messages/:messageId', async (req, res) => {
  const { id, messageId } = req.params;
  try {
    const { status, data } = await callService(
      'rooms',
      `/rooms/${encodeURIComponent(id)}/messages/${encodeURIComponent(messageId)}`,
      { method: 'PATCH', body: req.body, userId: req.userId },
    );

    if (status === 200) {
      // Clients in the room replace the old message with the edited one
      io.to(`room:${id}`).emit('chat:message:updated', data);
    }
    res.status(status).json(data);
  } catch {
    res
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
      // 204 has no body, so the gateway builds the event payload itself
      io.to(`room:${id}`).emit('chat:message:deleted', {
        roomId: id,
        messageId,
      });
      return res.status(204).end();
    }
    res.status(status).json(data);
  } catch {
    res
      .status(502)
      .json({ error: 'The API Gateway could not reach the rooms service.' });
  }
});

// --- Invites ---
app.post('/api/rooms/:id/invites', (req, res) => {
  forward(
    res,
    'rooms',
    `/invites/${encodeURIComponent(req.params.id)}/create`,
    {
      method: 'POST',
      body: req.body,
      userId: req.userId,
    },
  );
});

app.post('/api/invites/join', (req, res) => {
  forward(res, 'rooms', '/invites/join', {
    method: 'POST',
    body: req.body,
    userId: req.userId,
  });
});

// ---------- AI ----------
app.get('/api/rooms/:id/summary', (req, res) => {
  forward(res, 'ai', `/rooms/${encodeURIComponent(req.params.id)}/summary`, {
    userId: req.userId,
  });
});

app.post('/api/rooms/:id/summary', (req, res) => {
  forward(res, 'ai', `/rooms/${encodeURIComponent(req.params.id)}/summary`, {
    method: 'POST',
    userId: req.userId,
  });
});

// TODO
app.get('/api/rooms/:id/diagram', (req, res) => {});

app.post('/api/rooms/:id/diagram', (req, res) => {});

// ---------- Other ----------
app.use((err, req, res, next) => {
  res
    .status(err.status || 500)
    .json({ error: 'Request body is not valid JSON.' });
});

server.listen(PORT, () => {
  console.log(`api-gateway listening on port ${PORT}`);
});
