import { useEffect, useState } from 'react';
import './App.css';
import Sidebar from './Sidebar';
import ChatArea from './ChatArea';
import RightPanel from './RightPanel';

function App() {
  const [currentRoom, setCurrentRoom] = useState(null);
  const [rooms, setRooms] = useState([]);

  // Create socket connection on application load
  useEffect(
    () => {
      // TODO ensure user is logged in
      socket.connect();

      // If the connection drops, rejoin the current room
      socket.on('connect', () => {
        if (currentRoom) {
          socket.emit('room:join', { roomId: currentRoom.room_id });
        }
      });

      // The owner kicked this user from a room
      socket.on('room:removed', ({ roomId }) => {
        if (currentRoom?.room_id === roomId) {
          handleChangeRoom(null);
        }
      });

      return () => {
        socket.off('connect');
        socket.off('room:removed');
        socket.disconnect();
      };
    },
    [
      /** run on user login */
    ],
  );

  // Load initial rooms from backend API on mount
  useEffect(() => {
    async function fetchRooms() {
      try {
        const response = await fetch('http://localhost:3000/api/rooms');
        const result = await response.json();

        if (result.data && result.data.length > 0) {
          setRooms(result.data);
          setCurrentRoom(result.data[0]);
        }
      } catch (err) {
        console.error('Failed to fetch rooms: ', err);
      }
    }
    fetchRooms();
  }, []);

  // Update active room when a room item is clicked in Sidebar
  const handleChangeRoom = (room) => {
    setCurrentRoom(room);
  };

  return (
    <div id="mainContainer">
      <Sidebar
        rooms={rooms}
        currentRoom={currentRoom}
        handleChangeRoom={handleChangeRoom}
      />
      <ChatArea currentRoom={currentRoom} />
      <RightPanel currentRoom={currentRoom} />
    </div>
  );
}

export default App;
