const express = require('express');
const cors = require('cors');
const dotenv = require('dotenv');
const swaggerFs = require('node:fs');
const swaggerPath = require('node:path');
const swaggerUi = require('swagger-ui-express');
const YAML = require('yaml');
const crypto = require('crypto');
dotenv.config({ path: '../.env' });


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


const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

dotenv.config({ path: path.resolve(__dirname, '../.env') });

const app = express();
const PORT = Number(process.env.USER_SERVICE_PORT || 4001);
const pool = db.createDbPool({
  database: process.env.USER_DB_NAME || 'user_db',
});

app.use(cors());
app.use(express.json());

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
        { algorithm: 'HS256', expiresIn: '24h' }
    );
}

/**
 * POST /auth/register
 * Registers a new user account in PostgreSQL and returns the created profile + signed JWT.
 * Expected body: { username, email?, password, role? }
 */
async function registerUser(req, res) {
    try {
        const { username, email, password, role = 'member' } = req.body || {};
        const schema = await getUserSchema();

        if (!username || !password || (schema.hasEmail && !email)) {
            return res.status(400).json({
                error: schema.hasEmail
                    ? 'username, email, and password are required.'
                    : 'username and password are required.',
            });
        }

        const trimmedUsername = username.trim();
        const passwordHash = hashPassword(password);

        const insertCols = ['username'];
        const values = [trimmedUsername];

        if (schema.hasEmail) {
            insertCols.push('email');
            values.push(email.trim().toLowerCase());
        }
        if (schema.pwCol) {
            insertCols.push(schema.pwCol);
            values.push(passwordHash);
        }
        if (schema.hasRole) {
            insertCols.push('role');
            values.push(role);
        }

        const placeholders = values.map((_, idx) => `$${idx + 1}`).join(', ');
        const returningCols = [
            schema.idCol,
            'username',
            ...(schema.hasEmail ? ['email'] : []),
            ...(schema.hasRole ? ['role'] : []),
            ...(schema.hasCreatedAt ? ['created_at'] : []),
        ].join(', ');

        const insertQuery = `
            INSERT INTO users (${insertCols.join(', ')})
            VALUES (${placeholders})
            RETURNING ${returningCols}
        `;

        const result = await pool.query(insertQuery, values);
        const newUser = formatSafeUser(result.rows[0], schema.idCol);
        const token = signToken(newUser);

        return res.status(201).json({
            message: 'User registered successfully.',
            user: newUser,
            token,
        });
    } catch (err) {
        if (err.code === '23505') {
            return res.status(409).json({
                error: 'An account with that email or username already exists.',
            });
        }
        console.error('[registerUser] Error:', err);
        return res.status(500).json({ error: 'Internal server error during registration.' });
    }

    const trimmedUsername = username.trim();
    const passwordHash = hashPassword(password);

    const result = await pool.query(
      `INSERT INTO users (username, password)
      VALUES ($1, $2, $3, $4)
      RETURNING id, username, created_at`,
      [trimmedUsername, passwordHash],
    );

    const newUser = result.rows[0];
    const token = createStubToken(newUser); // TODO (JWT): Swap for real JWT

    return res.status(201).json({
      message: 'User registered successfully.',
      user: newUser,
      token,
    });
  } catch (err) {
    // PostgreSQL unique_violation error code (duplicate email or username)
    if (err.code === '23505') {
      return res.status(409).json({
        error: 'An account with that email or username already exists.',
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
async function loginUser(req, res) {
    try {
        const { email, username, password } = req.body || {};
        const schema = await getUserSchema();

        if ((!email && !username) || (schema.pwCol && !password)) {
            return res.status(400).json({
                error: 'username (or email) and password are required.',
            });
        }

        const useEmail = Boolean(email && schema.hasEmail);
        const lookupValue = useEmail
            ? email.trim().toLowerCase()
            : (username || email).trim();
        const lookupColumn = useEmail ? 'email' : 'username';

        const selectCols = [
            schema.idCol,
            'username',
            ...(schema.hasEmail ? ['email'] : []),
            ...(schema.pwCol ? [schema.pwCol] : []),
            ...(schema.hasRole ? ['role'] : []),
            ...(schema.hasCreatedAt ? ['created_at'] : []),
        ].join(', ');

        const query = `
            SELECT ${selectCols}
            FROM users
            WHERE ${lookupColumn} = $1
            LIMIT 1
        `;

        const result = await pool.query(query, [lookupValue]);
        if (result.rows.length === 0) {
            return res.status(401).json({ error: 'Invalid credentials.' });
        }

        const userRecord = result.rows[0];
        if (schema.pwCol) {
            const isValid = verifyPassword(password, userRecord[schema.pwCol]);
            if (!isValid) {
                return res.status(401).json({ error: 'Invalid credentials.' });
            }
        }

        const safeUser = formatSafeUser(userRecord, schema.idCol);
        const token = signToken(safeUser);

        return res.status(200).json({
            message: 'Login successful.',
            user: safeUser,
            token,
        });
    } catch (err) {
        console.error('[loginUser] Error:', err);
        return res.status(500).json({ error: 'Internal server error during login.' });
    }

    // VERIFY: Match table and password column names with backend/seed.js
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
    const isValid = verifyPassword(password, userRecord.password);
    if (!isValid) {
      return res.status(401).json({ error: 'Invalid credentials.' });
    }

    // Never expose password in API responses
    const { password: _ignored, ...safeUser } = userRecord;
    const token = createStubToken(safeUser); // TODO (JWT): Swap for real JWT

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
    // Prefer gateway-forwarded user ID; fall back to stub token for direct testing
    const gatewayUserId = req.headers['x-user-id'];
    const token = extractToken(req);
    const userId = gatewayUserId || parseStubToken(token);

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
app.get('/internal/users', requireInternalAuth, async (req, res, next) => {
  try {
    // get query parameters from url
    const rawIds = String(req.query.ids || '')
      .split(',')
      .map((id) => id.trim())
      .filter(Boolean);

    if (rawIds.length === 0) {
      return res.json([]);
    }

    // validate every ID as a UUID
    const validIds = [...new Set(rawIds.filter((id) => isUuid(id)))];

    if (validIds.length === 0) {
      return res
        .status(400)
        .json({ error: 'Invalid user IDs in query parameter' });
    }

    const result = await pool.query(
      `SELECT id, username
      FROM users
      WHERE id = ANY($1::uuid[])`,
      [validIds],
    );

    return res.json(result.rows);
  } catch (err) {
    console.error('Issues identifying all user validity', err);
    err.exposeMessage = `Issue fetching all members ${req.query.ids.split(', ')}`;
    return next(err);
  }
});

/**
 * GET /internal/users/:id
 * Internal microservice endpoint called by sibling services to look up user info.
 */
app.get('/internal/users/:id', requireInternalAuth, async (req, res, next) => {
  if (!isUuid(req.params.id)) {
    return res.status(400).json({ error: 'Invalid user id' });
  }

  try {
    const result = await pool.query(
      'SELECT id, username, created_at, FROM users WHERE id = $1',
      [req.params.id],
    );

    if (!result.rows[0]) {
      return res.status(404).json({ error: 'User not found' });
    }

    res.json(result.rows[0]);
  } catch (err) {
    console.error('[getInternalUserById] Error:', err);
    err.exposeMessage = 'Internal server error during user lookup.';
    next(err);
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
app.post(
  '/internal/users/verify',
  requireInternalAuth,
  async (req, res, next) => {
    const token = extractToken(req);

    if (!token) {
      return res.status(400).json({
        valid: false,
        error: 'Token is required for verification.',
      });
    }

    const userId = parseStubToken(token);
    if (!isUuid(userId)) {
      return req.status(400).json({ error: 'userId must be UUID' });
    }

    try {
      const result = await pool.query(
        `SELECT id, username, email, role
      FROM users
      WHERE id = $1
      LIMIT 1`,
        [userId],
      );

      if (result.rows.length === 0) {
        return res.status(401).json({
          valid: false,
          error: 'Token does not match an active user.',
        });
      }

      return res.status(200).json({
        valid: true,
        user: result.rows[0],
      });
    } catch (err) {
      console.error('[verifyInternalToken] Error:', err);
      err.exposeMessage = `Internal server error during token verification`;
      return next(err);
    }
  },
);

// catch all other errors
app.use((err, req, res, next) => {
  console.error(err);
  const status = err.status || 500;
  const message =
    err.exposeMessage || (status < 500 ? err.message : 'Internal server error');
  return res.status(status).json({ error: message });
});

app.listen(PORT, () => {
  console.log(`User Service listening on port ${PORT}`);
});
