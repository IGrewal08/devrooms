import { useEffect, useMemo, useRef, useState } from 'react';
import './App.css';
import MessageItem from './MessageItem';
import ChatInputForm from './ChatInputForm';
import { getRoomMessages, postRoomMessage } from './api';
import { connectSocket } from './socket';

/**
 * ChatArea (Center Column)
 * Displays the active room header, scrollable live message stream (users + DevAgent),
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
    const [typingState, setTypingState] = useState({
        roomId: null,
        users: [],
    });
    const [inputText, setInputText] = useState('');
    const typingTimeoutRef = useRef(null);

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

    // Fetch initial messages via api-gateway whenever the selected room changes
    useEffect(() => {
        const roomId = currentRoom?.room_id;
        if (!roomId) return;
        let cancelled = false;

        async function fetchMessages() {
            try {
                const roomMessages = await getRoomMessages(roomId);
                if (!cancelled) {
                    setRoomMessagesState({ roomId, items: roomMessages });
                }
            } catch (err) {
                console.error('Failed to fetch messages:', err);
            }
        }

        fetchMessages();
        return () => {
            cancelled = true;
        };
    }, [currentRoom]);

    // Join the active room over Socket.IO and subscribe to live message/typing events
    useEffect(() => {
        const roomId = currentRoom?.room_id;
        if (!roomId || !currentUser) return;

        const socket = connectSocket();
        if (!socket) return;

        const joinActiveRoom = () => {
            socket.emit('room:join', { roomId });
        };

        joinActiveRoom();
        socket.on('connect', joinActiveRoom);

        const handleIncomingMessage = (incoming) => {
            if (!incoming || incoming.room_id !== roomId) return;
            setRoomMessagesState((prev) => {
                const currentItems = prev.roomId === roomId ? prev.items : [];
                if (
                    incoming.message_id &&
                    currentItems.some((m) => m.message_id === incoming.message_id)
                ) {
                    return prev;
                }
                return { roomId, items: [...currentItems, incoming] };
            });
        };

        const handleUpdatedMessage = (updated) => {
            if (!updated || updated.room_id !== roomId) return;
            setRoomMessagesState((prev) => {
                if (prev.roomId !== roomId) return prev;
                return {
                    roomId,
                    items: prev.items.map((m) =>
                        m.message_id === updated.message_id ? { ...m, ...updated } : m,
                    ),
                };
            });
        };

        const handleDeletedMessage = ({ roomId: evtRoomId, messageId }) => {
            if (evtRoomId !== roomId) return;
            setRoomMessagesState((prev) => {
                if (prev.roomId !== roomId) return prev;
                return {
                    roomId,
                    items: prev.items.filter((m) => m.message_id !== messageId),
                };
            });
        };

        const handleTyping = ({ roomId: evtRoomId, username, isTyping }) => {
            if (evtRoomId !== roomId || !username) return;
            setTypingState((prev) => {
                const list = prev.roomId === roomId ? prev.users : [];
                if (isTyping) {
                    return list.includes(username)
                        ? prev
                        : { roomId, users: [...list, username] };
                }
                return { roomId, users: list.filter((u) => u !== username) };
            });
        };

        socket.on('chat:message', handleIncomingMessage);
        socket.on('chat:message:updated', handleUpdatedMessage);
        socket.on('chat:message:deleted', handleDeletedMessage);
        socket.on('chat:typing', handleTyping);

        return () => {
            socket.off('connect', joinActiveRoom);
            socket.off('chat:message', handleIncomingMessage);
            socket.off('chat:message:updated', handleUpdatedMessage);
            socket.off('chat:message:deleted', handleDeletedMessage);
            socket.off('chat:typing', handleTyping);
            socket.emit('room:leave', { roomId });
        };
    }, [currentRoom, currentUser]);

    const typingUsers =
        currentRoom?.room_id && typingState.roomId === currentRoom.room_id
            ? typingState.users
            : [];

    // Derive visible message stream + latest DevAgent summary card
    const messages = useMemo(() => {
        const roomId = currentRoom?.room_id;
        if (!roomId) return [];

        const baseMessages =
            roomMessagesState.roomId === roomId ? roomMessagesState.items : [];

        if (
            latestSummary &&
            (!latestSummary.roomId || latestSummary.roomId === roomId)
        ) {
            const agentMessage = {
                id: `agent-summary-${latestSummary.generatedAt || roomId}`,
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
                    footerNote: latestSummary.footerNote,
                },
            };
            return [...baseMessages, agentMessage];
        }

        return baseMessages;
    }, [currentRoom, roomMessagesState, latestSummary]);

    const handleInputChange = (nextVal) => {
        setInputText(nextVal);
        const roomId = currentRoom?.room_id;
        const socket = connectSocket();
        if (!roomId || !socket?.connected) return;

        socket.emit('chat:typing', { roomId, isTyping: Boolean(nextVal.trim()) });
        clearTimeout(typingTimeoutRef.current);
        typingTimeoutRef.current = setTimeout(() => {
            socket.emit('chat:typing', { roomId, isTyping: false });
        }, 1500);
    };

    // Send via WebSocket when connected (falls back to REST API if offline)
    const handleMessageInput = async (e) => {
        e.preventDefault();
        const trimmed = inputText.trim();
        if (!trimmed || !currentRoom?.room_id) return;

        const roomId = currentRoom.room_id;
        const socket = connectSocket();

        if (socket?.connected) {
            socket.emit('chat:typing', { roomId, isTyping: false });
            socket.emit('chat:send', { roomId, body: trimmed }, (ack) => {
                if (ack?.ok && ack.message) {
                    setRoomMessagesState((prev) => {
                        const currentItems = prev.roomId === roomId ? prev.items : [];
                        if (currentItems.some((m) => m.message_id === ack.message.message_id)) {
                            return prev;
                        }
                        return { roomId, items: [...currentItems, ack.message] };
                    });
                    setInputText('');
                } else {
                    console.error('Socket send error:', ack?.error);
                }
            });
            return;
        }

        try {
            const savedMessage = await postRoomMessage(roomId, trimmed);
            if (savedMessage) {
                setRoomMessagesState((prev) => {
                    const currentItems = prev.roomId === roomId ? prev.items : [];
                    if (currentItems.some((m) => m.message_id === savedMessage.message_id)) {
                        return prev;
                    }
                    return { roomId, items: [...currentItems, savedMessage] };
                });
                setInputText('');
            }
        } catch (err) {
            console.error('Error posting message:', err);
        }
    };

    return (
        <main id="container" className="dr-chat-column">
            {/* Top room bar */}
            <div id="roomHeader" className="dr-room-header">
                <div className="dr-room-header-left">
                    <span className="dr-room-header-icon">&lt;/&gt;</span>
                    <div>
                        <h1 className="dr-room-title">
                            {currentRoom ? currentRoom.title : 'Select a Room'}
                        </h1>
                        <p className="dr-room-subtitle">
                            {currentRoom?.description || 'Room chat and AI summaries'}
                        </p>
                    </div>
                </div>
                <div className="dr-room-header-actions">
                    <button type="button" className="dr-icon-btn" title="Pinned items">
                        &#128204;
                    </button>
                    <button type="button" className="dr-icon-btn" title="Notifications">
                        &#128276;
                    </button>
                    <button type="button" className="dr-icon-btn" title="Room options">
                        &bull;&bull;&bull;
                    </button>
                </div>
            </div>

            {/* Scrollable message stream + fixed bottom composer */}
            <div id="chatContentBox" className="dr-chat-content-box">
                <div id="chatLogBox" className="dr-chat-log-box">
                    <ul className="dr-message-list">
                        {messages.length > 0 ? (
                            messages.map((message, index) => {
                                const resolvedName =
                                    message.senderName ||
                                    message.username ||
                                    usernameById[message.poster_id] ||
                                    message.poster_id;

                                return (
                                    <MessageItem
                                        key={message.message_id || message.id || index}
                                        message={{ ...message, senderName: resolvedName }}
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
                    onChange={handleInputChange}
                    onSubmit={handleMessageInput}
                    disabled={!currentRoom}
                    roomName={currentRoom ? currentRoom.title : ''}
                    typingUsers={typingUsers}
                />
            </div>
        </main>
    );
}