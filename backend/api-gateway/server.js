import dotenv from 'dotenv';
import http from 'node:http';
import express from 'express';
import cors from 'cors';
import path from 'path';
import { fileURLToPath } from 'url';
import jwt from 'jsonwebtoken';
import { forward } from './forward.js';
import { attachSocket, saveAndBroadcast } from './socket.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
dotenv.config({ path: path.join(__dirname, '..', '.env') });

const app = express();
const PORT = process.env.GATEWAY_PORT || process.env.PORT || 4000;
const JWT_SECRET = process.env.JWT_SECRET || 'secret';

app.use(express.static(path.join(__dirname, 'public')));
app.use(cors({ origin: process.env.CLIENT_ORIGIN || 'http://localhost:5173' }));
app.use(express.json({ limit: '10kb' }));

const server = http.createServer(app);
const io = attachSocket(server);

const SERVICES = {
    users: process.env.USER_SERVICE_URL || process.env.user || 'http://localhost:4001',
    rooms: process.env.ROOM_SERVICE_URL || process.env.room || 'http://localhost:4002',
    ai: process.env.AI_SERVICE_URL || process.env.ai || 'http://localhost:4003',
    wiki: process.env.WIKI_SERVICE_URL || 'http://localhost:4004',
};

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
    servicePath,
    { method = 'GET', body, userId } = {},
) {
    const headers = { 'Content-Type': 'application/json' };
    if (userId) headers['x-user-id'] = userId;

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

// ---------- User ----------
app.post('/api/auth/register', (req, res) => {
    forward(res, 'users', '/auth/register', { method: 'POST', body: req.body });
});

app.post('/api/auth/login', (req, res) => {
    forward(res, 'users', '/auth/login', { method: 'POST', body: req.body });
});

app.get('/api/users/me', (req, res) => {
    forward(res, 'users', '/users/me', { userId: req.userId });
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
            return res.status(204).end();
        }
        res.status(status).json(data);
    } catch {
        res
            .status(502)
            .json({ error: 'The API Gateway could not reach the rooms service.' });
    }
});

// --- Members ---
app.get('/api/rooms/:id/members', (req, res) => {
    forward(res, 'rooms', `/rooms/${encodeURIComponent(req.params.id)}/members`, {
        userId: req.userId,
    });
});

// Must come BEFORE /members/:memberId so "me" is not captured as :memberId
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
            return res.status(204).end();
        }
        res.status(status).json(data);
    } catch {
        res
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
        res.status(status).json(data);
    } catch {
        res
            .status(502)
            .json({ error: 'The API Gateway could not reach the rooms service.' });
    }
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
        .status(result.ok ? 201 : result.status || 400)
        .json(result.ok ? result.message : { error: result.error });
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
        `/rooms/${encodeURIComponent(req.params.id)}/invites`,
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
            io.to(`room:${id}`).emit('room:summary', data);
        }
        res.status(status).json(data);
    } catch {
        res
            .status(502)
            .json({ error: 'The API Gateway could not reach the ai service.' });
    }
});

// ---------- Other ----------
app.use((err, req, res, next) => {
    res
        .status(err.status || 500)
        .json({ error: 'Request body is not valid JSON.' });
});

server.listen(PORT, () => {
    console.log(`api-gateway listening on port ${PORT}`);
});