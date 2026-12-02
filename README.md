# Multi-tenant WMS (Node + React + PostgreSQL, TypeScript)

## Run with Docker (closest to production)
    docker compose up --build        # then open http://localhost:3001
The app applies database migrations itself on start-up (db/migrations).

## Run for development
    createdb wms
    cd server && npm i && DATABASE_URL=postgres://localhost/wms JWT_SECRET=some-long-random-string npm run dev   # API :3001
    cd web && npm i && npm run dev                                                                               # UI :5173

## How it works
- "Create an account" makes a company and its first admin. Each company's data is separate (every table has company_id; the company comes from the signed-in user's database row, never from the request). Optional database-level enforcement: db/rls.sql.
- Admins use Setup (items, bins), Import (CSV), Adjust, Review counts, Orders, Stock, Movements and Users. Workers see Receive, Putaway, Pick, Ship and Count.
- Inbound: PO -> Receive (into RECV) -> Putaway (to a bin). Outbound: SO -> Pick (bin -> PACK) -> Pack -> Load on dock -> Ship.
- Every stock change is written to `movements`. Order and count numbers count up per company.
- Cycle counts are blind for staff; an admin reviews variances and approves. Adjustments record a reason.
- CSV import: sku, name, barcode, bin, qty (template in the app). The file is checked first; any problem means nothing is imported. Quantities are added, so load opening stock once.
- Scanners: any keyboard-wedge scanner works (types the code + Enter).

## Database changes
Add a numbered file to db/migrations (see the README there). Never edit one that has run.

## Tests
Use a throwaway database whose name ends in `_test` (the tests refuse to run otherwise):

    createdb wms_test
    cd server && DATABASE_URL=postgres://localhost/wms_test npm test

Covers tenant isolation (two companies, every route tried across the boundary) and the migration runner. Run before every release.

## Deploying
See DEPLOY.md.

## Not yet
Multi-line order entry UI, password reset by email, signup rate limiting, archiving items, billing.
