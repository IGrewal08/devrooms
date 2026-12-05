import crypto from 'crypto';
import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';
import { Client } from 'pg';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
dotenv.config({ path: path.join(__dirname, '.env') });

function hashPassword(password) {
    const salt = crypto.randomBytes(16).toString('hex');
    const derivedKey = crypto.scryptSync(password, salt, 64).toString('hex');
    return `${salt}:${derivedKey}`;
}

/**
 * Postgres schema aligned with user-service, room-service, and ai-service.
 */
const createSchemaSql = `
    CREATE EXTENSION IF NOT EXISTS pgcrypto;

    DO $$ BEGIN
        CREATE TYPE room_role AS ENUM ('OWNER', 'MEMBER');
    EXCEPTION
        WHEN duplicate_object THEN NULL;
    END $$;

    DO $$ BEGIN
        CREATE TYPE job_status AS ENUM ('PENDING', 'RUNNING', 'SUCCEEDED', 'FAILED');
    EXCEPTION
        WHEN duplicate_object THEN NULL;
    END $$;

    DO $$ BEGIN
        CREATE TYPE process_type AS ENUM ('AI_SUMMARY', 'WEBSOCKET', 'CLIENT', 'SERVER');
    EXCEPTION
        WHEN duplicate_object THEN NULL;
    END $$;

    CREATE TABLE IF NOT EXISTS users (
        user_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        username VARCHAR(255) NOT NULL UNIQUE,
        email VARCHAR(255) UNIQUE,
        password_hash VARCHAR(255) NOT NULL,
        role VARCHAR(50) NOT NULL DEFAULT 'member',
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS rooms (
        room_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id UUID NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
        title VARCHAR(255) NOT NULL,
        description TEXT,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS room_users (
        room_id UUID NOT NULL REFERENCES rooms(room_id) ON DELETE CASCADE,
        user_id UUID NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
        role room_role NOT NULL DEFAULT 'MEMBER',
        joined_on TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (room_id, user_id)
    );

    CREATE TABLE IF NOT EXISTS messages (
        message_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        room_id UUID NOT NULL REFERENCES rooms(room_id) ON DELETE CASCADE,
        poster_id UUID NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
        body TEXT NOT NULL,
        client_message_id VARCHAR(255) UNIQUE,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS messages_room_created_idx
        ON messages (room_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS invites (
        invite_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        room_id UUID NOT NULL REFERENCES rooms(room_id) ON DELETE CASCADE,
        code VARCHAR(64) NOT NULL UNIQUE,
        created_by UUID NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
        created_at TIMESTAMP NOT NULL DEFAULT now(),
        expires_at TIMESTAMP NOT NULL,
        CHECK (expires_at > created_at)
    );

    CREATE INDEX IF NOT EXISTS invites_expires_at_idx
        ON invites (expires_at);

    CREATE TABLE IF NOT EXISTS summaries (
        summary_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        room_id UUID NOT NULL REFERENCES rooms(room_id) ON DELETE CASCADE,
        created_by UUID REFERENCES users(user_id) ON DELETE SET NULL,
        from_message_id UUID REFERENCES messages(message_id) ON DELETE SET NULL,
        to_message_id UUID REFERENCES messages(message_id) ON DELETE SET NULL,
        title VARCHAR(255) NOT NULL DEFAULT 'Room summary',
        summary TEXT NOT NULL,
        points JSONB NOT NULL DEFAULT '[]'::jsonb,
        definitions JSONB NOT NULL DEFAULT '[]'::jsonb,
        status job_status NOT NULL DEFAULT 'SUCCEEDED',
        ai_model_used VARCHAR(255) NOT NULL DEFAULT 'fallback',
        generated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS summaries_room_generated_idx
        ON summaries (room_id, generated_at DESC);

    CREATE TABLE IF NOT EXISTS process_logs (
        log_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        process_type process_type NOT NULL,
        status job_status NOT NULL DEFAULT 'RUNNING',
        room_id UUID REFERENCES rooms(room_id) ON DELETE SET NULL,
        user_id UUID REFERENCES users(user_id) ON DELETE SET NULL,
        summary_id UUID REFERENCES summaries(summary_id) ON DELETE SET NULL,
        started_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        completed_at TIMESTAMP,
        error_message TEXT
    );

    CREATE INDEX IF NOT EXISTS process_logs_status_started_idx
        ON process_logs (status, started_at);
`;

