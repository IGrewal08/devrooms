import { Server } from 'socket.io';
import jwt from 'jsonwebtoken';
import { callService } from './server.js';

export function attachSocket(httpServer) {
    const io = new Server(httpServer, {
        cors: { origin: process.env.CLIENT_ORIGIN || 'http://localhost:5173' },
    });

    // ensure same JWT check as REST but for WebSockets
    io.use((socket, next) => {
        try {
            const payload = jwt.verify(
                socket.handshake.auth?.token,
                process.env.JWT_SECRET || 'secret',
                {
                    algorithms: ['HS256'],
                },
            );
            socket.data.userId = payload.sub || payload.id;
            next();
        } catch {
            next(new Error('unauthorized'));
        }
    });

    io.on('connection', (socket) => {
        const { userId } = socket.data;

        // per-user room, so the gateway can remove a kicked user from room
        socket.join(`user:${userId}`);

        socket.on('room:join', async ({ roomId } = {}, ack) => {
            try {
                // Room-service called with callService (api-gateway)
                const { status } = await callService(
                    'rooms',
                    `/rooms/${encodeURIComponent(roomId)}`,
                    { userId },
                );
                if (status !== 200) {
                    return ack?.({ ok: false, error: 'Not a member of this room' });
                }

                socket.join(`room:${roomId}`);
                ack?.({ ok: true });
            } catch {
                ack?.({ ok: false, error: 'Room service unavailable' });
            }
        });

        socket.on('chat:send', async (payload, ack) => {
            const roomId = payload?.roomId;
            const body = payload?.body;
            if (
                typeof roomId !== 'string' ||
                typeof body !== 'string' ||
                !body.trim()
            ) {
                return ack?.({ ok: false, error: 'Invalid message' });
            }

            const result = await saveAndBroadcast(io, roomId, userId, body);
            ack?.(result);
        });
    });

    return io;
}

// Shared broadcasting so socket handler and REST route can both behave the same (calls service on api-gateway)
export async function saveAndBroadcast(io, roomId, userId, body) {
    try {
        const { status, data } = await callService(
            'rooms',
            `/rooms/${encodeURIComponent(roomId)}/messages`,
            { method: 'POST', body: { body }, userId },
        );
        if (status !== 201) {
            return { ok: false, error: data?.error ?? 'Failed to send message' };
        }
        io.to(`room:${roomId}`).emit('chat:message', data);
        return { ok: true, message: data };
    } catch {
        return { ok: false, error: 'Failed to send message' };
    }
}