# 🚀 DevPulse — AI-Powered Developer Collaboration & API Monitoring Platform

> A real-time developer workspace combining Kanban project management, GitHub integration, API health monitoring, team collaboration, and a RAG-powered LangGraph.js AI software engineering assistant.

## ✨ Key Features

- 🔐 **Authentication & RBAC** — Dual-token JWT auth with HTTP-only cookies, refresh token rotation, Argon2id password hashing, GitHub OAuth (with `state` CSRF validation and AES-256-GCM token encryption), and server-side workspace/project RBAC.
- 🤖 **DevPulse AI Assistant (`/ai`)** — Repository-aware engineering assistant powered by **Google Gemini**, **LangGraph.js**, **Gemini Embeddings**, and **ChromaDB**:
  - **Repository Indexing & RAG**: Fetches repository trees via GitHub API, filters out `.env*`, private keys, `node_modules`, lockfiles, and binaries, chunks code along logical/line boundaries, generates Gemini embeddings, and stores vectors in ChromaDB with strict workspace/repository isolation.
  - **LangGraph.js Agent & Function Calling**: Stateful bounded workflow with 8 validated, RBAC-checked tools (`get_repository_details`, `list_repository_files`, `get_file_content`, `get_commit_history`, `get_github_issues`, `search_code_context`, `generate_unit_tests`, `create_github_issue`).
  - **Human-in-the-Loop Approvals**: Proposed GitHub issues generate an editable preview card and require explicit user approval before calling the GitHub API.
  - **Streaming & Live Status**: Server-Sent Events (SSE) response streaming, tool execution badges, clickable GitHub source references, and real-time Socket.IO indexing/approval updates.
- 📋 **Kanban Project Management** — Real-time drag-and-drop board (`@dnd-kit`), issue priorities, labels, assignees, due dates, search filtering, and `@mention` comments.
- 🐙 **GitHub Integration & Webhooks** — OAuth repository connection, branch/commit/PR tracking, HMAC-SHA256 webhook verification, idempotent delivery handling, and `#issueNumber` commit auto-linking.
- ⚡ **API Health Monitoring** — BullMQ scheduled HTTP checks, response-time history, downtime/recovery incident lifecycle, and live alerts.
- 🔔 **Real-Time Collaboration** — Workspace/project-authorized Socket.IO rooms for Kanban sync, notifications, activity feeds, and monitoring alerts.
- 📊 **Engineering Analytics** — Real database-backed project issue distribution, GitHub metrics, and API latency visualizations with Recharts.

---

## 🛠️ Tech Stack

- **Frontend:** Next.js 14 (App Router) • React 18 • Tailwind CSS • TanStack Query • Zustand • Recharts • Socket.IO Client • `@dnd-kit`
- **Backend:** Node.js 20+ • Express.js • Socket.IO • BullMQ • Zod • Winston • `mysql2`
- **AI & Vector Store:** Google Gemini API (`@google/genai`) • LangGraph.js (`@langchain/langgraph`) • Gemini Embeddings • ChromaDB (`chromadb`)
- **Database & Infrastructure:** MySQL 8 • Redis 7 • Docker & Docker Compose • GitHub Actions
- **Testing:** Jest • Supertest • Playwright

---

## 🏗️ Architecture

```text
Next.js Frontend (http://localhost:3000)
       │
       ├── REST API / SSE Streaming (/api/ai/...) / Socket.IO
       ▼
Express.js Backend (http://localhost:5000)
       │
       ├── Auth, RBAC, Controllers, Services, Repositories
       ├── DevPulse AI (backend/src/ai/)
       │     ├── agents/     LangGraph.js bounded workflow
       │     ├── tools/      8 Zod-validated, RBAC-enforced tools
       │     ├── rag/        File filter, line-preserving chunker, indexer
       │     ├── retrieval/  ChromaDB vector store & semantic retriever
       │     ├── embeddings/ Gemini chat, streaming & embedding client
       │     └── prompts/    Centralized prompts & injection guardrails
       ├── Socket.IO (membership-verified user/workspace/project rooms)
       ├── BullMQ Workers (github-events, monitor-checks, notifications, ai-repo-index)
       ▼
 ┌───────────────┬───────────────┬───────────────┬───────────────┐
 │    MySQL 8    │    Redis 7    │   ChromaDB    │ Gemini/GitHub │
 │  27 Tables    │ Queue/Cache   │ Vector Store  │  APIs/OAuth   │
 └───────────────┴───────────────┴───────────────┴───────────────┘
```

---

## 🔒 Security Highlights

