import { describe, it, expect } from 'vitest';
import request from 'supertest';

const GATEWAY_URL = process.env.GATEWAY_URL || 'http://localhost:3000';
const WIKI_SERVICE_URL = process.env.WIKI_SERVICE_URL || 'http://localhost:4004';

const gateway = request(GATEWAY_URL);
const wikiService = request(WIKI_SERVICE_URL);

const uniqueUser = `vitest_user_${Date.now()}`;
const testPassword = 'TestPassword123!';

let authToken = '';
let createdRoomId = '';

describe('DevRooms API Integration Tests (via API Gateway)', () => {
    it('1. POST /api/auth/register creates a user and returns a JWT (201)', async () => {
        const res = await gateway
            .post('/api/auth/register')
            .send({ username: uniqueUser, password: testPassword });

        expect(res.status).toBe(201);
        expect(res.body.token).toBeTruthy();
        expect(res.body.user?.username).toBe(uniqueUser);
        authToken = res.body.token;
    });

    it('2. GET /api/health reports gateway and all 4 microservices up (200)', async () => {
        const res = await gateway
            .get('/api/health')
            .set('Authorization', `Bearer ${authToken}`);

        expect(res.status).toBe(200);
        expect(res.body.gateway).toBe('up');
        expect(res.body.services).toMatchObject({
            users: 'up',
            rooms: 'up',
            ai: 'up',
            wiki: 'up',
        });
    });

    it('3. POST /api/rooms creates a new room (CRUD - Create, 201)', async () => {
        const res = await gateway
            .post('/api/rooms')
            .set('Authorization', `Bearer ${authToken}`)
            .send({
                title: 'Vitest QA Room',
                description: 'Automated room creation test',
            });

        expect(res.status).toBe(201);
        const room = res.body?.data || res.body;
        createdRoomId = room?.room_id || room?.id;
        expect(createdRoomId).toBeTruthy();
        expect(room.title).toBe('Vitest QA Room');
    });

    it('4. GET /api/rooms lists the created room (CRUD - Read, 200)', async () => {
        const res = await gateway
            .get('/api/rooms')
            .set('Authorization', `Bearer ${authToken}`);

        expect(res.status).toBe(200);
        const list = Array.isArray(res.body) ? res.body : res.body?.data || [];
        expect(
            list.some((r) => (r.room_id || r.id) === createdRoomId),
        ).toBe(true);
    });

    it('5. PATCH /api/rooms/:id updates the room title (CRUD - Update, 200)', async () => {
        const res = await gateway
            .patch(`/api/rooms/${createdRoomId}`)
            .set('Authorization', `Bearer ${authToken}`)
            .send({
                title: 'Vitest QA Room Updated',
                description: 'Updated description',
            });

        expect(res.status).toBe(200);
        const updated = res.body?.data || res.body;
        expect(updated.title).toBe('Vitest QA Room Updated');
    });

    it(
        '6. POST /api/rooms/:id/summary returns structured AI summary JSON (200)',
        async () => {
            const res = await gateway
                .post(`/api/rooms/${createdRoomId}/summary`)
                .set('Authorization', `Bearer ${authToken}`)
                .send({ roomName: 'Vitest QA Room Updated' });

            expect(res.status).toBe(200);
            expect(typeof res.body.summary).toBe('string');
            expect(Array.isArray(res.body.points)).toBe(true);
            expect(Array.isArray(res.body.definitions)).toBe(true);
            expect(Array.isArray(res.body.toolsUsed)).toBe(true);
            expect(typeof res.body.aiGenerated).toBe('boolean');
        },
        15000,
    );

    it('7. DELETE /api/rooms/:id deletes the room (CRUD - Delete, 204)', async () => {
        const res = await gateway
            .delete(`/api/rooms/${createdRoomId}`)
            .set('Authorization', `Bearer ${authToken}`);

        expect(res.status).toBe(204);
    });

    it('8. POST /api/rooms with empty title returns 400 validation error', async () => {
        const res = await gateway
            .post('/api/rooms')
            .set('Authorization', `Bearer ${authToken}`)
            .send({ title: '' });

        expect(res.status).toBe(400);
        expect(res.body.error).toBeTruthy();
    });

    it('9. Direct internal service call without x-api-key returns 401', async () => {
        const res = await wikiService.get('/wiki/summary/WebSocket');

        expect(res.status).toBe(401);
        expect(res.body.error).toBeTruthy();
    });

    it('10. GET /api/wiki/summary/:term for nonexistent term returns 404', async () => {
        const res = await gateway
            .get('/api/wiki/summary/zzzz_nonexistent_term_99999')
            .set('Authorization', `Bearer ${authToken}`);

        expect(res.status).toBe(404);
        expect(res.body.error).toBeTruthy();
    });
});