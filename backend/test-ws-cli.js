import readline from 'node:readline';
import { io } from 'socket.io-client';

const GATEWAY = process.env.GATEWAY_URL || 'http://localhost:4000';
const [, , username, password, roomIdArg] = process.argv;

if (!username || !password) {
    console.log('Usage: node test-ws-cli.js <username> <password> [roomId]');
    process.exit(1);
}

async function api(path, { method = 'GET', body, token } = {}) {
    const res = await fetch(`${GATEWAY}${path}`, {
        method,
        headers: {
            'Content-Type': 'application/json',
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
    });
    const data = res.status === 204 ? null : await res.json().catch(() => ({}));
    return { status: res.status, data };
}

async function main() {
    // 1. Login (or auto-register if account does not exist yet)
    let auth = await api('/api/auth/login', {
        method: 'POST',
        body: { username, password },
    });

    if (auth.status !== 200 || !auth.data?.token) {
        auth = await api('/api/auth/register', {
            method: 'POST',
            body: { username, email: `${username}@devrooms.local`, password },
        });
    }

    const token = auth.data?.token;
    if (!token) {
        console.error('Auth failed:', auth);
        process.exit(1);
    }

    // 2. Pick or create a room
    let roomId = roomIdArg;
    if (!roomId) {
        const roomsRes = await api('/api/rooms', { token });
        const rooms = Array.isArray(roomsRes.data) ? roomsRes.data : [];
        if (rooms.length > 0) {
            roomId = rooms[0].room_id;
        } else {
            const created = await api('/api/rooms', {
                method: 'POST',
                token,
                body: {
                    title: 'Live WS Test Room',
                    description: 'Multi-terminal WebSocket & AI summary test',
                },
            });
            roomId = created.data?.room_id;
        }
    }

    console.log(`\nLogged in as "${username}"`);
    console.log(`Active Room ID: ${roomId}`);

    // 3. Connect WebSocket with JWT
    const socket = io(GATEWAY, { auth: { token } });

    socket.on('connect_error', (err) => {
        console.error('WebSocket auth/connection error:', err.message);
        process.exit(1);
    });

    socket.on('connect', () => {
        console.log(`WebSocket connected (socket.id=${socket.id})`);
        socket.emit('room:join', { roomId }, (ack) => {
            if (!ack?.ok) {
                console.error(
                    'Could not join room via WS:',
                    ack?.error,
                    '\nTip: Type /invite in User 1 terminal and /join <code> in User 2 terminal.',
                );
            } else {
                console.log(`Joined room:${roomId} — live chat ready!`);
            }
            console.log(
                'Commands: type any message | /invite | /join <code> | /summary | /exit\n',
            );
        });
    });

    socket.on('chat:message', (msg) => {
        console.log(
            `\n[WS ${new Date(msg.created_at).toLocaleTimeString()}] ${msg.poster_id}: ${msg.body}`,
        );
        rl.prompt(true);
    });

    const rl = readline.createInterface({
        input: process.stdin,
        output: process.stdout,
        prompt: `${username}> `,
    });
    rl.prompt();

    rl.on('line', async (line) => {
        const text = line.trim();
        if (!text) return rl.prompt();

        if (text === '/exit') {
            socket.disconnect();
            process.exit(0);
        }

        if (text === '/invite') {
            const inv = await api(`/api/rooms/${roomId}/invites`, {
                method: 'POST',
                token,
            });
            console.log('Invite code (valid 2 min):', inv.data?.code || inv.data);
            return rl.prompt();
        }

        if (text.startsWith('/join ')) {
            const code = text.slice(6).trim();
            const joined = await api('/api/invites/join', {
                method: 'POST',
                token,
                body: { code },
            });
            if (joined.status === 201) {
                roomId = joined.data.roomId;
                console.log(`Joined room ${roomId} via invite.`);
                socket.emit('room:join', { roomId }, (ack) => {
                    console.log('WS room:join ack:', ack);
                    rl.prompt();
                });
                return;
            }
            console.log('Join failed:', joined);
            return rl.prompt();
        }

        if (text === '/summary') {
            console.log('Calling Agentic AI summary (room-service + wiki-service)...');
            const sum = await api(`/api/rooms/${roomId}/summary`, {
                method: 'POST',
                token,
                body: { roomName: 'Live WS Test Room' },
            });
            console.log('\n--- AI SUMMARY RESPONSE ---');
            console.log(JSON.stringify(sum.data, null, 2));
            console.log('---------------------------\n');
            return rl.prompt();
        }

        // Send chat message over WebSocket
        socket.emit('chat:send', { roomId, body: text }, (ack) => {
            if (!ack?.ok) console.error('Send error:', ack?.error);
            rl.prompt();
        });
    });
}

main();