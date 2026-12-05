import { useEffect, useState } from 'react';
import './App.css';
import MessageItem from './MessageItem';
import ChatInputForm from './ChatInputForm';
import { socket } from './socket';

const API_URL = import.meta.env.VITE_GATEWAY_URL || 'http://localhost:4000';

/**
 * ChatArea (Center Column)
 * Displays the active room header, scrollable message stream (users + DevAgent),
 * and the bottom ChatInputForm composer.
 */
export default function ChatArea({ currentRoom }) {
  const [messages, setMessages] = useState([]);
  const [inputText, setInputText] = useState('');
  const [typingUsers] = useState([]); // Ready for Socket.io typing events

  const roomId = currentRoom?.room_id;
  // Fetch messages whenever the selected room changes
  useEffect(() => {
    if (!roomId) {
      setMessages([]);
      return;
    }

    let ignore = false; // ignore a slow response if the user has switched to a diff room

    async function fetchMessages() {
      try {
        const response = await fetch(
          `${API_URL}/api/rooms/${roomId}/messages`,
          {
            headers: {
              Authorization: `Bearer ${localStorage.getItem('token')}`,
            },
          },
        );
        const data = await response.json();

        if (response.ok && !ignore) {
          setMessages(data.reverse());
        }
      } catch (err) {
        console.error('Failed to fetch messages:', err);
      }
    }
    fetchMessages();
    return () => {
      ignore = true;
    };
  }, [roomId]);

  // listen for live message events in this room
  useEffect(() => {
    function onNewMessage(msg) {
      if (msg.room_id === roomId) {
        setMessages((prev) => [...prev, msg]);
      }
    }

    function onUpdatedMessage(msg) {
      if (msg.room_id !== roomId) {
        return;
      }
      setMessages((prev) => {
        prev.map((m) => (m.message_id === msg.message_id ? msg : m));
      });
    }

    function onDeletedMessage({ roomId: deletedRoomId, messageId }) {
      if (deletedRoomId !== roomId) {
        return;
      }
      setMessages((prev) => prev.filter((m) => m.message_id !== messageId));
    }

    socket.on('chat:message', onNewMessage);
    socket.on('chat:message:updated', onUpdatedMessage);
    socket.on('chat:message:deleted', onDeletedMessage);

    return () => {
      socket.off('chat:message', onNewMessage);
      socket.off('chat:message:updated', onUpdatedMessage);
      socket.off('chat:message:deleted', onDeletedMessage);
    };
  }, [roomId]);

  // Send through the socket. The sender receives their own message through the broadcast.
  const handleMessageInput = async (e) => {
    e.preventDefault();
    if (!inputText.trim() || !currentRoom) return;

    socket.emit('chat:send', { roomId, body: inputText.trim() }, (res) => {
      if (res.ok) {
        setInputText('');
      } else {
        console.error('Failed to send message', res.error);
      }
    });
  };

  return (
    <main
      id="container"
      className="dr-chat-column"
    >
      {/* Figma top room bar with title, subtitle, and utility action icons */}
      <div
        id="roomHeader"
        className="dr-room-header"
      >
        <div className="dr-room-header-left">
          <span className="dr-room-header-icon">&lt;/&gt;</span>
          <div>
            <h1 className="dr-room-title">
              {currentRoom ? currentRoom.title : 'Select a Room'}
            </h1>
            <p className="dr-room-subtitle">
              {currentRoom?.description || 'Room chat, summaries and diagrams'}
            </p>
          </div>
        </div>
        <div className="dr-room-header-actions">
          <button
            type="button"
            className="dr-icon-btn"
            title="Pinned items"
          >
            📌
          </button>
          <button
            type="button"
            className="dr-icon-btn"
            title="Notifications"
          >
            🔔
          </button>
          <button
            type="button"
            className="dr-icon-btn"
            title="Room options"
          >
            •••
          </button>
        </div>
      </div>

      {/* Scrollable message stream + fixed bottom composer */}
      <div
        id="chatContentBox"
        className="dr-chat-content-box"
      >
        <div
          id="chatLogBox"
          className="dr-chat-log-box"
        >
          <ul className="dr-message-list">
            {messages.length > 0 ? (
              messages.map((message, index) => (
                <MessageItem
                  key={message.message_id}
                  message={message}
                />
              ))
            ) : (
              <p className="no-messages dr-empty-state">No messages yet!</p>
            )}
          </ul>
        </div>

        <ChatInputForm
          value={inputText}
          onChange={setInputText}
          onSubmit={handleMessageInput}
          disabled={!currentRoom}
          roomName={currentRoom ? currentRoom.title : ''}
          typingUsers={typingUsers}
        />
      </div>
    </main>
  );
}
