import { describe, it, expect } from 'vitest';
import request from 'supertest';

const GATEWAY_URL = process.env.GATEWAY_URL || 'http://localhost:3000';
const gateway = request(GATEWAY_URL);

describe('DevRooms Stopped Service Resilience (502)', () => {
    it('returns 502 Bad Gateway when wiki-service is stopped', async () => {
        const authRes = await gateway.post('/api/auth/register').send({
            username: `vitest_502_${Date.now()}`,
            password: 'TestPassword123!',
        });

        expect(authRes.status).toBe(201);
        const token = authRes.body.token;

        const res = await gateway
            .get('/api/wiki/summary/WebSocket')
            .set('Authorization', `Bearer ${token}`);

        expect(res.status).toBe(502);
        expect(res.body.error).toMatch(/could not reach/i);
    });
});