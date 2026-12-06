import { useEffect, useState, useMemo, useRef } from 'react';
import './App.css';
import {
  deleteRoomMessage,
  getRoomMessages,
  postRoomMessage,
  updateRoomMessage,
} from './api.js';
import MessageItem from './MessageItem';
import ChatInputForm from './ChatInputForm';
import { socket } from './socket';

const API_URL = import.meta.env.VITE_GATEWAY_URL || 'http://localhost:3000';

function getRoomId(room) {
  if (!room) return null;
  return room.id || room.room_id || null;
}

function getMessageId(msg) {
  if (!msg) return null;
  return msg.id || msg.message_id || null;
}

/**
 * ChatArea (Center Column)
 * Displays the active room header, scrollable message stream (users + DevAgent),
 * and the bottom ChatInputForm composer.
 */
export default function ChatArea({
  currentRoom,
  currentUser,
  roomMembers = [],
  latestSummary,
}) {
  const [roomMessagesState, setRoomMessagesState] = useState({
    roomId: null,
    items: [],
  });
  const [inputText, setInputText] = useState('');
  const [sending, setSending] = useState(false);
  const [typingUsers] = useState([]);

  const activeRoomId = getRoomId(currentRoom);
  const chatLogRef = useRef(null);

  // Map user UUIDs to usernames so messages render readable sender names
  const usernameById = useMemo(() => {
    const map = {};
    if (currentUser) {
      const myId = currentUser.user_id || currentUser.id;
      if (myId && currentUser.username) {
        map[myId] = currentUser.username;
      }
    }
    for (const member of roomMembers) {
      const id = member.user_id || member.id;
      const name = member.username || member.name;
      if (id && name) map[id] = name;
    }
    return map;
  }, [currentUser, roomMembers]);

  // Fetch messages via api-gateway whenever the selected room changes
  useEffect(() => {
    if (!activeRoomId) {
      setRoomMessagesState({ roomId: null, items: [] });
      return;
    }

    let cancelled = false;

    async function fetchMessages() {
      try {
        const roomMessages = await getRoomMessages(activeRoomId, { limit: 50 });
        if (!cancelled) {
          setRoomMessagesState({
            roomId: activeRoomId,
            items: Array.isArray(roomMessages) ? roomMessages.slice(-50) : [],
          });
        }
      } catch (err) {
        console.error('Failed to fetch messages:', err);
      }
    }

    fetchMessages();
    return () => {
      cancelled = true;
    };
  }, [activeRoomId]);

  // Listen for live message events in the active room
  useEffect(() => {
    if (!activeRoomId) return;

    function onNewMessage(msg) {
      const msgRoomId = msg.room_id || msg.roomId;
      if (msgRoomId !== activeRoomId) return;

      const msgId = getMessageId(msg);
      setRoomMessagesState((prev) => {
        if (prev.roomId !== activeRoomId) {
          return { roomId: activeRoomId, items: [msg] };
        }
        const exists = prev.items.some((item) => getMessageId(item) === msgId);
        if (exists) {
          return prev;
        }
        return {
          roomId: activeRoomId,
          items: [...prev.items, msg].slice(-50),
        };
      });
    }

    function onUpdatedMessage(msg) {
      const msgRoomId = msg.room_id || msg.roomId;
      if (msgRoomId !== activeRoomId) return;

      const msgId = getMessageId(msg);
      setRoomMessagesState((prev) => {
        if (prev.roomId !== activeRoomId) return prev;
        return {
          roomId: activeRoomId,
          items: prev.items.map((item) =>
            getMessageId(item) === msgId ? msg : item,
          ),
        };
      });
    }

    function onDeletedMessage(payload) {
      const deletedRoomId = payload?.roomId || payload?.room_id;
      const deletedMessageId = payload?.messageId || payload?.message_id;
      if (deletedMessageId !== activeRoomId || !deletedMessageId) return;

      setRoomMessagesState((prev) => {
        if (prev.roomId !== activeRoomId) return prev;
        return {
          roomId: activeRoomId,
          items: prev.items.filter(
            (item) => getMessageId(item) !== deletedMessageId,
          ),
        };
      });
    }

    // socket emits to backend
    socket.on('chat:message', onNewMessage);
    socket.on('chat:message:updated', onUpdatedMessage);
    socket.on('chat:message:deleted', onDeletedMessage);

    return () => {
      socket.off('chat:message', onNewMessage);
      socket.off('chat:message:upload', onUpdatedMessage);
      socket.off('chat:message:deleted', onDeletedMessage);
    };
  }, [activeRoomId]);

  // Derive visible message stream + latest DevAgent summary card (avoids sync setState in effect)
  const messages = useMemo(() => {
    if (!activeRoomId) return [];

    const baseMessages =
      roomMessagesState.roomId === activeRoomId
        ? roomMessagesState.items.slice(-50)
        : [];

    if (
      latestSummary &&
      (!latestSummary.roomId || latestSummary.roomId === activeRoomId)
    ) {
      const agentMessage = {
        id: `agent-summary-${latestSummary.generatedAt || activeRoomId}`,
        senderName: 'DevAgent',
        isAgent: true,
        content: latestSummary.summary || 'Here is your room summary:',
        created_at: latestSummary.generatedAt || '',
        summary: {
          title: latestSummary.title || 'Room summary',
          roomName: latestSummary.roomName || currentRoom.title || 'Room',
          dateLabel: latestSummary.dateLabel || 'Today',
          points: latestSummary.points || [],
          definitions: latestSummary.definitions || [],
          toolsUsed: latestSummary.toolsUsed || [],
          aiGenerated: latestSummary.aiGenerated !== false,
          footerNote: latestSummary.footerNote,
        },
      };
      return [...baseMessages, agentMessage];
    }

    return baseMessages;
  }, [activeRoomId, currentRoom, roomMessagesState, latestSummary]);

  useEffect(() => {
    const el = chatLogRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [messages.length, activeRoomId]);

  // Send through the socket. The sender receives their own message through the broadcast.
  async function handleMessageInput(e) {
    e.preventDefault();
    const trimmed = inputText.trim();
    if (!trimmed || !activeRoomId || sending) return;

    setSending(true);
    try {
      const savedMessage = await postRoomMessage(activeRoomId, trimmed);
      setInputText('');

      if (savedMessage) {
        const savedId = getMessageId(savedMessage);
        setRoomMessagesState((prev) => {
          const currentItems = prev.roomId === activeRoomId ? prev.items : [];
          const exists = currentItems.some(
            (item) => getMessageId(item) === savedId,
          );
          if (exists) {
            return { roomId: activeRoomId, items: currentItems.slice(-50) };
          }
          return {
            roomId: activeRoomId,
            items: [...currentItems, savedMessage].slice(-50),
          };
        });
      }
    } catch (err) {
      console.error('Error posting message:', err);
      window.alert(`Could not send message: ${err.message}`);
    } finally {
      setSending(false);
    }
  }

  async function handleEditMessage(message, nextBody) {
    const msgId = getMessageId(message);
    if (!activeRoomId || !msgId || !nextBody || !nextBody.trim()) return;

    try {
      const updated = await updateRoomMessage(
        activeRoomId,
        msgId,
        nextBody.trim(),
      );
      setRoomMessagesState((prev) => {
        if (prev.roomId !== activeRoomId) return prev;
        return {
          roomId: activeRoomId,
          items: prev.items.map((item) =>
            getMessageId(item) === msgId
              ? updated || { ...item, body: nextBody.trim() }
              : item,
          ),
        };
      });
    } catch (err) {
      console.error('Error updating message:', err);
      window.alert(`Could not update message: ${err.message}`);
    }
  }

  async function handleDeleteMessage(message) {
    const msgId = getMessageId(message);
    if (!activeRoomId || !msgId) return;

    try {
      await deleteRoomMessage(activeRoomId, msgId);
      setRoomMessagesState((prev) => {
        if (prev.roomId !== activeRoomId) return prev;
        return {
          roomId: activeRoomId,
          items: prev.items.filter((item) => getMessageId(item) !== msgId),
        };
      });
    } catch (err) {
      console.error('Error deleting message:', err);
      window.alert(`Could not delete message: ${err.message}`);
    }
  }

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
              messages.map((message, index) => {
                const senderId =
                  message.poster_id || message.user_id || message.senderId;
                const senderName =
                  message.senderName ||
                  usernameById[senderId] ||
                  message.username ||
                  'User';

                return (
                  <MessageItem
                    key={getMessageId(message) || index}
                    message={message}
                    currentUser={currentUser}
                    senderName={senderName}
                    onEdit={handleEditMessage}
                    onDelete={handleDeleteMessage}
                  />
                );
              })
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
