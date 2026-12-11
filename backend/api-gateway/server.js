import fs from 'node:fs';
import dotenv from 'dotenv';
import http from 'node:http';
import express from 'express';
import cors from 'cors';
import path from 'path';
import { fileURLToPath } from 'url';
import jwt from 'jsonwebtoken';
import { Server } from 'socket.io';
import swaggerUi from 'swagger-ui-express';
import YAML from 'yaml';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

dotenv.config({ path: path.resolve(__dirname, '../.env') });
dotenv.config();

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

function extractSummaryText(value) {
    if (typeof value === 'string') return value;
    if (value && typeof value === 'object') {
        if (typeof value.summary === 'string') return value.summary;
        if (typeof value.text === 'string') return value.text;
        if (typeof value.content === 'string') return value.content;
    }
    return '';
}

// Create express server ensuring only valid origins are accepted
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

// ---------- Callback: for socket handlers & forward to call upstream services ----------
export async function callService(
    serviceName,
    servicePath,
    { method = 'GET', body, userId } = {},
) {
    const headers = { 'Content-Type': 'application/json' };
    if (userId) headers['x-user-id'] = userId;
    if (SERVICE_API_KEY) {
        headers['x-api-key'] = SERVICE_API_KEY;
    }

    const upstream = await fetch(`${SERVICES[serviceName]}${servicePath}`, {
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
async function forward(res, serviceName, servicePath, options = {}) {
    try {
        const { status, data } = await callService(
            serviceName,
            servicePath,
            options,
        );
        if (status === 204) {
            return res.status(204).end();
        }
        return res.status(status).json(data);
    } catch {
        console.error(
            `[gateway] Error forwarding to ${serviceName}${servicePath} service.`,
        );
        return res.status(502).json({
            error: `The API Gateway could not reach the ${serviceName} service.`,
        });
    }
}

// attach websocket and attached socket.io event listeners (emits)
function attachSocket(httpServer) {
    const socketServer = new Server(httpServer, {
        cors: { origin: ALLOWED_ORIGINS },
        credentials: true,
    });

    // Ensure same JWT check as REST but for WebSockets
    socketServer.use((socket, next) => {
        console.log(
            '[gateway] socket auth token present:',
            Boolean(socket.handshake.auth?.token),
        );
        try {
            const payload = jwt.verify(socket.handshake.auth?.token, JWT_SECRET, {
                algorithms: ['HS256'],
            });
            socket.data.userId = payload.sub || payload.id;
            next();
        } catch {
            next(new Error('unauthorized'));
        }
    });

    socketServer.on('connection', (socket) => {
        console.log(
            '[gateway] connected socket=',
            socket.id,
            'userId=',
            socket.data.userId,
        );
        const { userId } = socket.data;
  // user connects to socket
  io.on('connection', (socket) => {
    console.log(
      '[gateway] connected socket=',
      socket.id,
      'userId=',
      socket.data.userId,
    );
    const { userId } = socket.data;

        // Per-user room so the gateway can remove a kicked user from a room
        socket.join(`user:${userId}`);

        socket.on('room:join', async ({ roomId } = {}, ack) => {
            console.log(
                '[gateway] room:join from userId=',
                socket.data.userId,
                'roomId=',
                roomId,
            );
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
                ack?.({ ok: true });
            } catch {
                ack?.({ ok: false, error: 'Room service unavailable' });
            }
        });

        socket.on('room:leave', async ({ roomId } = {}, ack) => {
            try {
                await socket.leave(`room:${roomId}`);
                await broadcastRoomPresence(socketServer, roomId);
                ack?.({ ok: true });
            } catch {
                ack?.({ ok: false, error: 'Could not leave room' });
            }
        });

        socket.on('disconnecting', async () => {
            for (const roomName of socket.rooms) {
                if (roomName.startsWith('room:')) {
                    const roomId = roomName.slice('room:'.length);
                    setImmediate(() => broadcastRoomPresence(socketServer, roomId));
                }
            }
        });

        socket.on('chat:send', async (payload, ack) => {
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
            ack?.(result);
        });
    });

    return socketServer;
}

// Compute online user IDs in a socket room and emit presence
async function broadcastRoomPresence(socketServer, roomId) {
    if (!roomId) return;
    const sockets = await socketServer.in(`room:${roomId}`).fetchSockets();
    const onlineUserIds = [
        ...new Set(sockets.map((s) => s.data?.userId).filter(Boolean)),
    ];
    socketServer
        .to(`room:${roomId}`)
        .emit('room:presence', { roomId, onlineUserIds });
}

// Shared broadcasting so socket handler and REST route behave the same
async function saveAndBroadcast(socketServer, roomId, userId, body) {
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
        socketServer.to(`room:${roomId}`).emit('chat:message', {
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
app.use('/api', (req, res, next) => {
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
        next();
    } catch {
        res.status(401).json({ error: 'Invalid or expired token' });
    }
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
            io.to(`room:${id}`).emit('room:deleted', { roomId: id });
            io.in(`room:${id}`).socketsLeave(`room:${id}`);

            await callService('ai', `/internal/rooms/${encodeURIComponent(id)}`, {
                method: 'DELETE',
                userId: req.userId,
            }).catch((err) => {
                console.error(
                    '[gateway] Failed to clean up AI data for deleted room:',
                    err,
                );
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
            await broadcastRoomPresence(io, id);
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
            await broadcastRoomPresence(io, id);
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
        res.status(status).json(updated);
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
            const summaryText = extractSummaryText(data.summary);
            const liveMessage = data.postedMessage || {
                id: `summary-${Date.now()}`,
                room_id: id,
                poster_id: req.userId,
                body: summaryText ? `[AI Summary] ${summaryText}` : '',
                message: summaryText ? `[AI Summary] ${summaryText}` : '',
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

// ---------- Error Handler ----------
app.use((err, req, res, _next) => {
    if (err?.type === 'entity.parse.failed') {
        return res.status(400).json({ error: 'Request body is not valid JSON.' });
    }
    return res
        .status(err?.status || 500)
        .json({ error: err?.message || 'Internal server error.' });
});

server.listen(PORT, () => {
    console.log(`api-gateway listening on port ${PORT}`);
});