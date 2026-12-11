# devrooms

Real-time developer collaboration app built with React, Vite, Socket.IO, Express microservices, PostgreSQL, and Groq AI room summaries.

**Group Name:** Velocity Labs
**Group Number:** 12
**Team Members:** Inder Grewal, Vin Ong

**Demo Video:** ``
**Presentation Slides:** ``

### Problem & Target Users
Software engineering teams and student developer groups frequently lose architectural decisions, technical definitions, and action items inside noisy, single-stream chat apps. **DevRooms** gives developer teams dedicated, topic-focused collaboration rooms with real-time messaging, invite-based access control, an integrated Wikipedia tech glossary, and **DevAgent**—an agentic AI assistant that summarizes room discussions and grounds technical terms using internal microservice tools.

## Prerequisites

- Node.js 24 or newer
- PostgreSQL (Download: https://www.postgresql.org/download/?lang=en)
- (For Mac and Linux we recommend downloading and running the official PostgreSQL app. Provided Link: https://www.postgresql.org/download/?lang=en )

## DB setup

    1) Run psql on Terminal/Shell to open postgres command line
    2) Run: `CREATE DATABASE devrooms`;
        `CREATE USER db_user WITH ENCRYPTED PASSWORD 'your_secure_password';` (use this username and password in .env)
        `GRANT ALL PRIVILEGES ON DATABASE devrooms TO db_user;`
    3) Configure `.env` in the backend directory (based on `.env.example`)

## Running React Frontend

    - CD into frontend directory: `cd frontend`
    - `npm install`
    - RUN the client:  `npm run dev`
    - Open `http://localhost:5173/` in a browser

## Running Express Backend

    - CD into backend directory: `cd backend`
    - Run `npm install` for dependencies
    - Create .env and used .env.example to fill in required variables
    - Seed DB: 'npm run seed'
    - RUN the server: `npm start`

## Quick Start (Recommended)

From the project root (`devrooms/`):

1. Install all dependencies across the frontend and backend services:
```bash
npm run install-all
```
2. Create and seed the databases:
```bash
npm run seed
```
3. Start all backend services, the API gateway, and the React frontend together:
```bash
npm start
```
4. Open `http://localhost:5173/` in your browser.

## Running Frontend and Backend Separately

**React Frontend**
- `cd frontend`
- `npm install`
- `npm run dev`
- Open `http://localhost:5173/`

**Express Backend**
-  `cd backend services`
- `npm install`
- `npm run seed`
- `npm run start:backend`

## Features
- **User Authentication:** Register, sign in, sign out, and view user profiles using JWT authentication through the API Gateway.
- **Room Management (CRUD):** Create, view, filter, edit, and delete developer collaboration rooms from the Rooms page or workspace sidebar.
- **Real-Time Chat & Presence:** Send, edit, and delete messages in real time over Socket.IO with online member status and PostgreSQL message history.
- **Room Invites & Members:** Generate single-use invite codes, join rooms with a code, view room members, leave rooms, or remove members as the room owner.
- **Room Context Search:** Search loaded room messages by keyword or sender and filter active room members in the right panel.
- **DevAgent AI Room Summaries:** Generate structured room summaries with key points, Wikipedia tech definitions, and a tools-used trace via Groq tool calling (with `AI_MODE=mock` support and saved summary notes).
- **Tech Term Glossary:** Look up concise definitions and Wikipedia links for technical terms through the `wiki-service`.
- **Microservices & Health Monitoring:** API Gateway routing to four independent services (`user-service`, `room-service`, `ai-service`, `wiki-service`) with `x-api-key` protection, a live `/api/health` monitor, graceful degradation when a service is down, and Swagger UI docs at `/docs`.

## Services, Ports & API Docs

| Service | URL | Swagger Docs |
| --- | --- | --- |
| React Frontend | `http://localhost:5173` | N/A |
| API Gateway | `http://localhost:3000` | `http://localhost:3000/docs` |
| User Service | `http://localhost:4001` | `http://localhost:4001/docs` |
| Room Service | `http://localhost:4002` | `http://localhost:4002/docs` |
| AI Service | `http://localhost:4003` | `http://localhost:4003/docs` |
| Wiki Service | `http://localhost:4004` | `http://localhost:4004/docs` |

- Check service health at `http://localhost:3000/api/health`.
- Validate all OpenAPI specs from the project root with `npm run lint:api`.

