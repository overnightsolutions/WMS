# Deploying the WMS (Render + Docker)

You are deploying two things: **one container** (API + web app together) and **one PostgreSQL database**.
The same Dockerfile also works on Railway, Fly.io or any server that runs Docker.

## 1. Rehearse locally (recommended)
Install Docker Desktop, then in this folder: `docker compose up --build` and open http://localhost:3001.
Create an account and click around. If this works, the deploy will. Stop with Ctrl+C; `docker compose down -v` wipes the test data.

## 2. Put the code on GitHub
Make a **private** repository. In this folder:
    git init && git add . && git commit -m "WMS" 
    git branch -M main && git remote add origin <your repo URL> && git push -u origin main
(The `.gitignore` keeps secrets and `node_modules` out. Never commit passwords or the JWT secret.)

## 3. Create the database (Render dashboard: New > PostgreSQL)
- Use a **paid** instance for real customers: free databases expire and have no backups.
- Put the database and the web service in the **same region**.
- Copy the **Internal Database URL** once it is ready.

## 4. Create the web service (New > Web Service > your repo)
- Language/Runtime: **Docker** (Render finds the Dockerfile). Pick a paid instance so it does not sleep when idle.
- Environment variables:
  - `DATABASE_URL` = the Internal Database URL
  - `JWT_SECRET` = a long random string (e.g. `openssl rand -hex 32`); the app refuses to start in production without it
  - `NODE_ENV` = `production`
- Health Check Path: `/health`
- Deploy. On start-up the app applies any database migrations itself (on a new database that creates all the tables). Open the `https://...onrender.com` address and choose "Create an account".

## 5. Backups
- Paid Render databases are backed up continuously (point-in-time recovery). Check your plan's recovery window in the Render docs.
- **Practise a restore once** (database > Recovery > Restore). It creates a *new* database; point `DATABASE_URL` at it to switch.
- Keep your own copy too: `DATABASE_URL=<External URL> ./scripts/backup.sh` (weekly is a good habit; store the file somewhere other than Render).

## 6. Updating the app
Push to GitHub; Render rebuilds and redeploys. If the change touches the database, it comes with a new numbered file in `db/migrations/`
(see the README in that folder). The app applies it automatically on start-up, in a transaction; if it fails, the old version keeps running. Take a backup (`scripts/backup.sh`) before deploying any migration.

## 7. Domain
Render > your service > Settings > Custom Domains. HTTPS certificates are automatic.

## Before real customers
Signup/login rate limiting, password reset by email, terms of service + privacy policy, error monitoring, an uptime check on /health, and one full restore rehearsal.
