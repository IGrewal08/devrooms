import { useEffect, useState, useMemo, useRef, useCallback } from 'react';
import './App.css';
import {
  deleteRoomMessage,
  getRoomMessages,
  postRoomMessage,
  updateRoomMessage,
  updateRoom,
} from './api.js';
import MessageItem from './MessageItem';
import ChatInputForm from './ChatInputForm';
import { socket } from './socket';

function getRoomId(room) {
  return room?.id || room?.room_id || null;
}

function getMessageId(msg) {
  return msg?.id || msg?.message_id || null;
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
  onRegisterAppendMessage,
  onRoomUpdated,
  onMessagesChange,
}) {
  const [roomMessagesState, setRoomMessagesState] = useState({
    roomId: null,
    items: [],
  });
  const [inputText, setInputText] = useState('');
  const [sending, setSending] = useState(false);
  const [typingUsers] = useState([]);
  const [editingRoom, setEditingRoom] = useState(false);
  const [titleDraft, setTitleDraft] = useState('');
  const [descDraft, setDescDraft] = useState('');
  const [savingRoom, setSavingRoom] = useState(false);

  const activeRoomId = getRoomId(currentRoom);
    const chatLogRef = useRef(null);



  // Map user UUIDs to usernames so messages render readable sender names
  const usernameById = useMemo(() => {
    const map = {};
    const myId = currentUser?.user_id || currentUser?.id;
    if (myId && currentUser?.username) {
      map[myId] = currentUser.username;
    }
    for (const member of roomMembers) {
      const id = member.user_id || member.id;
      const name = member.username || member.name;
      if (id && name) map[id] = name;
    }
    return map;
  }, [currentUser, roomMembers]);

  const appendMessage = useCallback(
    (msg) => {
      if (!msg || !activeRoomId) return;
      const msgRoomId = String(msg.room_id || msg.roomId || activeRoomId);
      if (msgRoomId !== String(activeRoomId)) return;

      const msgId = getMessageId(msg);
      setRoomMessagesState((prev) => {
        const current = prev.roomId === activeRoomId ? prev.items : [];
        if (msgId && current.some((item) => getMessageId(item) === msgId)) {
          return { roomId: activeRoomId, items: current.slice(-50) };
        }
        return {
          roomId: activeRoomId,
          items: [...current, msg].slice(-50),
        };
      });
    },
    [activeRoomId],
  );

  // on AI summaries update chat area to display for that active room
  useEffect(() => {
    if (!onRegisterAppendMessage) return;
    onRegisterAppendMessage(appendMessage);
    return () => onRegisterAppendMessage(null);
  }, [onRegisterAppendMessage, appendMessage]);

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
      if (deletedRoomId !== activeRoomId || !deletedMessageId) return;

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

    socket.on('chat:message', appendMessage);
    socket.on('chat:message:updated', onUpdatedMessage);
    socket.on('chat:message:deleted', onDeletedMessage);

    return () => {
      socket.off('chat:message', appendMessage);
      socket.off('chat:message:updated', onUpdatedMessage);
      socket.off('chat:message:deleted', onDeletedMessage);
    };
  }, [activeRoomId, appendMessage]);

  // Derive visible message stream + latest DevAgent summary card (avoids sync setState in effect)
  const messages = useMemo(() => {
    if (!activeRoomId || roomMessagesState.roomId !== activeRoomId) return [];
    return roomMessagesState.items.slice(-50);
  }, [activeRoomId, roomMessagesState]);

  // update messages per room globally
  useEffect(() => {
    onMessagesChange?.(messages);
  }, [messages, onMessagesChange]);

  useEffect(() => {
    const el = chatLogRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages.length, activeRoomId]);

  // Send through the socket. The sender receives their own message through the broadcast.
  async function handleMessageInput(e) {
    e.preventDefault();
    const trimmed = inputText.trim();
    if (!trimmed || !activeRoomId || sending) return;

    setSending(true);
    try {
      if (socket.connected) {
        const res = await new Promise((resolve) => {
          socket.emit(
            'chat:send',
            { roomId: activeRoomId, body: trimmed },
            (ackRes) => resolve(ackRes),
          );
        });

        if (!res?.ok) {
          throw new Error(res?.error || 'Failed to send message via socket');
        }

        setInputText('');
        if (res.message) appendMessage(res.message);
      } else {
        const savedMessage = await postRoomMessage(activeRoomId, trimmed);
        setInputText('');
        appendMessage(savedMessage);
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
    const trimmed = nextBody?.trim();
    if (!activeRoomId || !msgId || !trimmed) return;

    try {
      const updated = await updateRoomMessage(activeRoomId, msgId, trimmed);
      setRoomMessagesState((prev) => {
        if (prev.roomId !== activeRoomId) return prev;
        return {
          roomId: activeRoomId,
          items: prev.items.map((item) =>
            getMessageId(item) === msgId
              ? updated || { ...item, body: trimmed }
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

  function handleOpenRoomEditor() {
    if (!currentRoom) return;
    setTitleDraft(currentRoom.title || '');
    setDescDraft(currentRoom.description || '');
    setEditingRoom((prev) => !prev);
  }

  async function handleSaveRoomDetails(e) {
      e.preventDefault();
    const trimmedTitle = titleDraft.trim();
    if (!activeRoomId || !trimmedTitle || savingRoom) return;

    setSavingRoom(true);
    try {
      const updated = await updateRoom(activeRoomId, {
        title: trimmedTitle,
        description: descDraft.trim(),
      });
      onRoomUpdated?.(
        updated || {
          id: activeRoomId,
          title: trimmedTitle,
          description: descDraft.trim(),
        },
      );
      setEditingRoom(false);
    } catch (err) {
      console.error('Error updating room:', err);
      window.alert(`Could not update room: ${err.message}`);
    } finally {
      setSavingRoom(false);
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
            title="Room options"
            disabled={!currentRoom}
            onClick={handleOpenRoomEditor}
          >
            •••
          </button>
        </div>
      </div>

      {editingRoom && currentRoom && (
        <form
          onSubmit={handleSaveRoomDetails}
          className="dr-inline-form"
        >
          <input
            type="text"
            required
            value={titleDraft}
            onChange={(e) => setTitleDraft(e.target.value)}
            placeholder="Room title"
            className="dr-input"
            disabled={savingRoom}
          />
          <input
            type="text"
            value={descDraft}
            onChange={(e) => setDescDraft(e.target.value)}
            placeholder="Room description"
            className="dr-input"
            disabled={savingRoom}
          />
          <button
            type="submit"
            className="dr-btn-primary"
            disabled={savingRoom}
          >
            {savingRoom ? 'Saving...' : 'Save'}
          </button>
          <button
            type="button"
            className="dr-btn-secondary"
            onClick={() => setEditingRoom(false)}
            disabled={savingRoom}
          >
            Cancel
          </button>
        </form>
      )}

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
