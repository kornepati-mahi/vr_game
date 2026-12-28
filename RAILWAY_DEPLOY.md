# V_AR — Railway Backend Deployment & Android Install Guide

## Part 1: Deploy Backend on Railway (`d:\ar_game\backend`)
1. Push the `d:\ar_game\backend` folder to a **GitHub** repo (e.g. `v-ar-backend`):
   ```powershell
   cd d:\ar_game\backend
   git init
   git add .
   git commit -m "V_AR Node.js MySQL backend"
   git branch -M main
   git remote add origin https://github.com/<your-username>/v-ar-backend.git
   git push -u origin main
   ```
2. Open https://railway.app → **New Project** → **Deploy from GitHub repo** → choose `v-ar-backend`.
3. In the same Railway project, click **+ New** → **Database** → **Add MySQL**.
4. Open your Node.js service → **Variables** → add:
   - `MYSQL_URL` = `${{MySQL.MYSQL_URL}}` *(Railway automatically exposes host/port/user/pass/db; `db.js` supports both `MYSQL_URL` and `MYSQLHOST`/`MYSQLPORT`/`MYSQLUSER`/`MYSQLPASSWORD`/`MYSQLDATABASE`!)*
5. Go to **Settings → Networking → Generate Domain**.
   - You'll get a public HTTPS URL like: `https://v-ar-backend-production.up.railway.app`
6. Open `https://v-ar-backend-production.up.railway.app/api/health` in your browser.
   - `db.js` automatically creates all 6 tables and seeds all 6 weapons (`VIPER 0`, `GEPARD 1000`, `RATTLER 2500`, `SQUALL 3500`, `KODIAK 4500`, `LOCUST 5500`) on first boot!
   - Expected response: `{"ok":true,"service":"V_AR Node.js Game Server",...,"weapons_count":6}`

## Part 2: Install Android App (`V_AR`) on Your Phone
1. **Via USB (`adb`):**
   ```powershell
   adb install -r "D:\ar_game\V_AR\app\build\outputs\apk\debug\app-debug.apk"
   ```
2. **Or share APK directly (no PC needed):**
   - Send `D:\ar_game\V_AR\app\build\outputs\apk\debug\app-debug.apk` to phones via WhatsApp / Drive → open APK → allow *Install from unknown sources* → **Install**.
3. **Connect the app to your live Railway URL:**
   - Open `V_AR` → choose language → confirm **18+** → on **Account Login**, tap **Node.js Server URL**, paste `https://v-ar-backend-production.up.railway.app` (no trailing slash), and sign in / create account!
   - Now **Mahi and Ravi** can play **1 vs 1** and **3 vs 3 Team Match** online from anywhere on mobile data or Wi-Fi!
