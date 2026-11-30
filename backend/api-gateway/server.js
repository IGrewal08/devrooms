import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import path from 'path';
import { fileURLToPath } from 'url';
import jwt from 'jsonwebtoken';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = process.env.PORT || 4000;

app.use(express.static(path.join(__dirname, 'public')));
app.use(cors({ origin: 'http://localhost:5173' }));
app.use(express.json({ limit: '10kb' }));

const SERVICES = {
  users: process.env.user || 'http://localhost:4001',
  rooms: process.env.room || 'http://localhost:4002',
  ai: process.env.ai || 'http://localhost:4003',
};

// paths that do not require JWT authentication
const PUBLIC_PATHS = new Set(['/api/auth/register', '/api/auth/login']);

// ---------- WebSockets ----------
// TODO: authenticate users once with socket connection
io.use((socket, next) => {
  //socket.data.userId = '';
  next();
});

io.on('connection', (socket) => {
  socket.on('room:join', async ({ roomId }, ack) => {
    try {
      // Check user membership in this room
      const member = await pool.query(
        `SELECT * FROM room_user WHERE user_id = $1 AND room_id = $2`,
        [socket.data.userId, roomId],
      );

      // only respond errors and success message to the sender
      if (!member) {
        return ack?.({ ok: false, error: 'Access to this room denied' });
      }

      await socket.join(roomId);
      ack?.({ ok: true, roomId });
    } catch (err) {
      ack?.({ ok: false, error: 'Failed to join room' });
    }
  });

  socket.on('chat:send', async ({ roomId, message }, ack) => {
    try {
      const response = await pool.query(
        `INSERT INTO message (room_id, poster_id, message) VALUES ($1, $2, $3)`[
          (roomId, socket.data.userId, message)
        ],
      );
      // emit the new message to everyone
      io.to(roomId).emit('chat:message', response);
      // let sender know if their message succeeded
      ack?.({ ok: true, message: response });
    } catch (err) {
      ack?.({ ok: false, error: 'Failed to send message' });
    }
  });

  socket.on('disconnect', ({ userId }, ack) => {
    ack?.at({
      ok: true,
      message: `[Socket.io] user ${userId} disconnected successfully.`,
    });
  });
});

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
    res.status(502).json({
      error: `The API Gateway could not reach the ${serviceName} service.`,
    });
  }

  // for no body on delete simply return status code
  if (upstream.status === 204) return res.status(204);

  try {
    const data = await upstream.json();
    res.status(upstream.status).json(data);
  } catch {
    res.status(upstream.status).json({
      error: `Upstream ${serviceName} returned invalid or non-JSON response.`,
    });
  }
}

// ---------- User ----------
app.get('/api/auth/me', (req, res) => {
  forward();
});

app.post('/api/auth/login');

app.post('/api/auth/register');

// ---------- Room ----------

app.get('/api/rooms');

app.get('/api/rooms/:id');

app.post('/api/rooms');

app.patch('/api/rooms/:id');

app.delete('/api/rooms/:id');

// --- Members ---
app.get('/api/rooms/:id/members');

app.post('/api/rooms/:id/members');

app.delete('/api/rooms/:id/members/:memberId');

app.delete('/api/rooms/:id/members/me');

// --- Messages ---
app.get('/api/rooms/:id/messages');

app.post('/api/rooms/:id/messages');

app.patch('/api/rooms/:id/messages/:messageId');

app.delete('/api/rooms/:id/messages/:messageId');

// --- Invites ---
app.post('/api/rooms/:id/invites');

app.post('/api/invites/join');

// GET /rooms   body: { userId }
app.get('/api/rooms', (req, res) => {
  forward(res, 'rooms', `/rooms`, {
    method: 'GET',
    body: req.body,
  });
});

// GET /rooms/:id   body: { userId }
app.get('/api/rooms/:id', (req, res) => {
  forward(res, 'rooms', `/rooms/${encodeURIComponent(req.params.id)}`);
});

// POST /rooms    body: { userId }
app.post('/api/rooms', (req, res) => {
  forward(res, 'rooms', '/rooms', { method: 'POST', body: req.body });
});

app.post('/api/rooms/:id/members', (req, res) => {
  forward(res, 'rooms', `/rooms/${encodeURIComponent(req.params.id)}/members`);
});

app.delete('/api/rooms/:id/members/:userId', (req, res) => {
  forward(
    res,
    'rooms',
    `/rooms/${encodeURIComponent(req.params.id)}/members/${encodeURIComponent(req.params.userId)}`,
  );
});

app.post('/api/rooms/:id/invites', (req, res) => {
  forward(res, 'rooms', `/rooms/${encodeURIComponent(req.params.id)}/invites`);
});

app.post('/api/invites/join', (req, res) => {
  forward(res, 'rooms', `/rooms/${encodeURIComponent(req.params.code)}/join`);
});

app.get('/api/rooms/:id/messages', (req, res) => {
  forward(res, 'rooms', `/rooms/${encodeURIComponent(req.params.id)}/messages`);
});

// ---------- AI ----------
app.get('/api/rooms/:id/summary', (req, res) => {});

app.post('/api/rooms/:id/summary', (req, res) => {});

app.get('/api/rooms/:id/diagram', (req, res) => {});

app.post('/api/rooms/:id/diagram', (req, res) => {});

// ---------- Other ----------
app.use((err, req, res, next) => {
  res
    .status(err.status || 500)
    .json({ error: 'Request body is not valid JSON.' });
});

httpServer.listen(PORT, (error) => {
  if (error) {
    throw new Error(error);
  }
  console.log(`Server listening on PORT ${PORT}.`);
});
