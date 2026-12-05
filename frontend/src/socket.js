import { io } from 'socket.io-client';
import { getToken } from './api';

const SOCKET_URL =
    import.meta.env.VITE_SOCKET_URL ||
    (import.meta.env.VITE_API_GATEWAY_URL
        ? import.meta.env.VITE_API_GATEWAY_URL.replace(/\/api\/?$/, '')
        : 'http://localhost:4000');

let socketInstance = null;

export function connectSocket() {
    const token = getToken();
    if (!token) return null;

    if (socketInstance) {
        socketInstance.auth = { token };
        if (!socketInstance.connected) {
            socketInstance.connect();
        }
        return socketInstance;
    }

    socketInstance = io(SOCKET_URL, {
        auth: { token },
        transports: ['websocket', 'polling'],
        autoConnect: true,
    });

    return socketInstance;
}

export function getSocket() {
    return socketInstance;
}

export function disconnectSocket() {
    if (socketInstance) {
        socketInstance.disconnect();
        socketInstance = null;
    }
}