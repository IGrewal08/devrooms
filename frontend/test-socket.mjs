import { io } from 'socket.io-client';

const s = io('http://localhost:3000', {
  transports: ['websocket'],
  auth: {
    token:
      'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIyNTVmMDU0NS1lZTA3LTRjNDItYmRmYy01Yjk1NWIxNDcxN2UiLCJpZCI6IjI1NWYwNTQ1LWVlMDctNGM0Mi1iZGZjLTViOTU1YjE0NzE3ZSIsInVzZXJuYW1lIjoiYWxpY2VfdGVzdCIsInJvbGUiOiJtZW1iZXIiLCJpYXQiOjE3OTY5NzE1NDcsImV4cCI6MTc5NzA1Nzk0N30.Kl4CGfbof8TKtZmhg6puCJaXwJTROfVmgLEFDzNlvIo',
  },
});

s.on('connect', () => console.log('connected', s.id));
s.on('connect_error', (e) => console.log('connect_error:', e.message));
