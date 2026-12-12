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

// Extracts a normalized room identifier from a room object
function getRoomId(room) {
  return room?.id || room?.room_id || null;
}

// Extracts a normalized message identifier from a message object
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

  // Appends a deduplicated message to the active room stream, keeping the latest 50 items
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

  // Registers appendMessage with the parent so external events like AI summaries can post into chat
  useEffect(() => {
    if (!onRegisterAppendMessage) return;
    onRegisterAppendMessage(appendMessage);
    return () => onRegisterAppendMessage(null);
  }, [onRegisterAppendMessage, appendMessage]);

  // Fetches recent messages for the active room when the selected room changes
  useEffect(() => {
    if (!activeRoomId) {
      setRoomMessagesState({ roomId: null, items: [] });
      return;
    }

    let cancelled = false;

    // Loads up to 50 recent messages for the current room while guarding against stale responses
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

    // Replaces an edited message in the active room's message list
    function onUpdatedMessage(msg) {
      const msgRoomId = msg.room_id || msg.roomId;
      if (String(msgRoomId) !== String(activeRoomId)) return;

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

    // Removes a deleted message from the active room's message list
    function onDeletedMessage(payload) {
      const deletedRoomId = payload?.roomId || payload?.room_id;
      const deletedMessageId = payload?.messageId || payload?.message_id;
      if (String(deletedRoomId) !== String(activeRoomId) || !deletedMessageId) {
        return;
      }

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

  // Scrolls the chat log to the bottom when new messages arrive or the room changes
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
        // Wraps the socket chat:send acknowledgement callback in a Promise
        const emitSend = (resolve) => {
          socket.emit(
            'chat:send',
            { roomId: activeRoomId, body: trimmed },
            resolve,
          );
        };
        const res = await new Promise(emitSend);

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

  // Updates an existing message's body via the API and syncs local message state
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

  // Deletes a message via the API and removes it from local message state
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

  // Toggles the inline room title/description editor prefilled with current room values
  function handleOpenRoomEditor() {
    if (!currentRoom) return;
    setTitleDraft(currentRoom.title || '');
    setDescDraft(currentRoom.description || '');
    setEditingRoom((prev) => !prev);
  }

  // Saves edited room title and description and notifies the parent component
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

  // Updates the room title draft as the user edits it
  const handleTitleDraftChange = (e) => {
    setTitleDraft(e.target.value);
  };

  // Updates the room description draft as the user edits it
  const handleDescDraftChange = (e) => {
    setDescDraft(e.target.value);
  };

  // Cancels editing room details and hides the inline form
  const handleCancelRoomEdit = () => {
    setEditingRoom(false);
  };

  return (
    <main
      id="container"
      className="dr-chat-column"
    >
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
            onChange={handleTitleDraftChange}
            placeholder="Room title"
            className="dr-input"
            disabled={savingRoom}
          />
          <input
            type="text"
            value={descDraft}
            onChange={handleDescDraftChange}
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
            onClick={handleCancelRoomEdit}
            disabled={savingRoom}
          >
            Cancel
          </button>
        </form>
      )}

      <div
        id="chatContentBox"
        className="dr-chat-content-box"
      >
        <div
          id="chatLogBox"
          ref={chatLogRef}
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

                // Passes edit callback bound to this specific message item
                const handleItemEdit = (nextBody) =>
                  handleEditMessage(message, nextBody);

                // Passes delete callback bound to this specific message item
                const handleItemDelete = () => handleDeleteMessage(message);

                return (
                  <MessageItem
                    key={getMessageId(message) || index}
                    message={message}
                    currentUser={currentUser}
                    senderName={senderName}
                    onEdit={handleItemEdit}
                    onDelete={handleItemDelete}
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
