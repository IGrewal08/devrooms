import dotenv from 'dotenv';
import express from 'express';
import pool from '../db.config.js';
import crypto from 'crypto';
import fs from 'node:fs';
import cors from 'cors';
import swaggerUi from 'swagger-ui-express';
import YAML from 'yaml';

dotenv.config({ path: '../.env' });

const app = express();
const PORT = process.env.ROOM_SERVICE_PORT || 4002;
app.use(express.json());
app.use(cors());


const SERVICE_API_KEY = process.env.SERVICE_API_KEY || 'devrooms-internal-key';

const openapiDoc = YAML.parse(
    fs.readFileSync(new URL('./openapi.yaml', import.meta.url), 'utf8'),
);
app.use('/docs', swaggerUi.serve, swaggerUi.setup(openapiDoc));

app.use((req, res, next) => {
    if (req.path === '/health' || req.path.startsWith('/docs')) {
        return next();
    }
    if (req.get('x-api-key') !== SERVICE_API_KEY) {
        return res.status(401).json({ error: 'Invalid or missing x-api-key.' });
    }
    next();
});

// Validate type userId is a UUID
const UUID_RE =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isUuid(value) {
    return typeof value === 'string' && UUID_RE.test(value);
}

// Returns either "OWNER", "MEMBER", or null
async function getRole(roomId, userId) {
    const result = await pool.query(
        'SELECT role FROM room_users WHERE room_id = $1 AND user_id = $2',
        [roomId, userId],
    );
    return result.rows[0] ? result.rows[0].role : null;
}

// For shared route between public and internal routes
async function fetchMessages(roomId, before, limit) {
    const result = await pool.query(
        `SELECT message_id, room_id, poster_id, body, created_at 
    FROM messages WHERE room_id = $1 AND ($2::uuid IS NULL OR created_at < 
    (SELECT created_at FROM messages WHERE message_id = $2::uuid))
    ORDER BY created_at DESC LIMIT $3`,
        [roomId, before || null, limit],
    );
    return result.rows; // always return newest first
}

/**
 * all routes are protected x-user-id header so a middleware is used here
 */
function requireUser(req, res, next) {
    const userId = req.get('x-user-id');
    if (!isUuid(userId)) {
        return res.status(401).json({ error: 'Missing user identity' });
    }
    req.userId = userId;
    next();
}

/**
 * Middleware to check for routes that require role as membership within the room
 */
async function requireMember(req, res, next) {
    try {
        if (!isUuid(req.params.id)) {
            return res.status(400).json({ error: 'Invalid room id' });
        }
        const role = await getRole(req.params.id, req.userId);
        if (!role) {
            return res.status(403).json({ error: 'Not a member of this room' });
        }
        req.role = role;
        next();
    } catch (err) {
        next(err);
    }
}

/**
 * Middleware to check for routes that require role as owner
 */
function requireOwner(req, res, next) {
    if (req.role != 'OWNER') {
        return res
            .status(403)
            .json({ message: 'Only the owner is authorized to do this.' });
    }
    next();
}

/**
 * health check
 */
app.get('/health', (req, res) => {
    res.json({ status: 'ok', service: 'room-service' });
});

/**
 * GET /rooms
 * Fetch all rooms the authenticated user belongs to
 */
app.get('/rooms', requireUser, async (req, res, next) => {
    try {
        const results = await pool.query(
            `SELECT r.room_id, r.title, r.description, r.user_id AS owner_id, r.created_at, ru.role
       FROM rooms r
       JOIN room_users ru ON ru.room_id = r.room_id
       WHERE ru.user_id = $1
       ORDER BY r.created_at DESC`,
            [req.userId],
        );
        res.json(results.rows);
    } catch (err) {
        console.error(`Issue fetching room for user ${req.userId}`, err);
        next(err);
    }
});

/**
 * POST /rooms      body: { title, description }
 * Create a room for this user into the database
 */
app.post('/rooms', requireUser, async (req, res, next) => {
    const { title, description } = req.body || {};
    if (typeof title !== 'string' || title.trim() === '') {
        return res.status(400).json({
            error: 'Title is a required field',
        });
    }

    // create pool connection for multiple queries
    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        const roomResult = await client.query(
            `INSERT INTO rooms (user_id, title, description)
       VALUES ($1, $2, $3)
       RETURNING room_id, user_id AS owner_id, title, description, created_at`,
            [req.userId, title.trim(), description || null],
        );
        const room = roomResult.rows[0];

        await client.query(
            `INSERT INTO room_users (room_id, user_id, role, joined_on)
       VALUES ($1, $2, 'OWNER', NOW())`,
            [room.room_id, req.userId],
        );

        await client.query('COMMIT');
        res.status(201).json(room);
    } catch (err) {
        await client.query('ROLLBACK');
        console.error(`Issue creating a room for user ${req.userId}`, err);
        next(err);
    } finally {
        client.release();
    }
});

