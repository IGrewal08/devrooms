# devrooms

**GitHub Link:** https://github.com/IGrewal08/devrooms

Real-time developer collaboration app built with React, Vite, Socket.IO, Express microservices, PostgreSQL, and Groq AI room summaries.

### Overview

**Group Name:** Velocity Labs
**Group Number:** 12
**Team Members:** Inder Grewal, Vin Ong
![logo](frontend/public/image.png)

### Problem & Target Users

Software engineering teams and student developer groups frequently lose architectural decisions, technical definitions, and action items inside noisy, single-stream chat apps. **DevRooms** gives developer teams dedicated, topic-focused collaboration rooms with real-time messaging, invite-based access control, an integrated Wikipedia tech glossary, and **DevAgent**—an agentic AI assistant that summarizes room discussions and grounds technical terms using internal microservice tools.

**Demo Video:** [Watch Demo Video](docs/velocitylabs_demo.mp4)
(The demo video is in docs/velocitylabs_demo.mp4)
**Presentation Slides:** [View presentation](docs/VelocityLabs_slides.pptx)

**Features:**
| Feature | Priority | Status |
| :--- | :---: | :---: |
| AI summaries | Core | Implemented |
| AI generated mermaid diagrams | Core | Deferred |
| Socket.io room creation | Core | Implemented |
| Set user roles | Optional | Partially Implemented |

### Architecture

**Service Catalog:**
| Name | Port | Responsibility | Data | Services | Owner |
| :--- | :---: | :---: | :---: | :---: | :---: |
| api-gateway | 3000 | connect & forward req to services | none | User-service, Room-Service, AI-service, Wiki-Service | Inder |
| user-service | 4001 | manage users after valid auth | user data | none | Vin |
| room-service | 4002 | manage rooms (including a rooms member & messages) | rooms table, messages, invites, and members | User-service | Inder |
| ai-service | 4003 | service to access Agentic AI with groq | summaries table, process logs on error | User-service, Room-Service, Wiki-Service | Vin |
| wiki-service | 4004 | calls Wikipedia API with terms | none | AI-service | Vin |

**Final Architecture Diagrams:**
**Microservices architecture:** ![microservices](docs/diagrams/devrooms_architecture.svg)
**AI agent sequence diagram:** ![sequence](docs/diagrams/devrooms_ai_sequence.svg)

### Data

#### User-service

- **DB:** PostgreSQL
- **Justification:** For strict data integrity and storing & validating UUIDs.

* **users table:**
  | Field | Type | Description |
  | :----------- | :-------- | :------------------------------ |
  | `id` | UUID (PK) | Unique identifier for the user |
  | `username` | VARCHAR | name of the user must be unique |
  | `password` | VARCHAR | password for the users account |
  | `created_at` | TIMESTAMP | Account creation timestamp |

#### Room-service

- **DB:** PostgreSQL
- **Justification:** Multiple table relations which frequent database access (indexing included).

* **rooms table:**
  | Field | Type | Description |
  | :----------- | :-------- | :------------------------------ |
  | `id` | UUID (PK) | Unique identifier for this room |
  | `owner_id` | UUID | UUID of the owner that created this room |
  | `title` | VARCHAR | a title for this room |
  | `description` | VARCHAR | description about this room |
  | `created_at` | TIMESTAMP | Account creation timestamp |
  | `updated_at` | TIMESTAMP | Account update timestamp |

* **room_users table:**
  | Field | Type | Description |
  | :----------- | :-------- | :------------------------------ |
  | `room_id` | UUID (PK) | Unique identifier for this room |
  | `user_d` | UUID (PK) | UUID of the member in this room |
  | `role` | ENUM ('Owner', 'Member') | Role this member has in this room |
  | `joined_at` | TIMESTAMP | Time at which this member joined the room |

