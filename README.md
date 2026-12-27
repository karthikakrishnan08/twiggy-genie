# Twiggy Genie

Initial TypeScript monorepo structure. No business logic or dataset schemas have been implemented yet.

## Project Structure

- `frontend/` — React + Vite + TypeScript application
- `backend/` — Node.js + Express + TypeScript server (`GET /health`)
- `data/` — Dataset storage directory
- `docs/` — Project documentation directory

## Prerequisites

- Node.js >= 20 LTS
- npm (bundled with Node.js)
- Git

## Setup & Commands

```powershell
# Install workspace dependencies from the repository root
npm install

# Run type checks across both workspaces
npm run typecheck

# Build both workspaces
npm run build

# Start backend dev server (default: http://localhost:4000/health)
npm run dev:backend

# Start frontend dev server (default: http://localhost:5173)
npm run dev:frontend
```

> Note: On Windows PowerShell with default script execution policies, use `npm.cmd` if `npm` reports a script execution error.