- HTTP-only JWT cookies with refresh token rotation (`refresh_tokens` table) and Argon2id password hashing.
- Server-side workspace/project RBAC (`OWNER`, `ADMIN`, `DEVELOPER`, `VIEWER`) across REST routes, Socket.IO room joins, and AI tools.
- AES-256-GCM encryption for stored GitHub OAuth access tokens (`TOKEN_ENCRYPTION_KEY`) and OAuth `state` CSRF verification.
- GitHub webhook HMAC-SHA256 signature verification (`X-Hub-Signature-256`) and delivery-ID idempotency.
- Prompt-injection guardrails treating retrieved code/docs as untrusted data, sensitive-file blocking (`.env*`, `.pem`, `.key`, credentials), tool timeouts/output limits, and mandatory human approval for GitHub issue creation.

---

## 📁 Project Structure

```text
DevPulse/
├── backend/
│   ├── Dockerfile
│   ├── src/
│   │   ├── ai/
│   │   │   ├── agents/       # LangGraph.js agent workflow
│   │   │   ├── embeddings/   # Google Gemini client & batch embeddings
│   │   │   ├── prompts/      # System prompts & injection boundaries
│   │   │   ├── rag/          # File filter, chunker & repo indexer
│   │   │   ├── retrieval/    # ChromaDB client & semantic retriever
│   │   │   └── tools/        # 8 GitHub & RAG tools
│   │   ├── config/           # env, MySQL pool + schema.sql, Redis
│   │   ├── controllers/
│   │   ├── integrations/     # GitHub REST & OAuth helpers
│   │   ├── middleware/       # auth, rbac, validate, rateLimiter, auditLog
│   │   ├── queues/           # BullMQ queue definitions
│   │   ├── repositories/     # MySQL data-access layer
│   │   ├── routes/           # Express routers (/api/*)
│   │   ├── services/         # Business logic
│   │   ├── utils/            # crypto, jwt, logger, apiResponse
│   │   ├── validators/       # Zod schemas
│   │   ├── websockets/       # Socket.IO server & room auth
│   │   └── workers/          # BullMQ background workers
│   └── tests/                # auth, webhook & ai Jest/Supertest suites
├── frontend/
│   ├── Dockerfile
│   ├── src/
│   │   ├── app/              # Next.js App Router pages (incl. /ai)
│   │   ├── components/       # UI, Kanban, Monitoring, AI ApprovalCard
│   │   ├── lib/              # Axios API + SSE stream client, Socket.IO hook
│   │   └── stores/           # Zustand stores
│   └── tests/e2e/            # Playwright E2E specs
├── .env.example
├── docker-compose.yml
└── README.md
```

---

## 🗄️ Database Overview