* **messages table:**
  | Field | Type | Description |
  | :----------- | :-------- | :------------------------------ |
  | `id` | UUID (PK) | Unique identifier for the message |
  | `room_id` | UUID | UUID of the room in which the message was created in |
  | `poster_id` | UUID | UUID of the message poster |
  | `message` | VARCHAR | The text message itself |
  | `client_message_id` | VARCHAR | Ddditional id to mark AI gen content |
  | `created_at` | TIMESTAMP | Message created timestamp |

* **invites table:**
  | Field | Type | Description |
  | :----------- | :-------- | :------------------------------ |
  | `id` | UUID (PK) | Unique identifier for the invite |
  | `room_id` | UUID | UUID of the room the invite is created for |
  | `code` | VARCHAR | Code generated via invite to let other user access |
  | `created_by` | UUID | Owner who created the invite |
  | `created_at` | TIMESTAMP | Invite creation timestamp |
  | `expires_at` | TIMESTAMP | Invite expiration timestamp |

#### Ai-service

- **DB:** PostgreSQL
- **Justification:** Consistent data storage to room-service where Ai-service and Room-service must communicate often.

* **summaries table:**
  | Field | Type | Description |
  | :------------ | :-------- | :--------------------------------------- |
  | `id` | UUID (PK) | Unique identifier for the summary |
  | `room_id` | UUID | UUID of the room in which this summary was created in |
  | `created_by` | UUID | UUID of the user who initiated the summary |
  | `from_message_id` | UUID | First message from the bond |
  | `to_message_id` | UUID | Last message on the bond |
  | `content` | TEXT | The summary + output from the AI |
  | `status` | ENUM ('PENDING', 'RUNNING', etc) | Current status of the summary |
  | `ai_model_used` | VARCHAR | AI model which was used for summary |
  | `generated_at` | TIMESTAMP | AI summary generated at timestamp |
  | `created_at` | TIMESTAMP | Request created at timestamp |

