import { useCallback, useEffect, useState } from 'react';
import './App.css';
import Sidebar from './Sidebar';
import ChatArea from './ChatArea';
import RightPanel from './RightPanel';
import {
    clearToken,
    getCurrentUser,
    getRooms,
    getToken,
    login,
    logout,
    register,
} from './api';
import { connectSocket, disconnectSocket } from './socket';

function App() {
    const [currentRoom, setCurrentRoom] = useState(null);
    const [rooms, setRooms] = useState([]);
    const [currentUser, setCurrentUser] = useState(null);
    const [roomMembers, setRoomMembers] = useState([]);
    const [latestSummary, setLatestSummary] = useState(null);

    const [showAuthModal, setShowAuthModal] = useState(() => !getToken());
    const [authMode, setAuthMode] = useState('login');
    const [authForm, setAuthForm] = useState({
        username: '',
        email: '',
        password: '',
    });
    const [authError, setAuthError] = useState('');
    const [authBusy, setAuthBusy] = useState(false);

    // Event-driven workspace reload (used after login, register, or invite join)
    const reloadWorkspace = useCallback(async () => {
        if (!getToken()) {
            disconnectSocket();
            setShowAuthModal(true);
            return;
        }

        try {
            const userProfile = await getCurrentUser();
            setCurrentUser(userProfile);
            connectSocket();

            const roomList = await getRooms();
            setRooms(roomList);
            setCurrentRoom((prev) => {
                if (prev && roomList.some((r) => r.room_id === prev.room_id)) {
                    return prev;
                }
                return roomList[0] || null;
            });
            setShowAuthModal(false);
        } catch (err) {
            console.error('Failed to initialize workspace:', err);
            if (err.status === 401) {
                clearToken();
                disconnectSocket();
                setCurrentUser(null);
                setRooms([]);
                setCurrentRoom(null);
                setShowAuthModal(true);
            }
        }
    }, []);

    // Initial load on mount
    useEffect(() => {
        if (!getToken()) return;
        let cancelled = false;

        async function init() {
            try {
                const userProfile = await getCurrentUser();
                if (cancelled) return;
                setCurrentUser(userProfile);
                connectSocket();

                const roomList = await getRooms();
                if (cancelled) return;
                setRooms(roomList);
                setCurrentRoom((prev) => {
                    if (prev && roomList.some((r) => r.room_id === prev.room_id)) {
                        return prev;
                    }
                    return roomList[0] || null;
                });
                setShowAuthModal(false);
            } catch (err) {
                if (cancelled) return;
                console.error('Failed to initialize workspace:', err);
                if (err.status === 401) {
                    clearToken();
                    disconnectSocket();
                    setCurrentUser(null);
                    setRooms([]);
                    setCurrentRoom(null);
                    setShowAuthModal(true);
                }
            }
        }

        init();
        return () => {
            cancelled = true;
        };
    }, []);

    // Listen for room-level WebSocket lifecycle events while authenticated
    useEffect(() => {
        if (!currentUser) return;
        const socket = connectSocket();
        if (!socket) return;

        const handleRemovedOrDeleted = ({ roomId }) => {
            setRooms((prev) => prev.filter((r) => r.room_id !== roomId));
            setCurrentRoom((prev) => (prev?.room_id === roomId ? null : prev));
        };

        const handleRoomSummary = (summaryPayload) => {
            if (summaryPayload) {
                setLatestSummary(summaryPayload);
            }
        };

        socket.on('room:removed', handleRemovedOrDeleted);
        socket.on('room:deleted', handleRemovedOrDeleted);
        socket.on('room:summary', handleRoomSummary);

        return () => {
            socket.off('room:removed', handleRemovedOrDeleted);
            socket.off('room:deleted', handleRemovedOrDeleted);
            socket.off('room:summary', handleRoomSummary);
        };
    }, [currentUser]);

    const handleChangeRoom = (room) => {
        setCurrentRoom(room);
        setRoomMembers([]);
        setLatestSummary(null);
    };

    const handleRoomCreated = (createdRoom) => {
        if (!createdRoom) return;
        setRooms((prevRooms) => {
            if (prevRooms.some((r) => r.room_id === createdRoom.room_id)) {
                return prevRooms;
            }
            return [createdRoom, ...prevRooms];
        });
        setCurrentRoom(createdRoom);
        setRoomMembers([]);
        setLatestSummary(null);
    };

    const handleAuthSubmit = async (e) => {
        e.preventDefault();
        setAuthError('');
        setAuthBusy(true);

        try {
            if (authMode === 'register') {
                await register({
                    username: authForm.username.trim(),
                    email: authForm.email.trim(),
                    password: authForm.password,
                });
            } else {
                const payload = authForm.username.includes('@')
                    ? { email: authForm.username.trim(), password: authForm.password }
                    : { username: authForm.username.trim(), password: authForm.password };
                await login(payload);
            }

            setAuthForm({ username: '', email: '', password: '' });
            await reloadWorkspace();
        } catch (err) {
            setAuthError(err.message || 'Authentication failed.');
        } finally {
            setAuthBusy(false);
        }
    };

    const handleLogout = () => {
        logout();
        disconnectSocket();
        setCurrentUser(null);
        setRooms([]);
        setCurrentRoom(null);
        setRoomMembers([]);
        setLatestSummary(null);
        setShowAuthModal(true);
    };

    return (
        <div id="mainContainer">
            <Sidebar
                rooms={rooms}
                currentRoom={currentRoom}
                currentUser={currentUser}
                handleChangeRoom={handleChangeRoom}
                onRoomCreated={handleRoomCreated}
                onRoomJoined={reloadWorkspace}
                onOpenSettings={() => setShowAuthModal(true)}
            />
            <ChatArea
                currentRoom={currentRoom}
                currentUser={currentUser}
                roomMembers={roomMembers}
                latestSummary={latestSummary}
            />
            <RightPanel
                currentRoom={currentRoom}
                latestSummary={latestSummary}
                onMembersLoaded={setRoomMembers}
                onSummaryGenerated={setLatestSummary}
            />

            {showAuthModal && (
                <div
                    style={{
                        position: 'fixed',
                        inset: 0,
                        background: 'rgba(0, 0, 0, 0.72)',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        zIndex: 1000,
                    }}
                >
                    <div
                        className="dr-card"
                        style={{ width: '340px', marginTop: 0, padding: '20px' }}
                    >
                        <div className="dr-card-title">
                            {currentUser
                                ? `Signed in as ${currentUser.username}`
                                : authMode === 'login'
                                    ? 'Sign in to DevRooms'
                                    : 'Create a DevRooms account'}
                        </div>
                        <div className="dr-card-subtitle">
                            Authenticated via API Gateway (JWT)
                        </div>

                        {currentUser ? (
                            <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                                <button
                                    type="button"
                                    className="dr-tool-card"
                                    onClick={handleLogout}
                                >
                                    <span className="dr-tool-title">Sign out</span>
                                    <span className="dr-tool-arrow">&rarr;</span>
                                </button>
                                <button
                                    type="button"
                                    className="dr-invite-btn"
                                    onClick={() => setShowAuthModal(false)}
                                >
                                    Close
                                </button>
                            </div>
                        ) : (
                            <form
                                onSubmit={handleAuthSubmit}
                                style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}
                            >
                                <input
                                    type="text"
                                    required
                                    placeholder={
                                        authMode === 'login' ? 'Username or email' : 'Username'
                                    }
                                    value={authForm.username}
                                    onChange={(e) =>
                                        setAuthForm((prev) => ({
                                            ...prev,
                                            username: e.target.value,
                                        }))
                                    }
                                    className="dr-search-box dr-search-input"
                                />

                                {authMode === 'register' && (
                                    <input
                                        type="email"
                                        required
                                        placeholder="Email"
                                        value={authForm.email}
                                        onChange={(e) =>
                                            setAuthForm((prev) => ({
                                                ...prev,
                                                email: e.target.value,
                                            }))
                                        }
                                        className="dr-search-box dr-search-input"
                                    />
                                )}

                                <input
                                    type="password"
                                    required
                                    placeholder="Password"
                                    value={authForm.password}
                                    onChange={(e) =>
                                        setAuthForm((prev) => ({
                                            ...prev,
                                            password: e.target.value,
                                        }))
                                    }
                                    className="dr-search-box dr-search-input"
                                />

                                {authError && (
                                    <div style={{ color: '#f87171', fontSize: '0.78rem' }}>
                                        {authError}
                                    </div>
                                )}

                                <button
                                    type="submit"
                                    disabled={authBusy}
                                    className="dr-tool-card"
                                    style={{ justifyContent: 'center' }}
                                >
                                    <span className="dr-tool-title">
                                        {authBusy
                                            ? 'Please wait...'
                                            : authMode === 'login'
                                                ? 'Sign in'
                                                : 'Register'}
                                    </span>
                                </button>

                                <button
                                    type="button"
                                    className="dr-invite-btn"
                                    style={{ marginTop: 0 }}
                                    onClick={() => {
                                        setAuthError('');
                                        setAuthMode((m) => (m === 'login' ? 'register' : 'login'));
                                    }}
                                >
                                    {authMode === 'login'
                                        ? 'Need an account? Register'
                                        : 'Already have an account? Sign in'}
                                </button>
                            </form>
                        )}
                    </div>
                </div>
            )}
        </div>
    );
}

export default App;