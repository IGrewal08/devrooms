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


// Supports both CommonJS and ESM default export from backend/db.config.js
const db = require('../db.config.js');
const pool = db.default || db.pool || db;

const app = express();
const PORT = process.env.USER_SERVICE_PORT || 4001;
const JWT_SECRET = process.env.JWT_SECRET || 'secret';

app.use(cors());
app.use(express.json());

// Auto-detect users table column names so user-service stays aligned with seed.js and room-service
let cachedSchema = null;

async function getUserSchema() {
    if (cachedSchema) return cachedSchema;

    const { rows } = await pool.query(`
        SELECT column_name
        FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'users'
    `);
    const cols = new Set(rows.map((r) => r.column_name));

    cachedSchema = {
        idCol: cols.has('user_id') ? 'user_id' : 'id',
        pwCol: cols.has('password_hash')
            ? 'password_hash'
            : cols.has('password')
                ? 'password'
                : null,
        hasEmail: cols.has('email'),
        hasRole: cols.has('role'),
        hasCreatedAt: cols.has('created_at'),
    };
    return cachedSchema;
}

function formatSafeUser(row, idCol) {
    if (!row) return null;
    const userId = row[idCol] || row.user_id || row.id;
    return {
        id: userId,
        user_id: userId,
        username: row.username,
        email: row.email || null,
        role: row.role || 'member',
        created_at: row.created_at || null,
    };
}

/**
 * Health check endpoint for verifying service availability.
 */
function healthCheck(req, res) {
    return res.status(200).json({
        service: 'user-service',
        status: 'ok',
        port: Number(PORT),
    });
}

app.get('/health', healthCheck);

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
}

app.post('/auth/register', registerUser);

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
}

app.post('/auth/login', loginUser);

/**
 * GET /users/me
 * Returns the authenticated user's profile using the gateway-verified x-user-id header.
 */
async function getCurrentUser(req, res) {
    try {
        const userId = req.headers['x-user-id'];

        if (!userId) {
            return res.status(401).json({
                error: 'Unauthorized: missing gateway-verified x-user-id header.',
            });
        }

        const schema = await getUserSchema();
        const selectCols = [
            schema.idCol,
            'username',
            ...(schema.hasEmail ? ['email'] : []),
            ...(schema.hasRole ? ['role'] : []),
            ...(schema.hasCreatedAt ? ['created_at'] : []),
        ].join(', ');

        const query = `
            SELECT ${selectCols}
            FROM users
            WHERE ${schema.idCol} = $1
            LIMIT 1
        `;

        const result = await pool.query(query, [userId]);
        if (result.rows.length === 0) {
            return res.status(404).json({ error: 'User not found.' });
        }

        return res.status(200).json({
            user: formatSafeUser(result.rows[0], schema.idCol),
        });
    } catch (err) {
        console.error('[getCurrentUser] Error:', err);
        return res.status(500).json({ error: 'Internal server error fetching profile.' });
    }
}

app.get('/users/me', getCurrentUser);

/**
 * GET /internal/users/:id
 * Internal microservice endpoint called by sibling services to look up user info.
 */
async function getInternalUserById(req, res) {
    try {
        const { id } = req.params;

        if (!id) {
            return res.status(400).json({ error: 'User ID parameter is required.' });
        }

        const schema = await getUserSchema();
        const selectCols = [
            schema.idCol,
            'username',
            ...(schema.hasRole ? ['role'] : []),
        ].join(', ');

        const query = `
            SELECT ${selectCols}
            FROM users
            WHERE ${schema.idCol} = $1
            LIMIT 1
        `;

        const result = await pool.query(query, [id]);
        if (result.rows.length === 0) {
            return res.status(404).json({ error: `User with id ${id} not found.` });
        }

        return res.status(200).json({
            user: formatSafeUser(result.rows[0], schema.idCol),
        });
    } catch (err) {
        console.error('[getInternalUserById] Error:', err);
        return res.status(500).json({ error: 'Internal server error during user lookup.' });
    }
}

app.get('/internal/users/:id', getInternalUserById);

app.listen(PORT, () => {
    console.log(`User Service listening on port ${PORT}`);
});