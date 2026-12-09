import { useEffect, useMemo, useState } from 'react';
import {
    createRooms,
    deleteRoom,
    getHealth,
    joinRoomWithInvite,
    leaveRoom,
    updateRoom,
} from './api';

function getRoomId(room) {
    if (!room) return null;
    return room.id || room.room_id || null;
}

/**
 * RoomsPage (/rooms)
 * Room Directory, full CRUD management, invite join, and Gateway /api/health monitor.
 */
export default function RoomsPage({
    rooms = [],
    currentRoom,
    currentUser,
    onOpenRoom,
    onRoomCreated,
    onRoomUpdated,
    onRoomDeleted,
    onRoomJoined,
    onOpenAuth,
}) {
    const [searchQuery, setSearchQuery] = useState('');

    // Create room form state
    const [title, setTitle] = useState('');
    const [description, setDescription] = useState('');
    const [creating, setCreating] = useState(false);

    // Edit room inline state
    const [editingRoomId, setEditingRoomId] = useState(null);
    const [editTitle, setEditTitle] = useState('');
    const [editDescription, setEditDescription] = useState('');
    const [savingEdit, setSavingEdit] = useState(false);

    // Invite join form state
    const [inviteCode, setInviteCode] = useState('');
    const [joining, setJoining] = useState(false);

    // Feedback banners
    const [busyRoomId, setBusyRoomId] = useState(null);
    const [errorMsg, setErrorMsg] = useState('');
    const [successMsg, setSuccessMsg] = useState('');

    // Gateway health status
    const [health, setHealth] = useState(null);
    const [healthLoading, setHealthLoading] = useState(false);
    const [healthError, setHealthError] = useState('');

    async function checkHealth() {
        setHealthLoading(true);
        setHealthError('');
        try {
            const data = await getHealth();
            setHealth(data);
        } catch (err) {
            setHealth(null);
            setHealthError(
                err.status === 503
                    ? 'One or more backend services are currently down (503).'
                    : err.message || 'Could not reach API Gateway health endpoint.',
            );
        } finally {
            setHealthLoading(false);
        }
    }

    useEffect(() => {
        if (!currentUser) return;
        let cancelled = false;

        async function loadHealth() {
            try {
                const data = await getHealth();
                if (!cancelled) {
                    setHealth(data);
                    setHealthError('');
                }
            } catch (err) {
                if (!cancelled) {
                    setHealth(null);
                    setHealthError(
                        err.status === 503
                            ? 'One or more backend services are currently down (503).'
                            : err.message || 'Could not reach API Gateway.',
                    );
                }
            }
        }

        loadHealth();
        return () => {
            cancelled = true;
        };
    }, [currentUser]);

    const filteredRooms = useMemo(() => {
        const q = searchQuery.trim().toLowerCase();
        if (!q) return rooms;
        return rooms.filter((r) => {
            const t = String(r.title || '').toLowerCase();
            const d = String(r.description || '').toLowerCase();
            return t.includes(q) || d.includes(q);
        });
    }, [rooms, searchQuery]);

    async function handleCreateSubmit(e) {
        e.preventDefault();
        setErrorMsg('');
        setSuccessMsg('');

        const cleanTitle = title.trim();
        const cleanDesc = description.trim();

        if (cleanTitle.length < 2 || cleanTitle.length > 80) {
            setErrorMsg('Room title must be between 2 and 80 characters.');
            return;
        }
        if (cleanDesc.length > 255) {
            setErrorMsg('Description must be 255 characters or fewer.');
            return;
        }

        setCreating(true);
        try {
            const created = await createRooms({
                title: cleanTitle,
                description: cleanDesc,
            });
            setTitle('');
            setDescription('');
            if (onRoomCreated && created) onRoomCreated(created);
            setSuccessMsg(`Created room "${cleanTitle}".`);
        } catch (err) {
            setErrorMsg(
                err.status === 502 || err.status === 503
                    ? 'Room service is temporarily unavailable. Please try again later.'
                    : err.message || 'Failed to create room.',
            );
        } finally {
            setCreating(false);
        }
    }

    function startEdit(room) {
        setErrorMsg('');
        setSuccessMsg('');
        setEditingRoomId(getRoomId(room));
        setEditTitle(room.title || '');
        setEditDescription(room.description || '');
    }

    async function handleSaveEdit(e, roomId) {
        e.preventDefault();
        setErrorMsg('');
        setSuccessMsg('');

        const cleanTitle = editTitle.trim();
        const cleanDesc = editDescription.trim();

        if (cleanTitle.length < 2 || cleanTitle.length > 80) {
            setErrorMsg('Room title must be between 2 and 80 characters.');
            return;
        }
        if (cleanDesc.length > 255) {
            setErrorMsg('Description must be 255 characters or fewer.');
            return;
        }

        setSavingEdit(true);
        try {
            const updated = await updateRoom(roomId, {
                title: cleanTitle,
                description: cleanDesc,
            });
            if (onRoomUpdated) {
                onRoomUpdated(
                    updated || { room_id: roomId, title: cleanTitle, description: cleanDesc },
                );
            }
            setEditingRoomId(null);
            setSuccessMsg(`Updated room "${cleanTitle}".`);
        } catch (err) {
            setErrorMsg(
                err.status === 502 || err.status === 503
                    ? 'Room service is temporarily unavailable.'
                    : err.message || 'Failed to update room.',
            );
        } finally {
            setSavingEdit(false);
        }
    }

    async function handleDelete(room) {
        const roomId = getRoomId(room);
        if (!roomId || busyRoomId) return;

        setErrorMsg('');
        setSuccessMsg('');
        setBusyRoomId(roomId);
        try {
            await deleteRoom(roomId);
            if (onRoomDeleted) onRoomDeleted(roomId);
            setSuccessMsg(`Deleted room "${room.title}".`);
        } catch (err) {
            setErrorMsg(err.message || 'Failed to delete room.');
        } finally {
            setBusyRoomId(null);
        }
    }

    async function handleLeave(room) {
        const roomId = getRoomId(room);
        if (!roomId || busyRoomId) return;

        setErrorMsg('');
        setSuccessMsg('');
        setBusyRoomId(roomId);
        try {
            await leaveRoom(roomId);
            if (onRoomDeleted) onRoomDeleted(roomId);
            setSuccessMsg(`Left room "${room.title}".`);
        } catch (err) {
            setErrorMsg(err.message || 'Could not leave room.');
        } finally {
            setBusyRoomId(null);
        }
    }

    async function handleJoinSubmit(e) {
        e.preventDefault();
        setErrorMsg('');
        setSuccessMsg('');

        const code = inviteCode.trim();
        if (!code) {
            setErrorMsg('Please enter an invite code.');
            return;
        }

        setJoining(true);
        try {
            await joinRoomWithInvite(code);
            setInviteCode('');
            if (onRoomJoined) await onRoomJoined();
            setSuccessMsg('Joined room successfully.');
        } catch (err) {
            setErrorMsg(err.message || 'Invalid or expired invite code.');
        } finally {
            setJoining(false);
        }
    }

    const activeRoomId = getRoomId(currentRoom);

    return (
        <main className="dr-page-container">
            <div className="dr-page-header">
                <div>
                    <h1 className="dr-page-title">Room Directory</h1>
                    <p className="dr-page-subtitle">
                        Search, create, edit, join, or remove developer collaboration rooms.
                    </p>
                </div>

                <div className="dr-page-header-controls">
                    <label htmlFor="room-search" className="dr-sr-only">
                        Search rooms
                    </label>
                    <input
                        id="room-search"
                        type="text"
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                        placeholder="Filter rooms by name or topic..."
                        className="dr-input"
                    />
                </div>
            </div>

            {!currentUser && (
                <div className="dr-banner dr-banner-error">
                    <span>Sign in to view and manage your rooms.</span>
                    <button
                        type="button"
                        className="dr-btn-secondary"
                        onClick={onOpenAuth}
                    >
                        Sign in
                    </button>
                </div>
            )}

            {errorMsg && (
                <div role="alert" className="dr-banner dr-banner-error">
                    <span>{errorMsg}</span>
                    <button
                        type="button"
                        className="dr-icon-btn"
                        onClick={() => setErrorMsg('')}
                        aria-label="Dismiss error"
                    >
                        &times;
                    </button>
                </div>
            )}

            {successMsg && (
                <div role="status" className="dr-banner dr-banner-success">
                    <span>{successMsg}</span>
                    <button
                        type="button"
                        className="dr-icon-btn"
                        onClick={() => setSuccessMsg('')}
                        aria-label="Dismiss confirmation"
                    >
                        &times;
                    </button>
                </div>
            )}

            <div className="dr-page-grid">
                {/* Left column: Room list with CRUD actions */}
                <section className="dr-page-main-col">
                    <div className="dr-section-header" style={{ marginBottom: '12px' }}>
                        <span className="dr-section-label">YOUR ROOMS</span>
                        <span className="dr-section-count">
                            {filteredRooms.length} of {rooms.length}
                        </span>
                    </div>

                    {filteredRooms.length === 0 ? (
                        <div className="dr-card dr-empty-card">
                            {rooms.length === 0
                                ? 'No rooms yet. Create a room or join with an invite code.'
                                : 'No results yet matching your filter.'}
                        </div>
                    ) : (
                        <div className="dr-room-cards">
                            {filteredRooms.map((room) => {
                                const roomId = getRoomId(room);
                                const isEditing = editingRoomId === roomId;
                                const isActive = activeRoomId && activeRoomId === roomId;
                                const isOwner =
                                    room.role === 'OWNER' ||
                                    (currentUser &&
                                        String(room.owner_id) ===
                                        String(currentUser.id || currentUser.user_id));

                                return (
                                    <article
                                        key={roomId}
                                        className={`dr-card dr-room-card ${isActive ? 'is-active' : ''}`}
                                    >
                                        {isEditing ? (
                                            <form
                                                onSubmit={(e) => handleSaveEdit(e, roomId)}
                                                className="dr-stack-form"
                                            >
                                                <label
                                                    htmlFor={`edit-title-${roomId}`}
                                                    className="dr-field-label"
                                                >
                                                    Room title
                                                </label>
                                                <input
                                                    id={`edit-title-${roomId}`}
                                                    type="text"
                                                    required
                                                    minLength={2}
                                                    maxLength={80}
                                                    value={editTitle}
                                                    onChange={(e) => setEditTitle(e.target.value)}
                                                    className="dr-input"
                                                />

                                                <label
                                                    htmlFor={`edit-desc-${roomId}`}
                                                    className="dr-field-label"
                                                >
                                                    Description
                                                </label>
                                                <input
                                                    id={`edit-desc-${roomId}`}
                                                    type="text"
                                                    maxLength={255}
                                                    value={editDescription}
                                                    onChange={(e) => setEditDescription(e.target.value)}
                                                    className="dr-input"
                                                />

                                                <div className="dr-btn-row">
                                                    <button
                                                        type="submit"
                                                        className="dr-btn-primary"
                                                        disabled={savingEdit}
                                                    >
                                                        {savingEdit ? 'Saving...' : 'Save changes'}
                                                    </button>
                                                    <button
                                                        type="button"
                                                        className="dr-btn-secondary"
                                                        onClick={() => setEditingRoomId(null)}
                                                    >
                                                        Cancel
                                                    </button>
                                                </div>
                                            </form>
                                        ) : (
                                            <>
                                                <div className="dr-room-card-top">
                                                    <div>
                                                        <div className="dr-card-title">
                                                            &lt;/&gt; {room.title}
                                                        </div>
                                                        <div className="dr-card-meta">
                                                            ROLE: {(room.role || 'MEMBER').toUpperCase()}
                                                            {room.created_at
                                                                ? ` · CREATED ${new Date(room.created_at).toLocaleDateString()}`
                                                                : ''}
                                                        </div>
                                                    </div>
                                                    {isActive && (
                                                        <span className="dr-agent-badge">ACTIVE</span>
                                                    )}
                                                </div>

                                                <p className="dr-message-text">
                                                    {room.description || 'No room description provided.'}
                                                </p>

                                                <div className="dr-btn-row" style={{ marginTop: '14px' }}>
                                                    <button
                                                        type="button"
                                                        className="dr-btn-primary"
                                                        onClick={() => onOpenRoom && onOpenRoom(room)}
                                                    >
                                                        Open chat
                                                    </button>

                                                    {isOwner ? (
                                                        <>
                                                            <button
                                                                type="button"
                                                                className="dr-btn-secondary"
                                                                onClick={() => startEdit(room)}
                                                            >
                                                                Edit
                                                            </button>
                                                            <button
                                                                type="button"
                                                                className="dr-btn-danger"
                                                                disabled={busyRoomId === roomId}
                                                                onClick={() => handleDelete(room)}
                                                            >
                                                                {busyRoomId === roomId ? 'Deleting...' : 'Delete'}
                                                            </button>
                                                        </>
                                                    ) : (
                                                        <button
                                                            type="button"
                                                            className="dr-btn-secondary"
                                                            disabled={busyRoomId === roomId}
                                                            onClick={() => handleLeave(room)}
                                                        >
                                                            {busyRoomId === roomId ? 'Leaving...' : 'Leave'}
                                                        </button>
                                                    )}
                                                </div>
                                            </>
                                        )}
                                    </article>
                                );
                            })}
                        </div>
                    )}
                </section>

                {/* Right column: Create room, Join invite, Service Health */}
                <aside className="dr-page-side-col">
                    <section className="dr-card" style={{ marginTop: 0 }}>
                        <div className="dr-card-title">Create a new room</div>
                        <div className="dr-card-subtitle">
                            Add a dedicated channel for a feature or service
                        </div>
                        <form onSubmit={handleCreateSubmit} className="dr-stack-form">
                            <label htmlFor="create-room-title" className="dr-field-label">
                                Room title *
                            </label>
                            <input
                                id="create-room-title"
                                type="text"
                                required
                                minLength={2}
                                maxLength={80}
                                value={title}
                                onChange={(e) => setTitle(e.target.value)}
                                placeholder="e.g., API Gateway Hardening"
                                className="dr-input"
                                disabled={!currentUser || creating}
                            />

                            <label htmlFor="create-room-desc" className="dr-field-label">
                                Description
                            </label>
                            <textarea
                                id="create-room-desc"
                                rows={2}
                                maxLength={255}
                                value={description}
                                onChange={(e) => setDescription(e.target.value)}
                                placeholder="What is this room focused on?"
                                className="dr-input"
                                disabled={!currentUser || creating}
                            />

                            <button
                                type="submit"
                                className="dr-btn-primary"
                                disabled={!currentUser || creating}
                            >
                                {creating ? 'Creating...' : '+ Create room'}
                            </button>
                        </form>
                    </section>

                    <section className="dr-card">
                        <div className="dr-card-title">Join via invite code</div>
                        <div className="dr-card-subtitle">
                            Enter a code shared by a room owner
                        </div>
                        <form onSubmit={handleJoinSubmit} className="dr-stack-form">
                            <label htmlFor="join-invite-code" className="dr-field-label">
                                Invite code *
                            </label>
                            <input
                                id="join-invite-code"
                                type="text"
                                required
                                value={inviteCode}
                                onChange={(e) => setInviteCode(e.target.value)}
                                placeholder="Paste invite code..."
                                className="dr-input"
                                disabled={!currentUser || joining}
                            />
                            <button
                                type="submit"
                                className="dr-btn-secondary"
                                disabled={!currentUser || joining}
                            >
                                {joining ? 'Joining...' : 'Join room'}
                            </button>
                        </form>
                    </section>

                    <section className="dr-card">
                        <div className="dr-section-header">
                            <div className="dr-card-title">Microservice health</div>
                            <button
                                type="button"
                                className="dr-btn-secondary"
                                onClick={checkHealth}
                                disabled={healthLoading || !currentUser}
                            >
                                {healthLoading ? 'Checking...' : 'Refresh'}
                            </button>
                        </div>
                        <div className="dr-card-subtitle">
                            Live status via API Gateway (/api/health)
                        </div>

                        {healthError && (
                            <div className="dr-inline-error">{healthError}</div>
                        )}

                        {health?.services ? (
                            <ul className="dr-health-list">
                                <li className="dr-health-row">
                                    <span>api-gateway</span>
                                    <span className="dr-status-pill is-up">{health.gateway}</span>
                                </li>
                                {Object.entries(health.services).map(([svc, status]) => (
                                    <li key={svc} className="dr-health-row">
                                        <span>{svc}-service</span>
                                        <span
                                            className={`dr-status-pill ${status === 'up' ? 'is-up' : 'is-down'}`}
                                        >
                                            {status}
                                        </span>
                                    </li>
                                ))}
                            </ul>
                        ) : (
                            !healthLoading &&
                            !healthError && (
                                <div className="dr-member-role">
                                    Sign in and click Refresh to inspect service health.
                                </div>
                            )
                        )}
                    </section>
                </aside>
            </div>
        </main>
    );
}