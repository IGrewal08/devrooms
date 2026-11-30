import 'dotenv/config';
import express from 'express';
import pool from '../db.config';
import crypto from 'crypto';

const app = express();
const PORT = process.env.PORT || 4002;
app.use(express.json());

// Validate type userId is a UUID
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isUuid(value) {
  return typeof value === 'string' && UUID_RE.test(value);
}

// Returns either "Owner", "Member", or null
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
      return sendError(res, 403, 'Not a member of this room');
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
  res.json({ status: 'ok ', service: 'room-service', items: items.length });
});

/**
 * GET /rooms
 * Insert a new room from this user into the database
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
      res.status(404).json({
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
 * TODO (Check Invite path for entering into room )
 * POST /rooms/:id/members    body: { userId }
 */
app.post('/rooms/:id/members', (req, res) => {});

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
        return res.status(404).json({ error: 'User in not a member' });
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

app.delete('/rooms/:id/members/:userId', (req, res) => {});

app.post('/rooms/:id/invites', (req, res) => {});

app.post('/invites/:code/join', (req, res) => {});

/**
 * Fetch messages to the corresponding room id
 */
app.get('/rooms/:id/messages', async (req, res) => {
  const roomId = req.params.id;
  try {
    const messages = await pool.query(
      `SELECT messages.*, users.username FROM messages JOIN users ON messages.poster_id = users.user_id WHERE messages.room_id = $1`,
      [roomId],
    );
    if (!messages.rows) {
      return res
        .status(422)
        .json({ message: 'Error: A internal DB error occurred.' });
    }
    res.status(200).json({
      data: messages.rows,
      message: 'Messages were fetched successfully.',
    });
  } catch (err) {
    console.error('Issue fetching your messages for this room: ', roomId);
    res.status(500).json({
      message:
        'Error: A issue occurred while trying to fetch this rooms messages.',
      error: err,
    });
  }
});

// other
app.listen(PORT, () => {
  console.log(`room-service listening on ${PORT}.`);
});