/**
 * GET /rooms/:id
 * Get a specific room for a user based on room Id
 */
app.get('/rooms/:id', requireUser, requireMember, async (req, res, next) => {
    try {
        const result = await pool.query(
            'SELECT room_id, user_id AS owner_id, title, description, created_at FROM rooms WHERE room_id = $1',
            [req.params.id],
        );
        if (!result.rows[0]) {
            return res.status(404).json({
                message: 'Room not found.',
            });
        }
        res.status(200).json({ data: { ...result.rows[0], role: req.role } });
    } catch (err) {
        console.error(`Issue fetching room for room ${req.params.id}: `, err);
        next(err);
    }
});

/**
 * PATCH /rooms/:id     body: { title?, description? } (Owner protected)
 * Update a rooms title or description as long as you're room owner
 */
app.patch(
    '/rooms/:id',
    requireUser,
    requireMember,
    requireOwner,
    async (req, res, next) => {
        const { title, description } = req.body || {};
        if (
            title !== undefined &&
            (typeof title !== 'string' || title.trim() === '')
        ) {
            return res.status(400).json({ error: 'Title cannot be empty' });
        }
        try {
            const result = await pool.query(
                `UPDATE rooms
       SET title = COALESCE($2, title),
           description = COALESCE($3, description)
       WHERE room_id = $1
       RETURNING room_id, user_id AS owner_id, title, description, created_at`,
                [req.params.id, title ? title.trim() : null, description ?? null],
            );
            res.json(result.rows[0]);
        } catch (err) {
            console.error(`Issues updating room data for room ${req.params.id}`, err);
            next(err);
        }
    },
);

/**
 * DELETE /rooms/:id     (Owner protected)
 * delete a entire room including all member status, messages on cascade if you are owner
 */
app.delete(
    '/rooms/:id',
    requireUser,
    requireMember,
    requireOwner,
    async (req, res, next) => {
        try {
            await pool.query('DELETE FROM rooms WHERE room_id = $1', [req.params.id]);
            res.status(204).end();
        } catch (err) {
            console.error(
                `Issue deleting room and room data for room ${req.params.id}`,
                err,
            );
            next(err);
        }
    },
);

/**
 * GET /rooms/:id/members
 * get a list of members within a room
 */
app.get(
    '/rooms/:id/members',
    requireUser,
    requireMember,
    async (req, res, next) => {
        try {
            const result = await pool.query(
                `SELECT ru.user_id, u.username, ru.role, ru.joined_on
       FROM room_users ru
       JOIN users u ON u.user_id = ru.user_id
       WHERE ru.room_id = $1
       ORDER BY ru.joined_on`,
                [req.params.id],
            );
            res.json(result.rows);
        } catch (err) {
            console.error(`Issue fetching all member for room ${req.params.id}`, err);
            next(err);
        }
    },
);

/**
 * DELETE /rooms/:id/members/me     (to leave a room)
 * requires room membership to leave a room
 */
app.delete(
    '/rooms/:id/members/me',
    requireUser,
    requireMember,
    async (req, res, next) => {
        try {
            if (req.role === 'OWNER') {
                return res.status(400).json({
                    error: 'The owner must delete the room instead',
                });
            }
            await pool.query(
                'DELETE FROM room_users WHERE room_id = $1 AND user_id = $2',
                [req.params.id, req.userId],
            );
            res.status(204).end();
        } catch (err) {
            console.error(
                `Issue removing member ${req.userId} from this room ${req.params.id}`,
                err,
            );
            next(err);
        }
    },
);

/**
 * DELETE /rooms/:id/members/:memberId     (Owner protected)
 * allows the owner to kick a member out of their owned room
 */
app.delete(
    '/rooms/:id/members/:memberId',
    requireUser,
    requireMember,
    requireOwner,
    async (req, res, next) => {
        const { memberId } = req.params;
        if (!isUuid(memberId)) {
            return res.status(400).json({ error: 'Invalid user id' });
        }
        if (memberId === req.userId) {
            return res
                .status(400)
                .json({ error: 'Use DELETE /members/me to leave room' });
        }
        try {
            const targetRole = await getRole(req.params.id, memberId);
            if (!targetRole) {
                return res.status(404).json({ error: 'User is not a member' });
            }
            if (targetRole === 'OWNER') {
                return res.status(400).json({ error: 'The owner cannot be removed' });
            }

            await pool.query(
                'DELETE FROM room_users WHERE room_id = $1 AND user_id = $2',
                [req.params.id, memberId],
            );
            res.status(204).end();
        } catch (err) {
            console.error(
                `Issue removing member ${memberId} from room ${req.params.id}`,
                err,
            );
            next(err);
        }
    },
);

