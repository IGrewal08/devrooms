// One shared socket for the frontend
import { io } from 'socket.io-client';

export const socket = io(
  import.meta.env.VITE_GATEWAY_URL || 'http://localhost:4000',
  {
    autoConnect: false,
    auth: (cb) => cb({ token: localStorage.getItem('token') }),
  },
);
