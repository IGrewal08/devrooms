// One shared socket for the frontend
import { io } from 'socket.io-client';
import { getToken } from './api';

const GATEWAY_URL = import.meta.env.VITE_GATEWAY_URL || 'http://localhost:3000';

export const socket = io(GATEWAY_URL, {
  autoConnect: false,
  transports: ['polling', 'websocket'],
  auth: (cb) => {
    cb({ token: getToken() || '' });
  },
});
