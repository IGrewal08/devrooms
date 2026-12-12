import dotenv from 'dotenv';
import express from 'express';
import { createDbPool } from '../db.config.js';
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

const pool = createDbPool({
  database: process.env.ROOM_DB_NAME || 'room_db',
});

// Validate type userId is a UUID
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isUuid(value) {
  return typeof value === 'string' && UUID_RE.test(value);
}

// Parses and validates pagination query parameters (limit and before cursor)
function parsePaginationQuery(query) {
  let limit = 50;
  if (query.limit !== undefined) {
    const parsedLimit = Number(query.limit);
    if (
      !Number.isInteger(parsedLimit) ||
      parsedLimit < 1 ||
      parsedLimit > 100
    ) {
      return { error: 'limit must be an integer between 1 and 100.' };
    }
    limit = parsedLimit;
  }

  let before = null;
  if (query.before !== undefined && query.before !== '') {
    if (!isUuid(query.before)) {
      return { error: 'before must be a valid message UUID.' };
    }
    before = query.before;
  }

  return { limit, before };
}

// Queries a user's membership role ("OWNER", "MEMBER", or null) in a room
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
    `SELECT id AS message_id, room_id, poster_id, message AS body, created_at 
     FROM messages WHERE room_id = $1 AND ($2::uuid IS NULL OR created_at < 
     (SELECT created_at FROM messages WHERE id = $2::uuid))
     ORDER BY created_at DESC LIMIT $3`,
    [roomId, before || null, limit],
  );
  return result.rows;
}

/**
 * all routes are protected x-user-id header so a middleware is used here (used with JWT)
 */
function requireUser(req, res, next) {
  const userId = req.get('x-user-id');
  if (!isUuid(userId)) {
    return res.status(401).json({ error: 'Missing user identity.' });
  }
  req.userId = userId;
  return next();
}

/**
 * Middleware to check for routes that require role as membership within the room
 */
async function requireMember(req, res, next) {
  try {
    if (!isUuid(req.params.id)) {
      return res.status(400).json({ error: 'Invalid room id.' });
    }
    const role = await getRole(req.params.id, req.userId);
    if (!role) {
      return res.status(403).json({ error: 'Not a member of this room.' });
    }
    req.role = role;
    return next();
  } catch (err) {
    return next(err);
  }
}

/**
 * Middleware to check for routes that require role as owner
 */
function requireOwner(req, res, next) {
  if (req.role !== 'OWNER') {
    return res
      .status(403)
      .json({ error: 'Only the owner is authorized to do this.' });
  }
  return next();
}

/**
 * authorization for internal routes
 */
function requireInternalAuth(req, res, next) {
  const providedKey = req.get('x-api-key');

  if (!SERVICE_API_KEY || providedKey !== SERVICE_API_KEY) {
    return res.status(401).json({ error: 'Unauthorized internal request.' });
  }
  return next();
}

/**
 * health check
 */
app.get('/health', (req, res) => {
  res.json({ status: 'ok', service: 'room-service' });
});

app.use(requireInternalAuth);

/**
 * GET /rooms
 * Fetch all rooms the authenticated user belongs to
 */
