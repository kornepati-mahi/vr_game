# vr_game

Node.js + Express + WebSocket + MySQL backend for the **V_AR** Android AR Laser Tag game (ready for **Railway** deployment and local **XAMPP MySQL 3306**).

## Features
- Normal account **Create Account** / **Sign In** (`bcryptjs` password hashing + bearer token auth)
- Coin-based weapon economy (`VIPER` free starter, `GEPARD` 1000, `RATTLER` 2500, `SQUALL` 3500, `KODIAK` 4500, `LOCUST` 5500)
- Per-kill coin rewards (`SOLO` +5/kill, `1 VS 1` +10/kill, `TEAM 3V3` +20/kill)
- Persistent **Match History** (`SOLO`, `1 VS 1`, `TEAM 3V3`)
- Real-time **1 vs 1** and **3 vs 3 Team Match** rooms with invite codes & WebSocket `/ws` updates
- Automatic MySQL schema creation & weapon seeding (`initSchema()` in `db.js`)

## Deploy on Railway
See [RAILWAY_DEPLOY.md](RAILWAY_DEPLOY.md) — add a MySQL database in Railway, set `MYSQL_URL = ${{MySQL.MYSQL_URL}}`, and generate a public domain.
