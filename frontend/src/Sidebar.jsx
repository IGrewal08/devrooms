import { useState, useEffect } from 'react';
import UserProfileFooter from './UserProfileFooter';
import {
  createRooms,
  deleteRoom,
  getRooms,
  joinRoomWithInvite,
} from './api.js';
import { socket } from './socket.js';

const API_URL = import.meta.env.VITE_GATEWAY_URL || 'http://localhost:3000';

function getRoomId(room) {
  if (!room) return null;
  return room.id || room.room_id || null;
}

/**
 * Sidebar (Left Column)
 * Displays the DevRooms brand header, workspace card, active rooms list,
 * inline room creation form, invite-code join action, project section, and user profile footer.
 */
export default function Sidebar({
  rooms = [],
  currentRoom,
  currentUser,
  handleChangeRoom,
  onRoomsLoaded,
  onRoomCreated,
  onRoomDeleted,
  onRoomJoined,
  onOpenSettings,
}) {
  const [projects] = useState([]);
  const [newRoomName, setNewRoomName] = useState('');
  const [busyCreate, setBusyCreate] = useState(false);
  const [deletingId, setDeletingId] = useState(null);

  useEffect(() => {
    if (!currentUser) return;

    let active = true;

    async function loadSidebarRooms() {
      try {
        const list = await getRooms();
        if (!active) return;
        const roomArray = Array.isArray(list) ? list : [];
        if (onRoomsLoaded) {
          onRoomsLoaded(roomArray);
        }
      } catch (err) {
        console.error('Failed to fetch rooms in sidebar: ', err);
      }
    }

    loadSidebarRooms();

    return () => {
      active = false;
    };
  }, [currentUser, onRoomsLoaded]);

  // Create a new room via POST /api/rooms and append it to the sidebar list
  async function handleCreateRooms(e) {
    e.preventDefault();
    const trimmedTitle = newRoomName.trim();
    if (!trimmedTitle || busyCreate) return;

    setBusyCreate(true);
    try {
      const created = await createRooms({
        title: trimmedTitle,
        description: 'Room created from sidebar',
      });
      setNewRoomName('');
      if (onRoomCreated && created) {
        onRoomCreated(created);
      }
    } catch (err) {
      console.error('Error creating room: ', err);
      window.alert(`Could not create room: ${err.message}`);
    } finally {
      setBusyCreate(false);
    }
  }

  async function handleDeleteRoom(e, room) {
    e.stopPropagation();
    const roomId = getRoomId(room);
    if (!roomId || deletingId) return;

    setDeletingId(roomId);
    try {
      await deleteRoom(roomId);
      if (onRoomDeleted) {
        onRoomDeleted(roomId);
      }
    } catch (err) {
      console.error('Error deleting room:', err);
      window.alert(`Could not delete room: ${err.message}`);
    } finally {
      setDeletingId(null);
    }
  }

  // Ensure user emits a leave when joining a new room
  function selectRoom(room) {
    const prevId = getRoomId(currentRoom);
    const nextId = getRoomId(room);

    if (prevId && prevId !== nextId) {
      socket.emit('room:leave', { roomId: prevId });
    }
    if (nextId) {
      socket.emit('room:join', { roomId: nextId }, (res) => {
        if (res && !res.ok) {
          window.alert(res.error || 'Unable to join room');
        }
      });
    }
    handleChangeRoom(room);
  }

  async function handleJoinInvite() {
    const code = window.prompt('Enter room invite code:');
    if (!code || !code.trim()) return;

    try {
      await joinRoomWithInvite(code.trim());
      if (onRoomJoined) {
        await onRoomJoined();
      }
    } catch (err) {
      console.error('Failed to join room:', err);
      window.alert(`Could not join room: ${err.message}`);
    }
  }

  const footerUser = currentUser
    ? { username: currentUser.username || 'Guest', status: 'Online' }
    : { username: 'Guest', status: 'Offline' };

  const activeRoomId = getRoomId(currentRoom);

  return (
    <aside
      id="panel"
      className="dr-sidebar"
    >
      {/* Brand header matching Figma: DevRooms BETA */}
      <div
        id="title"
        className="dr-brand-header"
      >
        <div className="dr-brand-logo">D</div>
        <h1 className="dr-brand-title">DevRooms</h1>
        <span className="dr-beta-badge">BETA</span>
      </div>

      <div id="sidebarMain">
        {/* Workspace selector card */}
        <div className="section dr-workspace-card">
          <div className="dr-workspace-icon">O</div>
          <div className="dr-workspace-meta">
            <div className="dr-workspace-name">Orbit workspace</div>
            <div className="dr-workspace-sub">Team workspace</div>
          </div>
        </div>

        {/* Active Rooms list */}
        <div className="section dr-sidebar-section">
          <div className="dr-section-header">
            <span className="dr-section-label">ACTIVE ROOMS</span>
            <span className="dr-section-count">{rooms.length}</span>
          </div>

          <ul id="roomList">
            {rooms.map((room, index) => {
              const roomId = getRoomId(room) || index;
              const isActive =
                activeRoomId !== null && getRoomId(room) === activeRoomId;

              return (
                <li
                  onClick={() => selectRoom(room)}
                  key={roomId}
                  className={`roomItem ${isActive ? 'dr-room-active' : ''}`}
                >
                  <span className="dr-room-icon">&lt;/&gt;</span>
                  <div className="dr-room-text">
                    <div className="dr-room-name">{room.title || room}</div>
                    <div className="dr-room-desc">
                      {room.description || 'Room chat'}
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={deletingId === getRoomId(room)}
                    onClick={(e) => handleDeleteRoom(e, room)}
                    title="Delete room"
                  >
                    {deletingId === getRoomId(room) ? '...' : 'Delete'}
                  </button>
                </li>
              );
            })}
          </ul>

          {/* Inline "New room name... +" form preserving handleCreateRooms */}
          <form
            onSubmit={handleCreateRooms}
            className="dr-new-room-form"
          >
            <input
              type="text"
              value={newRoomName}
              onChange={(e) => setNewRoomName(e.target.value)}
              placeholder="New room name..."
              className="dr-new-room-input"
            />
            <button
              type="submit"
              disabled={busyCreate}
              className="dr-new-room-btn"
              title="Create new room"
            >
              {busyCreate ? '...' : '+'}
            </button>
          </form>

          <button
            type="button"
            className="dr-invite-btn"
            onClick={handleJoinInvite}
          >
            + Join with invite code
          </button>
        </div>

        {/* Project / Shared artifacts section */}
        <div className="section dr-sidebar-section">
          <div className="dr-section-header">
            <span className="dr-section-label">PROJECT</span>
          </div>
          <ul className="dr-project-list">
            {projects.length > 0 ? (
              projects.map((project, index) => (
                <li
                  key={index}
                  className="dr-project-item"
                >
                  {project.name ? project.name : 'No Projects Were Found.'}
                </li>
              ))
            ) : (
              <li className="dr-project-item">
                <span>Shared artifacts</span>
                <span className="dr-section-count">0</span>
              </li>
            )}
          </ul>
        </div>
      </div>
      {/* Bottom tagline and authenticated user status bar */}
      <UserProfileFooter
        user={footerUser}
        onOpenSettings={onOpenSettings}
      />
    </aside>
  );
}