app.get('/rooms', requireUser, async (req, res, next) => {
  try {
    const results = await pool.query(
      `SELECT r.id AS room_id, r.title, r.description, r.owner_id, r.created_at, ru.role
       FROM rooms r
       JOIN room_users ru ON ru.room_id = r.id
       WHERE ru.user_id = $1
       ORDER BY r.created_at DESC`,
      [req.userId],
    );
    return res.status(200).json(results.rows);
  } catch (err) {
    console.error(`Issue fetching rooms for user ${req.userId}`, err);
    err.exposeMessage = 'Failed to fetch rooms';
    return next(err);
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
      error: 'Title is a required field.',
    });
  }
  if (
    description !== undefined &&
    description !== null &&
    typeof description !== 'string'
  ) {
    return res.status(400).json({
      error: 'Description must be a string.',
    });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const roomResult = await client.query(
      `INSERT INTO rooms (owner_id, title, description)
       VALUES ($1, $2, $3)
       RETURNING id AS room_id, owner_id, title, description, created_at`,
      [req.userId, title.trim(), description ? description.trim() : null],
    );
    const room = roomResult.rows[0];

    await client.query(
      `INSERT INTO room_users (room_id, user_id, role, joined_at)
       VALUES ($1, $2, 'OWNER', NOW())`,
      [room.room_id, req.userId],
    );

    await client.query('COMMIT');
    return res.status(201).json(room);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error(`Issue creating a room for user ${req.userId}`, err);
    return next(err);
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
      'SELECT id AS room_id, owner_id, title, description, created_at FROM rooms WHERE id = $1',
      [req.params.id],
    );
    if (!result.rows[0]) {
      return res.status(404).json({
        error: 'Room not found.',
      });
    }
    return res
      .status(200)
      .json({ data: { ...result.rows[0], role: req.role } });
  } catch (err) {
    console.error(`Issue fetching room ${req.params.id}:`, err);
    err.exposeMessage = 'Failed to fetch room';
    return next(err);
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
      return res.status(400).json({ error: 'Title cannot be empty.' });
    }
    if (
      description !== undefined &&
      description !== null &&
      typeof description !== 'string'
    ) {
      return res.status(400).json({ error: 'Description must be a string.' });
    }

    try {
      const result = await pool.query(
        `UPDATE rooms
         SET title = COALESCE($2, title),
             description = COALESCE($3, description),
             updated_at = NOW()
         WHERE id = $1
         RETURNING id AS room_id, owner_id, title, description, created_at`,
        [req.params.id, title ? title.trim() : null, description ?? null],
      );

      if (!result.rows[0]) {
        return res.status(404).json({ error: 'Room not found.' });
      }
      return res.status(200).json(result.rows[0]);
    } catch (err) {
      console.error(`Issues updating room data for room ${req.params.id}`, err);
      err.exposeMessage = 'Failed to update room';
      return next(err);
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
      await pool.query('DELETE FROM rooms WHERE id = $1', [req.params.id]);
      return res.status(204).end();
    } catch (err) {
      console.error(
        `Issue deleting room and room data for room ${req.params.id}`,
        err,
      );
      err.exposeMessage = 'Failed to delete room';
      return next(err);
    }
  },
);

/**
 * GET /rooms/:id/members
 * get a list of members within a room by calling internal route on user-service
 */