/**
 * GET /rooms/:id/messages?limit=50&before=<messageId>
 * fetch 50 messages at a time for the user to avoid overload of data
 */
app.get(
    '/rooms/:id/messages',
    requireUser,
    requireMember,
    async (req, res, next) => {
        const limit = Math.min(parseInt(req.query.limit, 10) || 50, 100);
        const before = isUuid(req.query.before) ? req.query.before : null;
        try {
            const rows = await fetchMessages(req.params.id, before, limit);
            res.json(rows);
        } catch (err) {
            console.error(`Issue fetching messages for room ${req.params.id}`, err);
            next(err);
        }
    },
);

/**
 * POST /rooms/:id/messages      body: { body }
 * allow user to post a message to a room (must be a member)
 */
app.post(
    '/rooms/:id/messages',
    requireUser,
    requireMember,
    async (req, res, next) => {
        const text = req.body?.body;
        if (typeof text !== 'string' || text.trim() === '' || text.length > 2000) {
            return res
                .status(400)
                .json({ error: 'Message must be 1 to 2000 character' });
        }
        try {
            const result = await pool.query(
                `INSERT INTO messages (room_id, poster_id, body)
       VALUES ($1, $2, $3)
       RETURNING message_id, room_id, poster_id, body, created_at`,
                [req.params.id, req.userId, text.trim()],
            );
            res.status(201).json(result.rows[0]);
        } catch (err) {
            console.error(
                `Issue posting message into room ${req.params.id} for user ${req.userId}`,
                err,
            );
            next(err);
        }
    },
);

/**
 * PATCH /rooms/:id/messages/:messageId      body: { body }
 * edit or update a existing message only the original poster can update their message
 */
app.patch(
    '/rooms/:id/messages/:messageId',
    requireUser,
    requireMember,
    async (req, res, next) => {
        const { messageId } = req.params;
        const text = req.body?.body;
        if (!isUuid(messageId)) {
            return res.status(400).json({ error: 'Invalid message id' });
        }
        if (typeof text !== 'string' || text.trim() === '' || text.length > 2000) {
            return res
                .status(400)
                .json({ error: 'Message must be 1 to 2000 characters' });
        }
        try {
            const existing = await pool.query(
                'SELECT poster_id FROM messages WHERE message_id = $1 AND room_id = $2',
                [messageId, req.params.id],
            );
            if (!existing.rows[0]) {
                return res.status(404).json({ error: 'Message not found' });
            }
            if (existing.rows[0].poster_id !== req.userId) {
                return res.status(403).json({ error: 'Only the author can edit' });
            }

            const result = await pool.query(
                `UPDATE messages SET body = $1
       WHERE message_id = $2
       RETURNING message_id, room_id, poster_id, body, created_at`,
                [text.trim(), messageId],
            );
            res.json(result.rows[0]);
        } catch (err) {
            console.error(
                `Issue updating message ${messageId} for user ${req.userId} in room ${req.params.id}`,
                err,
            );
            next(err);
        }
    },
);

/**
 * DELETE /rooms/:id/messages/:messageId      (author only)
 * allows original message posters to delete their messages
 */
app.delete(
    '/rooms/:id/messages/:messageId',
    requireUser,
    requireMember,
    async (req, res, next) => {
        const { messageId } = req.params;
        if (!isUuid(messageId)) {
            return res.status(400).json({ error: 'Invalid message id' });
        }
        try {
            const existing = await pool.query(
                'SELECT poster_id FROM messages WHERE message_id = $1 AND room_id = $2',
                [messageId, req.params.id],
            );
            if (!existing.rows[0]) {
                return res.status(404).json({ error: 'Message not found' });
            }
            if (existing.rows[0].poster_id !== req.userId) {
                return res
                    .status(403)
                    .json({ error: 'Only the author can delete their message' });
            }

            await pool.query('DELETE FROM messages WHERE message_id = $1', [
                messageId,
            ]);
            res.status(204).end();
        } catch (err) {
            console.error(
                `Issue deleting message ${messageId} for user ${req.userId} in room ${req.params.id}`,
                err,
            );
            next(err);
        }
    },
);

