import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import crypto from 'crypto';
import path from 'path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { createDbPool } from '../db.config.js';
import swaggerUi from 'swagger-ui-express';
import YAML from 'yaml';
import fs from 'node:fs';
import jwt from 'jsonwebtoken';

const SERVICE_API_KEY = process.env.SERVICE_API_KEY || 'devrooms-internal-key';
const JWT_SECRET = process.env.JWT_SECRET || 'secret';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

dotenv.config({ path: path.resolve(__dirname, '../.env') });

const app = express();
const PORT = Number(process.env.USER_SERVICE_PORT || 4001);

const pool = createDbPool({
  database: process.env.USER_DB_NAME || 'user_db',
});

app.use(cors());
app.use(express.json());

const openapiDoc = YAML.parse(
  fs.readFileSync(new URL('./openapi.yaml', import.meta.url), 'utf8'),
);
app.use('/docs', swaggerUi.serve, swaggerUi.setup(openapiDoc));

// Validate type userId is a UUID
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isUuid(value) {
  return typeof value === 'string' && UUID_RE.test(value);
}

// --- Helper functions & route handlers will be added below in subsequent commits ---
/**
 * Hashes a plaintext password using Node's built-in scrypt with a random salt.
 * Stored format: "<salt>:<derivedKeyHex>"
 */