Tables are automatically initialized on backend startup from [backend/src/config/schema.sql](file:///home/gaurang/DevPulse/backend/src/config/schema.sql) (27 tables total):

- **Core Platform (20 tables):** `users`, `refresh_tokens`, `workspaces`, `workspace_members`, `projects`, `project_members`, `issues`, `issue_labels`, `comments`, `notifications`, `activities`, `audit_logs`, `github_accounts`, `github_repositories`, `github_commits`, `github_pull_requests`, `github_events`, `monitors`, `monitor_checks`, `incidents`.
- **DevPulse AI (7 tables):** `ai_conversations`, `ai_messages`, `repository_indexes`, `repository_files`, `ai_tasks`, `ai_tool_executions`, `ai_approvals`.
- **Vector Embeddings:** Stored in **ChromaDB** collections partitioned with `workspaceId` and `repositoryId` metadata (not as large vector blobs in MySQL).

---

## ⚙️ Environment Configuration

Copy [.env.example](file:///home/gaurang/DevPulse/.env.example) to `.env` (and `backend/.env` for local backend runs) and set your values:

| Variable | Description | Default / Example |
| :--- | :--- | :--- |
| `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_NAME` | MySQL 8 connection settings | `localhost`, `3306`, `devpulse` |
| `REDIS_URL` | Redis 7 connection URL for BullMQ | `redis://localhost:6379` |
| `JWT_SECRET`, `JWT_REFRESH_SECRET` | **Required** secrets for signing JWTs | Strong random strings |
| `TOKEN_ENCRYPTION_KEY` | Secret for AES-256-GCM GitHub token encryption | 32+ char random string |
| `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, `GITHUB_CALLBACK_URL` | GitHub OAuth app credentials | `http://localhost:5000/api/auth/github/callback` |
| `GITHUB_WEBHOOK_SECRET` | HMAC-SHA256 secret for `/api/webhooks/github` | Strong random string |
| `GEMINI_API_KEY` | Google Gemini API key for chat, tools & embeddings | Your Gemini API key |
| `GEMINI_MODEL` | Gemini model name | `gemini-2.5-flash` |
| `GEMINI_EMBEDDING_MODEL` | Gemini embedding model | `gemini-embedding-001` |
| `VECTOR_DATABASE_URL`, `VECTOR_DATABASE_COLLECTION` | ChromaDB server URL & base collection name | `http://localhost:8000`, `devpulse_repositories` |
| `CORS_ORIGIN`, `NEXT_PUBLIC_API_URL`, `NEXT_PUBLIC_WS_URL` | Frontend & backend URLs | `http://localhost:3000`, `http://localhost:5000` |

---

## 🚀 Running the Application

### Requirements

- **Node.js 20+** and **npm**
- **Docker & Docker Compose**
- **Google Gemini API Key** (`GEMINI_API_KEY`) for AI chat, indexing, and agent workflows

### Option 1: Local Development

1. Configure environment variables:
   ```bash
   cp .env.example .env
   cp .env.example backend/.env
   # Update .env and backend/.env with your secrets (JWT_SECRET, JWT_REFRESH_SECRET, GEMINI_API_KEY, etc.)
   ```

2. Start backing services via Docker Compose:
   ```bash
   # If MySQL (3306) and Redis (6379) are not already running locally:
   docker-compose up -d mysql redis chromadb

   # Or if MySQL and Redis are already running locally on your machine:
   docker-compose up -d chromadb
   ```

3. Install dependencies and start both backend and frontend:
   ```bash
   npm install
   npm run dev
   ```
   Or run them in separate terminals:
   ```bash
   npm run dev:backend   # http://localhost:5000
   npm run dev:frontend  # http://localhost:3000
   ```

### Option 2: Full Docker Compose Stack

Runs `mysql`, `redis`, `chromadb`, `backend`, and `frontend` in containers:

> **Note:** If you have local MySQL (`3306`) or Redis (`6379`) running on the host, stop them first to avoid port conflicts.

```bash
cp .env.example .env
# Populate required secrets in .env (JWT_SECRET, JWT_REFRESH_SECRET, GEMINI_API_KEY, etc.)
docker-compose up -d --build
```

---

## 🤖 Using DevPulse AI

1. Open **http://localhost:3000** and register or sign in.
2. Go to **Settings** (`/settings`) and connect your GitHub account via OAuth.
3. Open a project → **GitHub Activity** (`/project/<projectId>/github`) and connect a repository.
4. Navigate to **AI Assistant** (`/ai`) in the sidebar:
   - Select the connected repository and click **Index Repo** (BullMQ indexes supported files into ChromaDB).
   - Ask codebase questions (e.g., *"Explain how authentication works in this codebase"*), run GitHub tools (e.g., *"Show the latest 5 commits"*), or generate unit tests.
   - Ask the assistant to create a GitHub issue—review/edit the proposed title and description in the **Approval Card**, then click **Approve & Create Issue** to execute it via the GitHub API.

---

## 🔌 API Overview

| Domain | Base Path | Key Endpoints |
| :--- | :--- | :--- |
| **Health** | `/api/health` | `GET /` |
| **Auth** | `/api/auth` | `POST /register`, `POST /login`, `POST /refresh`, `POST /logout`, `GET /me`, `GET /github`, `GET /github/callback` |
| **Workspaces** | `/api/workspaces` | `GET /`, `POST /`, `GET/PATCH/DELETE /:id`, `GET/POST /:id/members`, `PATCH/DELETE /:id/members/:userId` |
| **Projects** | `/api/projects` | `GET /`, `POST /`, `GET/PATCH/DELETE /:id`, `GET/POST /:id/members` |
| **Issues & Kanban** | `/api` | `GET/POST /projects/:projectId/issues`, `GET /projects/:projectId/kanban`, `GET/PATCH/DELETE /issues/:id` |
| **Comments** | `/api` | `GET/POST /issues/:issueId/comments`, `PATCH/DELETE /comments/:id` |
| **GitHub** | `/api/github` | `GET /repositories`, `POST /repositories/connect`, `DELETE /repositories/:id`, `GET /repositories/:id/commits\|pulls\|branches` |
| **Webhooks** | `/api/webhooks` | `POST /github` |
| **Monitoring** | `/api/monitors` | `GET/POST /`, `GET/PATCH/DELETE /:id`, `PATCH /:id/toggle`, `GET /:id/checks`, `GET /:id/incidents` |
| **Analytics** | `/api/analytics` | `GET /project/:id`, `GET /monitoring/:id` |
| **Notifications & Activity** | `/api` | `GET /notifications`, `PATCH /notifications/read-all`, `PATCH /notifications/:id/read`, `GET /activity/project/:projectId` |
| **DevPulse AI** | `/api/ai` | `GET /status`, `GET/POST /conversations`, `GET/PATCH/DELETE /conversations/:id`, `POST /conversations/:id/messages`, `POST /conversations/:id/stream`, `GET/POST /repositories/:repositoryId/index`, `POST /approvals/:id/approve`, `POST /approvals/:id/reject` |

---

## 🧪 Testing

```bash
# Backend Jest + Supertest suites (Auth, Webhooks, DevPulse AI)
npm run test:backend

# Lint backend & frontend
npm run lint

# Build frontend production bundle
npm run build --workspace=frontend

# Playwright E2E tests (requires backend & frontend running)
npm run test:e2e
```

---

## 📄 License

MIT License
