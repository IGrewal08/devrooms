import { useEffect, useState } from 'react';
import { Navigate, Route, Routes, useNavigate } from 'react-router-dom';
import './App.css';
import Layout from './Layout';
import Sidebar from './Sidebar';
import ChatArea from './ChatArea';
import RightPanel from './RightPanel';
import RoomsPage from './RoomsPage';
import AiAssistantPage from './AiAssistantPage';
import {
  clearToken,
  getCurrentUser,
  getRooms,
  getToken,
  login,
  logout,
  register,
} from './api';
import { socket } from './socket';

function App() {
  const navigate = useNavigate();

  const [currentRoom, setCurrentRoom] = useState(null);
  const [rooms, setRooms] = useState([]);
  const [currentUser, setCurrentUser] = useState(null);
  const [roomMembers, setRoomMembers] = useState([]);
  const [latestSummary, setLatestSummary] = useState(null);

  const [showAuthModal, setShowAuthModal] = useState(!getToken());
  const [authMode, setAuthMode] = useState('login');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [authError, setAuthError] = useState('');
  const [authBusy, setAuthBusy] = useState(false);
  const [appendChatMessageFn, setAppendChatMessageFn] = useState(null);

  // Load initial rooms from backend API on mount
  async function loadWorkspace() {
    if (!getToken()) {
      setShowAuthModal(true);
      return;
    }

    try {
      const user = await getCurrentUser();
      setCurrentUser(user);
      setShowAuthModal(false);

      const roomList = await getRooms();
      const list = Array.isArray(roomList) ? roomList : roomList?.rooms || [];
      setRooms(list);
      if (list.length > 0) {
        setCurrentRoom((prev) => prev || list[0] || null);
      }
    } catch (err) {
      console.error('Failed to load workspace:', err);
      if (err.status === 401) {
        clearToken();
        setCurrentUser(null);
        setShowAuthModal(true);
      }
    }
  }

    // Run initial workspace load on mount when a token is present
    useEffect(() => {
        if (!getToken()) return;
        let cancelled = false;

        async function initWorkspace() {
            try {
                const user = await getCurrentUser();
                if (cancelled) return;
                setCurrentUser(user);
                setShowAuthModal(false);

                const roomList = await getRooms();
                if (cancelled) return;
                const list = Array.isArray(roomList) ? roomList : roomList?.rooms || [];
                setRooms(list);
                if (list.length > 0) {
                    setCurrentRoom((prev) => prev || list[0] || null);
                }
            } catch (err) {
                console.error('Failed to load workspace:', err);
                if (!cancelled && err.status === 401) {
                    clearToken();
                    setCurrentUser(null);
                    setShowAuthModal(true);
                }
            }
        }

        initWorkspace();
        return () => {
            cancelled = true;
        };
    }, []);
  // Create socket connection on application load
  useEffect(() => {
    if (!currentUser) return;

    socket.connect();

    function handleConnect() {
      if (currentRoom) {
        socket.emit('room:join', {
          roomId: currentRoom.id || currentRoom.room_id,
        });
      }
    }

    function handleRoomRemoved({ roomId }) {
      const activeId = currentRoom?.id || currentRoom?.room_id;
      if (activeId && activeId === roomId) {
        setCurrentRoom(null);
        setRoomMembers([]);
        setLatestSummary(null);
      }
    }

    // If the connection drops, rejoin the current room
    socket.on('connect', handleConnect);
    // The owner kicked this user from a room
    socket.on('room:removed', handleRoomRemoved);

    // disconnect on unmount
    return () => {
      socket.off('connect', handleConnect);
      socket.off('room:removed', handleRoomRemoved);
      socket.disconnect();
    };
  }, [currentUser, currentRoom]);

  function handleChangeRoom(room) {
    setCurrentRoom(room);
    setRoomMembers([]);
    setLatestSummary(null);
  }

  function handleOpenRoomInWorkspace(room) {
    const prevId = currentRoom?.id || currentRoom?.room_id;
    const nextId = room?.id || room?.room_id;

    if (prevId && prevId !== nextId) {
      socket.emit('room:leave', { roomId: prevId });
    }
    if (nextId) {
      socket.emit('room:join', { roomId: nextId });
    }
    handleChangeRoom(room);
    navigate('/');
  }

  function handleRoomCreated(createdRoom) {
    if (!createdRoom) return;
    setRooms((prev) => [createdRoom, ...prev]);
    setCurrentRoom(createdRoom);
    setRoomMembers([]);
    setLatestSummary(null);
  }

  function handleRoomUpdated(updatedRoom) {
    if (!updatedRoom) return;
    const updatedId = updatedRoom.id || updatedRoom.room_id;
    setRooms((prev) =>
      prev.map((r) =>
        (r.id || r.room_id) === updatedId ? { ...r, ...updatedRoom } : r,
      ),
    );
    setCurrentRoom((prev) =>
      prev && (prev.id || prev.room_id) === updatedId
        ? { ...prev, ...updatedRoom }
        : prev,
    );
  }

  function handleRoomDeleted(deleteRoomId) {
    const remaining = rooms.filter((r) => (r.id || r.room_id) !== deleteRoomId);
    setRooms(remaining);

    const currentId = currentRoom?.id || currentRoom?.room_id;
    if (currentId === deleteRoomId) {
      setCurrentRoom(remaining[0] || null);
      setRoomMembers([]);
      setLatestSummary(null);
    }
  }

  async function handleAuthSubmit(e) {
    e.preventDefault();
    setAuthError('');
    setAuthBusy(true);

    try {
      const payload = {
        username: username.trim(),
        password: password,
      };

      if (authMode === 'register') {
        await register(payload);
      } else {
        await login(payload);
      }

      setUsername('');
      setPassword('');
      await loadWorkspace();
    } catch (err) {
      setAuthError(err.message || 'Authentication failed.');
    } finally {
      setAuthBusy(false);
    }
  }

  function handleLogout() {
    logout();
    setCurrentUser(null);
    setRooms([]);
    setCurrentRoom(null);
    setRoomMembers([]);
    setLatestSummary(null);
    setShowAuthModal(true);
  }

  // callback function runs on every mount
  const handleRegisterAppendMessage = useCallback((fn) => {
    setAppendChatMessageFn(() => fn);
  }, []);

  const handleSummaryPosted = useCallback(
    (postedMessage) => {
      if (postedMessage && appendChatMessageFn) {
        appendChatMessageFn(postedMessage);
      }
    },
    [appendChatMessageFn],
  );

  return (
    <Layout
      currentUser={currentUser}
      currentRoom={currentRoom}
      onOpenSettings={() => setShowAuthModal(true)}
    >
      <Routes>
        <Route
          path="/"
          element={
            <div id="mainContainer">
              <Sidebar
                rooms={rooms}
                currentRoom={currentRoom}
                currentUser={currentUser}
                handleChangeRoom={handleChangeRoom}
                onRoomsLoaded={setRooms}
                onRoomCreated={handleRoomCreated}
                onRoomDeleted={handleRoomDeleted}
                onRoomJoined={loadWorkspace}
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
                onMembersLoaded={setRoomMembers}
                onSummaryGenerated={setLatestSummary}
              />
            </div>
          }
        />

        <Route
          path="/rooms"
          element={
            <RoomsPage
              rooms={rooms}
              currentRoom={currentRoom}
              currentUser={currentUser}
              onOpenRoom={handleOpenRoomInWorkspace}
              onRoomCreated={handleRoomCreated}
              onRoomUpdated={handleRoomUpdated}
              onRoomDeleted={handleRoomDeleted}
              onRoomJoined={loadWorkspace}
              onOpenAuth={() => setShowAuthModal(true)}
            />
          }
        />

        <Route
          path="/assistant"
          element={
            <AiAssistantPage
              rooms={rooms}
              currentRoom={currentRoom}
              currentUser={currentUser}
              latestSummary={latestSummary}
              onSummaryGenerated={setLatestSummary}
              onOpenRoom={handleOpenRoomInWorkspace}
              onOpenAuth={() => setShowAuthModal(true)}
            />
          }
        />

        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    <div id="mainContainer">
      <Sidebar
        rooms={rooms}
        currentRoom={currentRoom}
        currentUser={currentUser}
        handleChangeRoom={handleChangeRoom}
        onRoomsLoaded={setRooms}
        onRoomCreated={handleRoomCreated}
        onRoomDeleted={handleRoomDeleted}
        onRoomJoined={loadWorkspace}
        onOpenSettings={() => setShowAuthModal(true)}
      />
      <ChatArea
        currentRoom={currentRoom}
        currentUser={currentUser}
        roomMembers={roomMembers}
        latestSummary={latestSummary}
        onRegisterAppendMessage={handleRegisterAppendMessage}
      />
      <RightPanel
        currentRoom={currentRoom}
        currentUser={currentUser}
        onMembersLoaded={setRoomMembers}
        onSummaryGenerated={setLatestSummary}
        onSummaryPosted={handleSummaryPosted}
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
              <div
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '10px',
                }}
              >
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
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '10px',
                }}
              >
                <input
                  type="text"
                  required
                  value={username}
                  placeholder={
                    authMode === 'login' ? 'Username or email' : 'Username'
                  }
                  onChange={(e) => setUsername(e.target.value)}
                  className="dr-search-box dr-search-input"
                />

                <input
                  type="password"
                  required
                  placeholder="Password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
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
                    setAuthMode(authMode === 'login' ? 'register' : 'login');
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
    </Layout>
  );
}

export default App;