app.get(
  '/rooms/:id/members',
  requireUser,
  requireMember,
  async (req, res, next) => {
    try {
      const membersResult = await pool.query(
        `SELECT user_id, role, joined_at
         FROM room_users
         WHERE room_id = $1
         ORDER BY joined_at`,
        [req.params.id],
      );

      const memberRows = membersResult.rows;
      if (memberRows.length === 0) {
        return res.status(200).json([]);
      }

      // Extracts unique user IDs from room membership rows
      const uniqueUserIds = [...new Set(memberRows.map((row) => row.user_id))];
      const queryParams = new URLSearchParams({ ids: uniqueUserIds.join(',') });
      const userResults = await fetch(
        `${process.env.USER_SERVICE_URL}/internal/users?${queryParams.toString()}`,
        {
          headers: {
            'x-api-key': `${SERVICE_API_KEY}`,
          },
        },
      );

      if (!userResults.ok) {
        const err = new Error('Failed to load usernames from user-service');
        err.status = 502;
        err.exposeMessage = 'Could not load room member usernames';
        return next(err);
      }

      const users = await userResults.json();
      // Merges user-service usernames with room membership roles and join timestamps
      const enrichedUsers = memberRows.map((row) => {
        const match = users.find(
          (u) => String(u.user_id ?? u.id) === String(row.user_id),
        );
        return {
          user_id: row.user_id,
          username: match ? match.username : null,
          role: row.role,
          joined_at: row.joined_at,
        };
      });
      return res.status(200).json(enrichedUsers);
    } catch (err) {
      console.error(`Issue fetching members for room ${req.params.id}`, err);
      err.exposeMessage = 'Failed to fetch room members';
      return next(err);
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
          error: 'The owner must delete the room instead.',
        });
      }
      await pool.query(
        'DELETE FROM room_users WHERE room_id = $1 AND user_id = $2',
        [req.params.id, req.userId],
      );
      return res.status(204).end();
    } catch (err) {
      console.error(
        `Issue removing member ${req.userId} from room ${req.params.id}`,
        err,
      );
      err.exposeMessage = 'Failed to leave room';
      return next(err);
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
      return res.status(400).json({ error: 'Invalid user id.' });
    }
    if (memberId === req.userId) {
      return res
        .status(400)
        .json({ error: 'Use DELETE /members/me to leave room.' });
    }

    try {
      const targetRole = await getRole(req.params.id, memberId);
      if (!targetRole) {
        return res.status(404).json({ error: 'User is not a member.' });
      }
      if (targetRole === 'OWNER') {
        return res.status(400).json({ error: 'The owner cannot be removed.' });
      }

      await pool.query(
        'DELETE FROM room_users WHERE room_id = $1 AND user_id = $2',
        [req.params.id, memberId],
      );
      return res.status(204).end();
    } catch (err) {
      console.error(
        `Issue removing member ${memberId} from room ${req.params.id}`,
        err,
      );
      err.exposeMessage = 'Failed to remove member';
      return next(err);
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
    const parsedQuery = parsePaginationQuery(req.query);
    if (parsedQuery.error) {
      return res.status(400).json({ error: parsedQuery.error });
    }
    try {
      const rows = await fetchMessages(
        req.params.id,
        parsedQuery.before,
        parsedQuery.limit,
      );
      return res.status(200).json(rows);
    } catch (err) {
      console.error(`Issue fetching messages for room ${req.params.id}`, err);
      err.exposeMessage = 'Failed to fetch messages';
      return next(err);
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
        .json({ error: 'Message must be 1 to 2000 characters.' });
    }
    try {
      const result = await pool.query(
        `INSERT INTO messages (room_id, poster_id, message)
         VALUES ($1, $2, $3)
         RETURNING id AS message_id, room_id, poster_id, message, created_at`,
        [req.params.id, req.userId, text.trim()],
      );
      return res.status(201).json(result.rows[0]);
    } catch (err) {
      console.error(
        `Issue posting message into room ${req.params.id} for user ${req.userId}`,
        err,
      );
      err.exposeMessage = 'Failed to post message';
      return next(err);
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
      return res.status(400).json({ error: 'Invalid message id.' });
    }
    if (typeof text !== 'string' || text.trim() === '' || text.length > 2000) {
      return res
        .status(400)
        .json({ error: 'Message must be 1 to 2000 characters.' });
    }
    try {
      const existing = await pool.query(
        'SELECT poster_id FROM messages WHERE id = $1 AND room_id = $2',
        [messageId, req.params.id],
      );
      if (!existing.rows[0]) {
        return res.status(404).json({ error: 'Message not found.' });
      }
      if (existing.rows[0].poster_id !== req.userId) {
        return res.status(403).json({ error: 'Only the author can edit.' });
      }

      const result = await pool.query(
        `UPDATE messages SET message = $1
         WHERE id = $2
         RETURNING id AS message_id, room_id, poster_id, message, created_at`,
        [text.trim(), messageId],
      );
      return res.status(200).json(result.rows[0]);
    } catch (err) {
      console.error(
        `Issue updating message ${messageId} for user ${req.userId} in room ${req.params.id}`,
        err,
      );
      err.exposeMessage = 'Failed to update message';
      return next(err);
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
      return res.status(400).json({ error: 'Invalid message id.' });
    }
    try {
      const existing = await pool.query(
        'SELECT poster_id FROM messages WHERE id = $1 AND room_id = $2',
        [messageId, req.params.id],
      );
      if (!existing.rows[0]) {
        return res.status(404).json({ error: 'Message not found.' });
      }
      if (existing.rows[0].poster_id !== req.userId) {
        return res
          .status(403)
          .json({ error: 'Only the author can delete their message.' });
      }

      await pool.query('DELETE FROM messages WHERE id = $1', [messageId]);
      return res.status(204).end();
    } catch (err) {
      console.error(
        `Issue deleting message ${messageId} for user ${req.userId} in room ${req.params.id}`,
        err,
      );
      err.exposeMessage = 'Failed to delete message';
      return next(err);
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
      return res.status(201).json(result.rows[0]);
    } catch (err) {
      console.error(
        `Issue creating an invite from owner ${req.userId} in room ${req.params.id}`,
        err,
      );
      err.exposeMessage = 'Failed to create invite';
      return next(err);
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
    return res.status(400).json({ error: 'Code is required.' });
  }

  // Swallows rollback errors if the transaction fails
  const ignoreRollbackError = () => {};

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const invite = await client.query(
      'DELETE FROM invites WHERE code = $1 AND expires_at > now() RETURNING room_id',
      [code.trim()],
    );

    if (!invite.rows[0]) {
      await client.query('ROLLBACK');
      return res.status(410).json({ error: 'Invite is invalid or expired.' });
    }
    const roomId = invite.rows[0].room_id;
    await client.query(
      `INSERT INTO room_users (room_id, user_id, role, joined_at)
       VALUES ($1, $2, 'MEMBER', NOW())
       ON CONFLICT (room_id, user_id) DO NOTHING`,
      [roomId, req.userId],
    );

    const role = await client.query(
      'SELECT role FROM room_users WHERE room_id = $1 AND user_id = $2',
      [roomId, req.userId],
    );

    await client.query('COMMIT');
    return res
      .status(201)
      .json({ roomId, role: role.rows[0]?.role || 'MEMBER' });
  } catch (err) {
    await client.query('ROLLBACK').catch(ignoreRollbackError);
    console.error(`Issue joining room for user ${req.userId}`, err);
    err.exposeMessage = 'Failed to join room with invite';
    return next(err);
  } finally {
    client.release();
  }
});