/**
 * POST /rooms/:id/invites      (Owner protected)
 * a owner can create a invite to invite a user into a owned room
 */
app.post(
    '/rooms/:id/invites',
    requireUser,
    requireMember,
    requireOwner,
    async (req, res, next) => {
        try {
            const code = crypto.randomBytes(16).toString('base64url');
            const result = await pool.query(
                `INSERT INTO invites (room_id, code, created_by, expires_at)
       VALUES ($1, $2, $3, now() + interval '2 minutes')
       RETURNING code, expires_at`,
                [req.params.id, code, req.userId],
            );
            res.status(201).json(result.rows[0]);
        } catch (err) {
            console.error(
                `Issue creating a invite from owner ${req.userId} in room ${req.params.id}`,
                err,
            );
            next(err);
        }
    },
);

/**
 * POST /invites/join      body: { code }
 * allows a user to use join a room using a valid invite and code
 */
app.post('/invites/join', requireUser, async (req, res, next) => {
    const code = req.body?.code;
    if (typeof code !== 'string' || code.trim() === '') {
        return res.status(400).json({ error: 'Code is required' });
    }
    try {
        // Delete invite to prevent another user from using
        const invite = await pool.query(
            'DELETE FROM invites WHERE code = $1 AND expires_at > now() RETURNING room_id',
            [code.trim()],
        );
        if (!invite.rows[0]) {
            return res.status(410).json({ error: 'Invite is invalid or expired' });
        }

        const roomId = invite.rows[0].room_id;
        await pool.query(
            `INSERT INTO room_users (room_id, user_id, role, joined_on)
       VALUES ($1, $2, 'MEMBER', NOW())
       ON CONFLICT (room_id, user_id) DO NOTHING`,
            [roomId, req.userId],
        );

        const role = await getRole(roomId, req.userId);
        res.status(201).json({ roomId, role });
    } catch (err) {
        console.error(`Issue joining room for user ${req.userId}`, err);
        next(err);
    }
});

// Internal routes used by neighboring microservices
/**
 * GET /internal/rooms/:id/messages?limit=50&before=<messageId>
 * allow microservices to fetch messages from a room
 */
app.get('/internal/rooms/:id/messages', async (req, res, next) => {
    const limit = Math.min(parseInt(req.query.limit, 10) || 50, 100);
    const before = isUuid(req.query.before) ? req.query.before : null;
    try {
        const rows = await fetchMessages(req.params.id, before, limit);
        res.json(rows);
    } catch (err) {
        console.error(`Issue fetching messages for room ${req.params.id}`, err);
        next(err);
    }
});

/**
 * GET /internal/rooms/:id/members/:userId
 * ensures a membership check for other services
 */
app.get('/internal/rooms/:id/members/:userId', async (req, res, next) => {
    try {
        const role = await getRole(req.params.id, req.params.userId);
        if (!role) {
            return res.status(404).json({ error: 'Not a member' });
        }
        res.json({ roomId: req.params.id, userId: req.params.userId, role });
    } catch (err) {
        console.error(
            `Issue fetching roomId: ${req.params.id}, userId: ${req.params.userId}, and the users role within the room`,
            err,
        );
        next(err);
    }
});

/**
 * GET /internal/users/:id
 * get a users information for other services
 */
app.get('/internal/users/:id', async (req, res, next) => {
    if (!isUuid(req.params.id)) {
        return res.status(400).json({ error: 'Invalid user id' });
    }
    try {
        const result = await pool.query(
            'SELECT user_id, username, created_at FROM users WHERE user_id = $1',
            [req.params.id],
        );
        if (!result.rows[0]) {
            return res.status(404).json({ error: 'User not found' });
        }
        res.json(result.rows[0]);
    } catch (err) {
        console.error(`Issue fetching user given id ${req.params.id}`, err);
        next(err);
    }
});

/**
 * POST /internal/users/verify      body: { userId } -> { exists: true | false }
 * checks if a user truly exists for a service
 */
app.post('/internal/users/verify', async (req, res, next) => {
    const userId = req.body?.userId;
    if (!isUuid(userId)) {
        return res.status(400).json({ error: 'userId must be UUID' });
    }
    try {
        const result = await pool.query('SELECT 1 FROM users WHERE user_id = $1', [
            userId,
        ]);
        res.json({ exists: result.rows.length > 0 });
    } catch (err) {
        console.error(`Issue validating if user ${userId} exists`, err);
        next(err);
    }
});

// other
app.use((err, req, res, next) => {
    return res.status(500).json({ error: 'Internal server error' });
});

app.listen(PORT, () => {
    console.log(`room-service listening on ${PORT}.`);
});