async function main() {
    const client = new Client({
        user: process.env.DB_USER,
        host: process.env.DB_HOST || 'localhost',
        database: process.env.DB_NAME || 'devrooms',
        password: process.env.DB_PASSWORD,
        port: Number(process.env.DB_PORT) || 5432,
    });

    try {
        console.log('Seeding database...');
        await client.connect();
        await client.query('BEGIN');
        await client.query(createSchemaSql);

        // Seed test users (password for both: "password123")
        const pwOne = hashPassword('password123');
        const pwTwo = hashPassword('password123');

        await client.query(
            `INSERT INTO users (username, email, password_hash, role)
             VALUES
               ('test_user_one', 'user1@devrooms.local', $1, 'member'),
               ('test_user_two', 'user2@devrooms.local', $2, 'member')
             ON CONFLICT (username) DO NOTHING;`,
            [pwOne, pwTwo],
        );

        const usersRes = await client.query(
            `SELECT user_id, username FROM users WHERE username IN ('test_user_one', 'test_user_two');`,
        );
        const userMap = Object.fromEntries(
            usersRes.rows.map((u) => [u.username, u.user_id]),
        );
        const userOneId = userMap.test_user_one;
        const userTwoId = userMap.test_user_two;

        if (!userOneId || !userTwoId) {
            throw new Error('Could not seed or locate test users.');
        }

        // Seed rooms (idempotent check by title)
        let initialRoomId = (
            await client.query(`SELECT room_id FROM rooms WHERE title = 'Initial Room' LIMIT 1`)
        ).rows[0]?.room_id;

        if (!initialRoomId) {
            const res = await client.query(
                `INSERT INTO rooms (user_id, title, description)
                 VALUES ($1, $2, $3)
                 RETURNING room_id;`,
                [
                    userOneId,
                    'Initial Room',
                    'Sample room for testing live chat and AI summaries.',
                ],
            );
            initialRoomId = res.rows[0].room_id;
        }

        let frontendRoomId = (
            await client.query(`SELECT room_id FROM rooms WHERE title = 'Frontend' LIMIT 1`)
        ).rows[0]?.room_id;

        if (!frontendRoomId) {
            const res = await client.query(
                `INSERT INTO rooms (user_id, title, description)
                 VALUES ($1, $2, $3)
                 RETURNING room_id;`,
                [
                    userTwoId,
                    'Frontend',
                    'Frontend system design notes, WebSockets, and API contracts.',
                ],
            );
            frontendRoomId = res.rows[0].room_id;
        }

        // Seed room memberships
        await client.query(
            `INSERT INTO room_users (room_id, user_id, role, joined_on)
             VALUES
               ($1, $2, 'OWNER', NOW()),
               ($1, $3, 'MEMBER', NOW()),
               ($4, $3, 'OWNER', NOW()),
               ($4, $2, 'MEMBER', NOW())
             ON CONFLICT (room_id, user_id) DO NOTHING;`,
            [initialRoomId, userOneId, userTwoId, frontendRoomId],
        );

        // Seed messages
        await client.query(
            `INSERT INTO messages (room_id, poster_id, body, client_message_id)
             VALUES
               ($1, $2, 'Initial message posted in room. We are using PostgreSQL and JWT through the API gateway.', 'client-msg-001'),
               ($1, $3, 'Hey! Let us test WebSocket live messaging and the AI summary tool with Wikipedia definitions.', 'client-msg-002'),
               ($4, $3, 'Let us connect Socket.IO in React and verify REST endpoints for rooms and invites.', 'client-msg-003')
             ON CONFLICT (client_message_id) DO NOTHING;`,
            [initialRoomId, userOneId, userTwoId, frontendRoomId],
        );

        const msgsRes = await client.query(
            `SELECT message_id, client_message_id FROM messages
             WHERE client_message_id IN ('client-msg-001', 'client-msg-002');`,
        );
        const msgMap = Object.fromEntries(
            msgsRes.rows.map((m) => [m.client_message_id, m.message_id]),
        );

        // Seed an initial summary if none exists for Initial Room
        const existingSummary = await client.query(
            `SELECT summary_id FROM summaries WHERE room_id = $1 LIMIT 1;`,
            [initialRoomId],
        );

        let summaryId = existingSummary.rows[0]?.summary_id;
        if (!summaryId) {
            const summaryResult = await client.query(
                `INSERT INTO summaries (
                    room_id, created_by, from_message_id, to_message_id,
                    title, summary, points, definitions, status, ai_model_used, generated_at
                 )
                 VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb, 'SUCCEEDED', 'seed', CURRENT_TIMESTAMP)
                 RETURNING summary_id;`,
                [
                    initialRoomId,
                    userOneId,
                    msgMap['client-msg-001'] || null,
                    msgMap['client-msg-002'] || null,
                    'Room summary',
                    'Team kicked off the room and confirmed readiness for live chat and AI summaries.',
                    JSON.stringify([
                        {
                            label: 'Architecture',
                            text: 'Using PostgreSQL and JWT authentication routed through the API Gateway.',
                        },
                        {
                            label: 'Next step',
                            text: 'Verify WebSocket messaging and AI summary generation with Wikipedia definitions.',
                        },
                    ]),
                    JSON.stringify([]),
                ],
            );
            summaryId = summaryResult.rows[0].summary_id;

            await client.query(
                `INSERT INTO process_logs (
                    process_type, status, room_id, user_id, summary_id, completed_at
                 )
                 VALUES
                   ('AI_SUMMARY', 'SUCCEEDED', $1, $2, $3, CURRENT_TIMESTAMP),
                   ('WEBSOCKET', 'RUNNING', $1, $2, NULL, NULL);`,
                [initialRoomId, userOneId, summaryId],
            );
        }

        await client.query('COMMIT');
        console.log('Completed seeding. Test logins: test_user_one / password123 and test_user_two / password123');
    } catch (err) {
        await client.query('ROLLBACK').catch(() => { });
        console.error('An error occurred while seeding the database:', err);
        throw err;
    } finally {
        await client.end().catch(() => { });
    }
}

main();