// Internal routes used by neighboring microservices
/**
 * GET /internal/rooms/:id/messages?limit=50&before=<messageId>
 * allow microservices to fetch messages from a room
 */
app.get('/internal/rooms/:id/messages', async (req, res, next) => {
  if (!isUuid(req.params.id)) {
    return res.status(400).json({ error: 'Invalid room id.' });
  }
  const parsedQuery = parsePaginationQuery(req.query);
  if (parsedQuery.error) {
    return res.status(400).json({ error: parsedQuery.error });
  }
  try {
    const rows = await fetchMessages(
      req.params.id,
      parsedQuery.before,
      parsedQuery.limit,
    );
    return res.status(200).json(rows);
  } catch (err) {
    console.error(`Issue fetching messages for room ${req.params.id}`, err);
    err.exposeMessage = 'Failed to fetch room messages';
    return next(err);
  }
});

/**
 * POST /internal/rooms/:id/messages
 * allow microservice to create and add a message to a room
 */
app.post(
  '/internal/rooms/:id/messages',
  requireUser,
  requireMember,
  async (req, res, next) => {
    const roomId = req.params.id;
    const userId = req.body?.userId || req.body?.poster_id;
    const body = String(req.body?.body || req.body?.message || '').trim();
    const isAi = Boolean(req.body?.isAi ?? true);

    if (!isUuid(userId)) {
      return res.status(400).json({ error: 'Valid userId is required.' });
    }

    if (!body) {
      return res.status(400).json({ error: 'Message body is required.' });
    }

    try {
      const formattedBody = isAi ? `[AI Summary] ${body}` : body;

      const inserted = await pool.query(
        `INSERT INTO messages (room_id, poster_id, message, created_at)
         VALUES ($1, $2, $3, NOW())
         RETURNING *`,
        [roomId, userId, formattedBody],
      );

      const row = inserted.rows[0];
      const messagePayload = {
        ...row,
        body: row.message,
        isAgent: isAi,
        is_ai: isAi,
      };

      return res.status(201).json(messagePayload);
    } catch (err) {
      console.error(`Issues creating messages for room ${req.params.id}`, err);
      err.exposeMessage = 'Failed to create room messages';
      return next(err);
    }
  },
);

/**
 * GET /internal/rooms/:id/members/:userId
 * ensures a membership check for other services
 */
app.get('/internal/rooms/:id/members/:userId', async (req, res, next) => {
  if (!isUuid(req.params.id) || !isUuid(req.params.userId)) {
    return res.status(400).json({ error: 'Invalid room id or user id.' });
  }
  try {
    const role = await getRole(req.params.id, req.params.userId);
    if (!role) {
      return res.status(404).json({ error: 'Not a member.' });
    }
    return res.status(200).json({
      roomId: req.params.id,
      userId: req.params.userId,
      role,
    });
  } catch (err) {
    console.error(
      `Issue fetching roomId: ${req.params.id}, userId: ${req.params.userId}, and role`,
      err,
    );
    err.exposeMessage = 'Failed to verify room membership';
    return next(err);
  }
});

// catch any fall through errors to display to client
app.use((err, req, res, next) => {
  console.error(err);
  const status = err.status || 500;
  const message =
    err.exposeMessage || (status < 500 ? err.message : 'Internal server error');
  return res.status(status).json({ error: message });
});

app.listen(PORT, () => {
  console.log(`room-service listening on ${PORT}.`);
});