* **process_logs:**
  | Field | Type | Description |
  | :----------- | :-------- | :------------------------------ |
  | `id` | UUID (PK) | Unique identifier for the log |
  | `process_type` | ENUM ('AI_SUMMARY', WEBSOCKET', etc) | Type of process that was logged |
  | `status` | ENUM ('PENDING', 'RUNNING', etc | Status of the process log |
  | `room_id` | UUID | UUID of the room the process was logged for |
  | `user_id` | UUID | UUID of the user that created the log |
  | `summary_id` | UUID | Summary associated with this log |
  | `started_at` | TIMESTAMP | Time where the log started to record |
  | `completed_at` | TIMESTAMP | TIme when the log stops recording |
  | `error_message` | TEXT | Any additional information or error message associated with log |

### API

### Services, Ports & API Docs

| Service        | URL                     | Swagger Docs                 |
| -------------- | ----------------------- | ---------------------------- |
| React Frontend | `http://localhost:5173` | N/A                          |
| API Gateway    | `http://localhost:3000` | `http://localhost:3000/docs` |
| User Service   | `http://localhost:4001` | `http://localhost:4001/docs` |
| Room Service   | `http://localhost:4002` | `http://localhost:4002/docs` |
| AI Service     | `http://localhost:4003` | `http://localhost:4003/docs` |
| Wiki Service   | `http://localhost:4004` | `http://localhost:4004/docs` |

- Check service health at `http://localhost:3000/api/health`.
- Validate all OpenAPI specs from the project root with `npm run lint:api`. (Result: Woohoo! Your API descriptions are valid. 🎉 You have 10 warnings.)

| Method   | Path                                 | Service                       | Purpose                                                                                                                             |
| -------- | ------------------------------------ | ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `GET`    | `/api/health`                        | `api-gateway`                 | Returns the API gateway's health status along with the `up`/`down` status of all downstream services.                               |
| `GET`    | `/api/auth/me`                       | `user-service`                | Gets the current user via the gateway to verify whether the user is authenticated.                                                  |
| `POST`   | `/api/auth/register`                 | `user-service`                | Registers a new user account and forwards the request to `user-service` for JWT authentication.                                     |
| `POST`   | `/api/auth/login`                    | `user-service`                | Logs in an existing user and forwards credentials to `user-service` for JWT authentication.                                         |
| `GET`    | `/api/users/me`                      | `user-service`                | Fetches the authenticated user's profile data for the frontend.                                                                     |
| `GET`    | `/api/rooms`                         | `room-service`                | Lists all chat rooms accessible to the current user.                                                                                |
| `GET`    | `/api/rooms/:id`                     | `room-service`                | Retrieves details for a specific room by ID.                                                                                        |
| `POST`   | `/api/rooms`                         | `room-service`                | Creates a new chat room for the current user.                                                                                       |
| `PATCH`  | `/api/rooms/:id`                     | `room-service`                | Updates details of an existing room by ID.                                                                                          |
| `DELETE` | `/api/rooms/:id`                     | `room-service` / `ai-service` | Deletes a room, removes connected sockets from the room, emits `room:deleted`, and triggers internal AI data cleanup for that room. |
| `GET`    | `/api/rooms/:id/members`             | `room-service`                | Lists all members of a specific room.                                                                                               |
| `DELETE` | `/api/rooms/:id/members/me`          | `room-service`                | Removes the current user from a room, disconnects their socket from the room, and emits `room:member:left`.                         |
| `DELETE` | `/api/rooms/:id/members/:memberId`   | `room-service`                | Removes a specific member from a room, disconnects their socket from the room, and emits `room:removed`.                            |
| `GET`    | `/api/rooms/:id/messages`            | `room-service`                | Retrieves messages for a room, forwarding any query string parameters (e.g., pagination/filters).                                   |
| `POST`   | `/api/rooms/:id/messages`            | `room-service`                | Saves a new message in a room and broadcasts it to connected clients via Socket.IO.                                                 |
| `PATCH`  | `/api/rooms/:id/messages/:messageId` | `room-service`                | Updates an existing message in a room and broadcasts `chat:message:updated` to the room.                                            |
| `DELETE` | `/api/rooms/:id/messages/:messageId` | `room-service`                | Deletes a message from a room and broadcasts `chat:message:deleted` to the room.                                                    |
| `POST`   | `/api/rooms/:id/invites`             | `room-service`                | Creates an invite for a specific room.                                                                                              |
| `POST`   | `/api/invites/join`                  | `room-service`                | Joins a room using an invite payload.                                                                                               |
| `GET`    | `/api/wiki/summary/:term`            | `wiki-service`                | Fetches a Wikipedia summary for the given search term.                                                                              |
| `GET`    | `/api/rooms/:id/summary`             | `ai-service`                  | Retrieves the existing AI summary for a specific room.                                                                              |
| `POST`   | `/api/rooms/:id/summary`             | `ai-service`                  | Generates a new AI summary for a room and broadcasts the resulting AI message (`chat:message`) to the room.                         |

## AI Agent

| Tool Name             |                                                         Purpose                                                          |                                    Arguments                                    | Target Service                                                           |
| :-------------------- | :----------------------------------------------------------------------------------------------------------------------: | :-----------------------------------------------------------------------------: | ------------------------------------------------------------------------ |
| get_room_messages     | Fetches recent messages in a room (returned newest-first by room-service and ordered chronologically for summarization). | roomId (string, required), limit (number, optional, default 50, clamped 1..100) | room-service (GET /internal/rooms/:id/messages?limit=... with x-api-key) |
| lookup_wikipedia_term |              Retrieves a short definition and reference link for a technical term, framework, or protocol.               |                             term (string, required)                             | wiki-service (GET /wiki/summary/:term with x-api-key)                    |

### Output Schema:

{
"roomId": "string",
"roomName": "string",
"dateLabel": "string",
"title": "Room summary",
"summary": "string",
"points": [
{
"label": "string",
"text": "string"
}
],
"definitions": [
{
"term": "string",
"definition": "string",
"url": "string | null"
}
],
"toolsUsed": [
"string"
],
"aiGenerated": true,
"footerNote": "string",
"postedMessage": {
"id": "string",
"room_id": "string",
"poster_id": "string",
"body": "string",
"created_at": "string"
}
}

### Sample Tool Trace

[
"get_room_messages",
"lookup_wikipedia_term",
"lookup_wikipedia_term"
]

## Setup and Run

### Prerequisites

- Node.js 24 or newer
- PostgreSQL (Download: https://www.postgresql.org/download/?lang=en)
- (For Mac and Linux we recommend downloading and running the official PostgreSQL app. Provided Link: https://www.postgresql.org/download/?lang=en )

### DB setup

    1) Run psql on Terminal/Shell to open postgres command line
    2) Run: `CREATE DATABASE devrooms`;
        `CREATE USER db_user WITH ENCRYPTED PASSWORD 'your_secure_password';` (use this username and password in .env)
        `GRANT ALL PRIVILEGES ON DATABASE devrooms TO db_user;`
    3) Configure `.env` in the backend directory (based on `.env.example`)

### Running React Frontend

    - CD into frontend directory: `cd frontend`
    - `npm install`
    - RUN the client:  `npm run dev`
    - Open `http://localhost:5173/` in a browser

### Running Express Backend

    - CD into backend directory: `cd backend`
    - Run `npm install` for dependencies
    - Create .env and used .env.example to fill in required variables
    - Seed DB: 'npm run seed'
    - RUN the server: `npm start`

### Quick Start (Recommended)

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

### Running Frontend and Backend Separately

**React Frontend**

- `cd frontend`
- `npm install`
- `npm run dev`
- Open `http://localhost:5173/`

**Express Backend**

- `cd backend services`
- `npm install`
- `npm run start:backend`

### .env.example

- Only one is required in backend/ that works for all services, use the format below
- **SHARED**

  DB_USER=
  DB_HOST= # use localhost

- **Check: Service ports & databases for DB_NAME (per service)**

  DB_PASSWORD=
  DB_PORT= # recommend using 5432 (postgres default)
  JWT_SECRET= # jwt for signin and auth
  SERVICE_API_KEY= # For internal requests validation only
  CLIENT_ORIGIN= # recommend using http://localhost:5173 for Vite + React frontend
  GROQ_MODEL= # recommend using qwen/qwen3.8-27b (check for availability)
  GROQ_API_KEY=
  AI_MODE= # use 'mock' for mock mode use 'ai' for groq
  AI_MOCK= # set to 'false' for GROQ requests, and 'true' for mock mode

- **Service ports & databases**

  GATEWAY_PORT= # recommend using 3000 for express server
  USER_SERVICE_URL= # recommend http://localhost:4001
  ROOM_SERVICE_URL= # recommend http://localhost:4002
  AI_SERVICE_URL= # recommend http://localhost:4003
  WIKI_SERVICE_URL= # recommend http://localhost:4004
  USER_SERVICE_PORT= # recommend 4001
  ROOM_SERVICE_PORT= # recommend 4002
  AI_SERVICE_PORT= # recommend 4003
  WIKI_SERVICE_PORT= # recommend 4004
  USER_DB_NAME=
  ROOM_DB_NAME=
  AI_DB_NAME=

## Features

- **User Authentication:** Register, sign in, sign out, and view user profiles using JWT authentication through the API Gateway.
- **Room Management (CRUD):** Create, view, filter, edit, and delete developer collaboration rooms from the Rooms page or workspace sidebar.
- **Real-Time Chat & Presence:** Send, edit, and delete messages in real time over Socket.IO with online member status and PostgreSQL message history.
- **Room Invites & Members:** Generate single-use invite codes, join rooms with a code, view room members, leave rooms, or remove members as the room owner.
- **Room Context Search:** Search loaded room messages by keyword or sender and filter active room members in the right panel.
- **DevAgent AI Room Summaries:** Generate structured room summaries with key points, Wikipedia tech definitions, and a tools-used trace via Groq tool calling (with `AI_MODE=mock` support and saved summary notes).
- **Tech Term Glossary:** Look up concise definitions and Wikipedia links for technical terms through the `wiki-service`.
- **Microservices & Health Monitoring:** API Gateway routing to four independent services (`user-service`, `room-service`, `ai-service`, `wiki-service`) with `x-api-key` protection, a live `/api/health` monitor, graceful degradation when a service is down, and Swagger UI docs at `/docs`.

### Testing

#### Test 1: Auth Login (Create/Read Session via Gateway)

request: POST /api/auth/login on gateway (http://localhost:3000/docs) with JSON body {"username": "test_user_one", "password": "<your_password>"}
expected: Status 200 with JSON containing token and user (id, username).
actual: Status 200 (with token)
{
"message": "Login successful.",
"user": {
"id": "05e3b3ee-a0bc-4ef9-a28f-928e1f14f64a",
"username": "user",
"created_at": "2026-12-12T20:49:24.705Z"
},
"token": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIwNWUzYjNlZS1hMGJjLTRlZjktYTI4Zi05MjhlMWYxNGY2NGEiLCJpZCI6IjA1ZTNiM2VlLWEwYmMtNGVmOS1hMjhmLTkyOGUxZjE0ZjY0YSIsInVzZXJuYW1lIjoidXNlciIsInJvbGUiOiJtZW1iZXIiLCJpYXQiOjE3OTcwNjAwMDgsImV4cCI6MTc5NzE0NjQwOH0.TAI1zabLdybi08uMs45X1eD74rzgH6NldLufMjfy8N4"
}
passed: PASSED

#### Test 2: Create Room (CRUD - Create via Gateway)

request: POST /api/rooms on gateway with Bearer JWT token and JSON body {"title": "Swagger Test Room", "description": "Temporary room for rubric check"}
expected: Status 201 with JSON containing room_id, title: "Swagger Test Room", and description.
actual: Status 201
{
"room_id": "99b390ee-b25e-4f75-9a8f-88db61e4bf4d",
"owner_id": "05e3b3ee-a0bc-4ef9-a28f-928e1f14f64a",
"title": "Swagger Test Room",
"description": "Temporary room for rubric check",
"created_at": "2026-12-12T20:51:11.274Z"
}

passed: PASSED

#### Test 3: Read Rooms (CRUD - Read via Gateway)

request: GET /api/rooms on gateway with Bearer JWT token
expected: Status 200 with JSON array containing the created room (Swagger Test Room).
actual: Status 200
[
{
"room_id": "99b390ee-b25e-4f75-9a8f-88db61e4bf4d",
"title": "Swagger Test Room",
"description": "Temporary room for rubric check",
"owner_id": "05e3b3ee-a0bc-4ef9-a28f-928e1f14f64a",
"created_at": "2026-12-12T20:51:11.274Z",
"role": "OWNER"
}
]
passed: PASSED

#### Test 4: Update Room (CRUD - Update via Gateway)

request: PATCH /api/rooms/{roomId} on gateway with Bearer JWT token and JSON body {"title": "Swagger Test Room Updated"}
expected: Status 200 with updated room JSON (title: "Swagger Test Room Updated").
actual: Status 200
{
"room_id": "99b390ee-b25e-4f75-9a8f-88db61e4bf4d",
"owner_id": "05e3b3ee-a0bc-4ef9-a28f-928e1f14f64a",
"title": "Swagger Test Room Updated",
"description": "Updated room description.",
"created_at": "2026-12-12T20:51:11.274Z"
}
passed: PASSED

#### Test 5: Delete Room (CRUD - Delete via Gateway)

request: DELETE /api/rooms/{roomId} on gateway with Bearer JWT token
expected: Status 204 with an empty response body.
actual: Status 204 (No Body)
passed: PASSED

#### Test 6: Invalid Input / Validation Error (400 via Gateway)

request: POST /api/rooms on gateway with Bearer JWT token and JSON body {"title": ""} (empty title)
expected: Status 400 with JSON error shape {"error": "..."}.
actual:
passed:

#### Test 7: Direct Service Call Missing x-api-key (401 Direct to Service)

request: GET http://localhost:4002/rooms directly on room-service (bypassing gateway) with header x-user-id: <valid_user_uuid> and no x-api-key header
expected: Status 401 with JSON error shape {"error": "..."}.
actual: Status 401
{
"error": "Title is a required field."
}
passed: PASSED

#### Test 8: Missing Resource Not Found (404 via Gateway)

request: PATCH /api/rooms/{yourRoomId}/messages/00000000-0000-0000-0000-000000000000 on gateway with Bearer JWT token and JSON body {"body": "Updated text"} (where {yourRoomId} is a room you are a member of)
expected: Status 404 with JSON error shape {"error": "Message not found."}.
actual: Status 404
{
"error": "Message not found."
}
passed: PASSED

### Team

#### AI ASSISTANCE

- Google gemini:
  Used to help summarize documentation for Groq, Socket.IO and React Components, All code from the suggest was linked to actual documentation on maintainers websites/GitHub
- Google gemini:
  Used for checking for any syntax errors, all code was ran and independently tested after checking for potential syntax errors.
- Google gemini:
  UUID validation, used to check UUID validation for most IDs, suggested code was the format which was tested by using valid UUID from the Postgres database.

#### FINAL SPRINT REVIEW

- Scrum Master: Vin Ong, Team Leader: Inder Grewal
- Team Status: On Track (All Services are up and running)

- Check-in Requested: No

- Sprint Goals: Do intensive bug testing, add any additional comments and adding required testing from the rubric. Ensure all services are running and AI Agent generates summaries.

- Service Map and Status

| Name         | Port | Owner | Status (in progress / working / documented) |
| :----------- | :--: | :---: | ------------------------------------------- |
| api-gateway  | 3000 | Inder | Documented                                  |
| user-service | 4001 |  Vin  | Documented                                  |
| room-service | 4002 | Inder | Documented                                  |
| ai-service   | 4003 |  Vin  | Documented                                  |
| wiki-service | 4004 |  Vin  | Documented                                  |

- Summary of Progress
  In Sprint 3, the team completed Groq Agentic AI tooling with Wiki-pedia API using the services that was established by sprint report 2. All core features are working and debugging has fixed potential race conditions between the websocket connection and client browser response. Majority of the sprint was focused on documentation of the Diagrams, Powerpoint presentation and the final project video.

- Backlog status
  Completed: lint:api, React Router views for pages, Document 8+ required API/resilience tests, AI agent sequence diagrams, fresh-install test

- Added or Changed:
  none

- Who Did What
  Inder Grewal - Built Ai agent sequence and architecture diagrams, created powerpoint presentation, worked on final README document, edited the final video
  Vin Ong - Build React Router views for rooms and ai services setup lint:api and remaining openapi routes, testes fresh-install

- Feature Check
  Full CRUD through the gateway: Yes
  Service-to-service call: Yes (`ai-service` -> `room-service` & `wiki-service`;
  `api-gateway` -> all 4 microservices)
  External API integrated: Yes (Wikipedia REST & OpenSearch API via `wiki-
service`)
  AI tool calling (2 tools calling your services): Yes (`get_room_messages` ->
  `room-service`, `lookup_wikipedia_term` -> `wiki-service`)
  AI structured JSON output shown in React: Yes (`RoomSummaryCard.jsx` renders
  points, Wikipedia definitions, AI badge, and `toolsUsed` trace)
  AI_MODE=mock working: Yes
  Gateway openapi.yaml started: Yes (complete gateway + all 4 microservices
  documented with Swagger UI at `/docs`)

- Challenges and Future Work
  Groq free-tier rate limits during rapid testing: mitigated by defaulting
  development to `AI_MODE=mock` and returning `429`/`503` errors when Groq is
  unavailable.
  Race conditions between websocket and displaying incorrect data.
  General communication issues due to tight deadline and end of quarter workload.
  For future: Implement mermaid diagrams, dockerize the application per service, Update UI for web asscessiablity, add feature to let a user use their local AI model instead of GROQ