function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derivedKey = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derivedKey}`;
}

/**
 * Verifies a plaintext password against a stored "<salt>:<hash>" string.
 * Falls back to direct comparison only if seeded test rows in seed.js store plaintext.
 */
function verifyPassword(password, storedHash) {
  if (!storedHash) return false;

  if (storedHash.includes(':')) {
    const [salt, key] = storedHash.split(':');
    const derivedKey = crypto.scryptSync(password, salt, 64);
    const keyBuffer = Buffer.from(key, 'hex');
    return (
      derivedKey.length === keyBuffer.length &&
      crypto.timingSafeEqual(derivedKey, keyBuffer)
    );
  }

  return password === storedHash;
}

/**
 * Signs a JWT for an authenticated user using JWT_SECRET from backend/.env.
 * Includes both `sub` and `id` claims for gateway compatibility.
 */
function signToken(user) {
  const userId = user.user_id || user.id;
  return jwt.sign(
    {
      sub: userId,
      id: userId,
      username: user.username,
      role: user.role || 'member',
    },
    JWT_SECRET,
    { algorithm: 'HS256', expiresIn: '24h' },
  );
}

/**
 * authorization for all internal service routes
 */
function requireInternalAuth(req, res, next) {
  const providedKey = req.get('x-api-key');

  if (!SERVICE_API_KEY || providedKey !== SERVICE_API_KEY) {
    return res.status(401).json({ error: 'Unauthorized internal request.' });
  }
  return next();
}

// Extracts a Bearer token string from the Authorization header
function extractToken(req) {
  const authHeader = req.headers['authorization'];
  const token =
    authHeader && authHeader.startsWith('Bearer ')
      ? authHeader.split(' ')[1]
      : null;
  return token;
}

// Verifies a JWT and extracts its user ID claim, returning null if invalid
function decodeUserIdFromToken(token) {
  if (!token || typeof token !== 'string') return null;
  try {
    const payload = jwt.verify(token, JWT_SECRET, { algorithms: ['HS256'] });
    return payload?.sub || payload?.id || null;
  } catch {
    return null;
  }
}

app.get('/health', (req, res) => {
  return res.status(200).json({
    service: 'user-service',
    status: 'ok',
  });
});

app.use(requireInternalAuth);

/**
 * POST /auth/register
 * Registers a new user account in PostgreSQL and returns the created profile + signed JWT.
 * Expected body: { username, email?, password, role? }
 */
app.post('/auth/register', async (req, res, next) => {
  try {
    const { username, password } = req.body || {};

    if (
      typeof username !== 'string' ||
      typeof password !== 'string' ||
      !username.trim() ||
      !password.trim()
    ) {
      return res.status(400).json({
        error: 'username and password are required.',
      });
    }

    const trimmedUsername = username.trim();
    const passwordHash = hashPassword(password);

    const result = await pool.query(
      `INSERT INTO users (username, password)
       VALUES ($1, $2)
       RETURNING id, username, created_at`,
      [trimmedUsername, passwordHash],
    );

    const newUser = result.rows[0];
    const token = signToken(newUser);

    return res.status(201).json({
      message: 'User registered successfully.',
      user: newUser,
      token,
    });
  } catch (err) {
    if (err.code === '23505') {
      return res.status(409).json({
        error: 'An account with that username already exists.',
      });
    }
    console.error('[registerUser] Error:', err);
    err.exposeMessage = 'Internal server error during registration';
    return next(err);
  }
});

/**
 * POST /auth/login
 * Authenticates a user by email (or username) and password and returns a signed JWT.
 * Expected body: { email, password } or { username, password }
 */
app.post('/auth/login', async (req, res, next) => {
  try {
    const { username, password } = req.body || {};

    if (
      typeof username !== 'string' ||
      typeof password !== 'string' ||
      !username.trim() ||
      !password
    ) {
      return res.status(400).json({
        error: 'username and password are required.',
      });
    }

    const result = await pool.query(
      `SELECT id, username, password, created_at
       FROM users
       WHERE username = $1
       LIMIT 1`,
      [username.trim()],
    );

    if (result.rows.length === 0) {
      return res.status(401).json({ error: 'Invalid credentials.' });
    }

    const userRecord = result.rows[0];
    const isValidPass = verifyPassword(password, userRecord.password);
    if (!isValidPass) {
      return res.status(401).json({ error: 'Invalid credentials.' });
    }

    const safeUser = {
      id: userRecord.id,
      username: userRecord.username,
      created_at: userRecord.created_at,
    };
    const token = signToken(safeUser);

    return res.status(200).json({
      message: 'Login successful.',
      user: safeUser,
      token,
    });
  } catch (err) {
    console.error('[loginUser] Error:', err);
    err.exposeMessage = 'Internal server error during login.';
    return next(err);
  }
});

/**
 * GET /users/me
 * Returns the authenticated user's profile using the gateway-verified x-user-id header.
 */
app.get('/users/me', async (req, res, next) => {
  try {
    const gatewayUserId = req.headers['x-user-id'];
    const token = extractToken(req);
    const userId = gatewayUserId || decodeUserIdFromToken(token);

    if (!isUuid(userId)) {
      return res.status(400).json({
        error: 'Invalid user ID format.',
      });
    }

    const result = await pool.query(
      `SELECT id, username, created_at
       FROM users
       WHERE id = $1
       LIMIT 1`,
      [userId],
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'User not found.' });
    }

    return res.status(200).json({ user: result.rows[0] });
  } catch (err) {
    console.error('[getCurrentUser] Error:', err);
    err.exposeMessage = 'Internal server error fetching profile';
    return next(err);
  }
});

/**
 * GET /internal/users?ids=<uuid>,<uuid>
 * Get a list of users and ensures each user is a valid and existing user
 */
app.get('/internal/users', async (req, res, next) => {
  try {
    // Splits and trims comma-separated user IDs from the query string
    const rawIds = String(req.query.ids || '')
      .split(',')
      .map((id) => id.trim())
      .filter(Boolean);

    if (rawIds.length === 0) {
      return res.status(200).json([]);
    }

    // Checks whether any provided ID is not a valid UUID
    const hasInvalidId = rawIds.some((id) => !isUuid(id));
    if (hasInvalidId) {
      return res
        .status(400)
        .json({ error: 'Invalid user IDs in query parameter.' });
    }

    const validIds = [...new Set(rawIds)];

    const result = await pool.query(
      `SELECT id, username
       FROM users
       WHERE id = ANY($1::uuid[])`,
      [validIds],
    );

    return res.status(200).json(result.rows);
  } catch (err) {
    console.error('[getInternalUsers] Error:', err);
    err.exposeMessage = 'Internal server error fetching users.';
    return next(err);
  }
});

/**
 * GET /internal/users/:id
 * Internal microservice endpoint called by sibling services to look up user info.
 */
app.get('/internal/users/:id', async (req, res, next) => {
  if (!isUuid(req.params.id)) {
    return res.status(400).json({ error: 'Invalid user id.' });
  }

  try {
    const result = await pool.query(
      'SELECT id, username, created_at FROM users WHERE id = $1',
      [req.params.id],
    );

    if (!result.rows[0]) {
      return res.status(404).json({ error: 'User not found.' });
    }

    return res.status(200).json(result.rows[0]);
  } catch (err) {
    console.error('[getInternalUserById] Error:', err);
    err.exposeMessage = 'Internal server error during user lookup.';
    return next(err);
  }
});

/**
 * POST /internal/users/verify
 * Internal endpoint for verifying a token outside the HTTP API Gateway (e.g., Socket.IO handshake).
 * Accepts token in `req.body.token` or `Authorization: Bearer <token>`.
 *
 * TODO (JWT): Replace parseStubToken(token) with jwt.verify(token, process.env.JWT_SECRET)
 *             and handle TokenExpiredError / JsonWebTokenError cleanly.
 */
app.post('/internal/users/verify', async (req, res, next) => {
  const token = req.body?.token || extractToken(req);

  if (!token || typeof token !== 'string') {
    return res.status(400).json({
      error: 'Token is required for verification.',
    });
  }

  const userId = decodeUserIdFromToken(token);
  if (!isUuid(userId)) {
    return res.status(401).json({ error: 'Invalid or expired token.' });
  }

  try {
    const result = await pool.query(
      `SELECT id, username, created_at
       FROM users
       WHERE id = $1
       LIMIT 1`,
      [userId],
    );

    if (result.rows.length === 0) {
      return res.status(401).json({
        error: 'Token does not match an active user.',
      });
    }

    return res.status(200).json({
      valid: true,
      user: result.rows[0],
    });
  } catch (err) {
    console.error('[verifyInternalToken] Error:', err);
    err.exposeMessage = 'Internal server error during token verification.';
    return next(err);
  }
});

// catch all other errors
app.use((err, req, res, next) => {
  console.error(err);
  const status = err.status || 500;
  const message =
    err.exposeMessage || (status < 500 ? err.message : 'Internal server error');
  return res.status(status).json({ error: message });
});

app.listen(PORT, () => {
  console.log(`user-service listening on port ${PORT}.`);
});
