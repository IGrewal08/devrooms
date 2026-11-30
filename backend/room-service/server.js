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
app.use((req, res, next) => {
  const userId = req.get('x-user-id');
  if (!isUuid(userId)) {
    return res.status(401).json({ error: 'Missing user identity' });
  }
  req.userId = userId;
  next();
});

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
app.get('/rooms', async (req, res) => {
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
    console.error('Issue fetching room for this user: ', err);
    next(err);
  }
});

/**
 * Create a room for this user into the database
 */
app.post('/rooms', async (req, res) => {
  try {
    // const { userId, title, description } = req.body;
    const { title, description } = req.body;

    const users = await pool.query(`SELECT * FROM users;`);
    if (!users.rows || users.rows.length === 0) {
      return res
        .status(422)
        .json({ message: 'Error: A internal DB error occurred.' });
    }

    const userId = users.rows[0].user_id;

    const room = await pool.query(
      `INSERT INTO rooms (user_id, title, description) VALUES ($1, $2, $3) RETURNING *`,
      [userId, title, description],
    );
    if (!room.rows || room.rows.length === 0) {
      return res
        .status(422)
        .json({ message: 'Error: A internal DB error occurred.' });
    }
    res
      .status(200)
      .json({ data: room.rows, message: 'Room was created successfully.' });
  } catch (err) {
    console.error('Issue creating a room for this user: ', err);
    res.status(500).json({
      message: 'Error: A issue occurred while trying to create your room.',
      error: err,
    });
  }
});

/**
 * Get a specific room for a user based on room Id
 * GET /room/:id
 */
app.get('/rooms/:id', async (req, res) => {
  try {
    const { id } = req.params;
    if (!isUuid(id)) {
      res.status(400).json({
        message: 'Invalid room id was provided',
      });
    }

    const role = await getRole(id, req.userId);
    if (!role) {
      res
        .status(403)
        .json({ message: 'Not a member in this room. Access denied. ' });
    }

    const { rows } = await pool.query(
      'SELECT room_id, user_id AS owner_id, title, description, created_at FROM rooms WHERE room_id = $1',
      [id],
    );
    if (!rows[0]) {
      res.status(404).json({
        message: 'Room not found.',
      });
    }
    res.status(200).json({ data: { ...rows[0], role: role } });
  } catch (err) {
    console.error(`Issue fetching room for user ${id}: `, err);
    res.status(500).json({
      messsage: 'Error: A issue occurred while trying to fetch room by id.',
      error: err,
    });
  }
});

/**
 * Add
 * POST /rooms/:id/members    body: { userId }
 */
app.post('/rooms/:id/members', (req, res) => {});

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

// ---------- Internal Routes ----------
app.get('/internal/users/:id', (req, res) => {});

app.post('/internal/users/verify', (req, res) => {});

// other
app.listen(PORT, () => {
  console.log(`room-service listening on ${PORT}.`);
});
