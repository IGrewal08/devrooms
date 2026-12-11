/**
 * DevRooms Frontend API Client
 * Centralizes all fetch calls through api-gateway (default: http://localhost:3000/api).
 * Automatically attaches the JWT Bearer token stored in localStorage.
 */

const API_BASE_URL =
    import.meta.env.VITE_API_GATEWAY_URL ||
    import.meta.env.VITE_API_URL ||
    'http://localhost:3000/api';
const TOKEN_KEY = 'devrooms_token';

export function getToken() {
    return localStorage.getItem(TOKEN_KEY);
}

export function setToken(token) {
    if (token) {
        localStorage.setItem(TOKEN_KEY, token);
    }
}

export function clearToken() {
    localStorage.removeItem(TOKEN_KEY);
}

/**
 * Shared fetch wrapper for api-gateway requests.
 */
async function apiFetch(path, options = {}) {
    const token = getToken();
    const headers = {
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(options.headers || {}),
    };

    const response = await fetch(`${API_BASE_URL}${path}`, {
        ...options,
        headers,
    });

    if (response.status === 204) {
        return null;
    }

    const data = await response.json().catch(() => ({}));

    if (!response.ok) {
        const message =
            data?.error || data?.message || `Request failed (${response.status})`;
        const error = new Error(message);
        error.status = response.status;
        throw error;
    }

    return data;
}

/**
 * Normalizes array/object payloads whether gateway wraps in `{ data }` or returns raw JSON.
 */
function unwrapArray(payload) {
    if (Array.isArray(payload)) return payload;
    if (Array.isArray(payload?.data)) return payload.data;
    return [];
}

function unwrapItem(payload) {
    if (Array.isArray(payload?.data)) return payload.data[0];
    if (payload?.data && typeof payload.data === 'object') return payload.data;
    return payload;
}

// --- Gateway Health ---

export async function getHealth() {
    return apiFetch('/health');
}

// --- Auth & User Routes ---

export async function register({ username, password }) {
    const result = await apiFetch('/auth/register', {
        method: 'POST',
        body: JSON.stringify({ username, password }),
    });
    if (result?.token) setToken(result.token);
    return result;
}

export async function login({ username, password }) {
    const result = await apiFetch('/auth/login', {
        method: 'POST',
        body: JSON.stringify({ username, password }),
    });
    if (result?.token) setToken(result.token);
    return result;
}

export function logout() {
    clearToken();
}

export async function getCurrentUser() {
    const result = await apiFetch('/users/me');
    return result?.user || result;
}

// --- Room Routes ---

export async function getRooms() {
    const result = await apiFetch('/rooms');
    return unwrapArray(result);
}

export async function createRooms({ title, description = '' }) {
    const result = await apiFetch('/rooms', {
        method: 'POST',
        body: JSON.stringify({ title, description }),
    });
    return unwrapItem(result);
}

export async function getRoomById(roomId) {
    const result = await apiFetch(`/rooms/${encodeURIComponent(roomId)}`);
    return unwrapItem(result);
}

export async function updateRoom(roomId, { title, description }) {
    const result = await apiFetch(`/rooms/${encodeURIComponent(roomId)}`, {
        method: 'PATCH',
        body: JSON.stringify({ title, description }),
    });
    return unwrapItem(result);
}

export async function deleteRoom(roomId) {
    return apiFetch(`/rooms/${encodeURIComponent(roomId)}`, {
        method: 'DELETE',
    });
}

// --- Room Members & Invites Routes ---

export async function getRoomMembers(roomId) {
    const result = await apiFetch(`/rooms/${encodeURIComponent(roomId)}/members`);
    return unwrapArray(result);
}

export async function leaveRoom(roomId) {
    return apiFetch(`/rooms/${encodeURIComponent(roomId)}/members/me`, {
        method: 'DELETE',
    });
}

export async function removeRoomMember(roomId, memberId) {
    return apiFetch(
        `/rooms/${encodeURIComponent(roomId)}/members/${encodeURIComponent(memberId)}`,
        { method: 'DELETE' },
    );
}

export async function createRoomInvite(roomId) {
    return apiFetch(`/rooms/${encodeURIComponent(roomId)}/invites`, {
        method: 'POST',
    });
}

export async function joinRoomWithInvite(code) {
    return apiFetch('/invites/join', {
        method: 'POST',
        body: JSON.stringify({ code }),
    });
}

// --- Message Routes ---

export async function getRoomMessages(roomId, { limit = 50, before } = {}) {
    const params = new URLSearchParams();
    if (limit) params.set('limit', String(limit));
    if (before) params.set('before', before);
    const query = params.toString() ? `?${params.toString()}` : '';

    const result = await apiFetch(
        `/rooms/${encodeURIComponent(roomId)}/messages${query}`,
    );
    // room-service returns newest-first; reverse so chat renders oldest-to-newest
    return unwrapArray(result).slice().reverse();
}

export async function postRoomMessage(roomId, body) {
    const result = await apiFetch(
        `/rooms/${encodeURIComponent(roomId)}/messages`,
        {
            method: 'POST',
            body: JSON.stringify({ body }),
        },
    );
    return unwrapItem(result);
}

export async function updateRoomMessage(roomId, messageId, body) {
    const result = await apiFetch(
        `/rooms/${encodeURIComponent(roomId)}/messages/${encodeURIComponent(messageId)}`,
        {
            method: 'PATCH',
            body: JSON.stringify({ body }),
        },
    );
    return unwrapItem(result);
}

export async function deleteRoomMessage(roomId, messageId) {
    return apiFetch(
        `/rooms/${encodeURIComponent(roomId)}/messages/${encodeURIComponent(messageId)}`,
        { method: 'DELETE' },
    );
}

// --- AI Summary Route ---

export async function getRoomSummary(roomId) {
    const result = await apiFetch(`/rooms/${encodeURIComponent(roomId)}/summary`);
    return unwrapItem(result);
}

export async function summarizeRoom(roomId, options = '') {
    const payload =
        typeof options === 'string'
            ? { roomName: options }
            : {
                roomName:
                    typeof options?.roomName === 'string'
                        ? options.roomName
                        : typeof options?.title === 'string'
                            ? options.title
                            : '',
                ...(options?.userId ? { userId: options.userId } : {}),
            };

    return apiFetch(`/rooms/${encodeURIComponent(roomId)}/summary`, {
        method: 'POST',
        body: JSON.stringify(payload),
    });
}

// --- Wikipedia Wrapper Route ---

export async function getWikiSummary(term) {
    return apiFetch(`/wiki/summary/${encodeURIComponent(term.trim())}`);
}