const http = require('http');
const crypto = require('crypto');
const express = require('express');
const cors = require('cors');
const bcrypt = require('bcryptjs');
const { WebSocketServer } = require('ws');
const { pool, initSchema, dbConfig } = require('./db');

const PORT = Number(process.env.PORT || 3000);
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

const app = express();
app.use(cors());
app.use(express.json({ limit: '1mb' }));

// WebSocket subscribers grouped by roomId for instant (<5ms) live match updates
const roomSockets = new Map();

function randomCode(len = 4) {
  let out = '';
  for (let i = 0; i < len; i++) out += CODE_CHARS[crypto.randomInt(0, CODE_CHARS.length)];
  return out;
}

function extractToken(req) {
  const hdr = req.headers.authorization || '';
  if (hdr.toLowerCase().startsWith('bearer ')) return hdr.slice(7).trim();
  return String((req.body && req.body.token) || (req.query && req.query.token) || '').trim();
}

async function getUserByToken(token) {
  if (!token) return null;
  const [rows] = await pool.query(
    `SELECT id, username, email, display_name, l_coins, total_score, total_kills,
            total_matches, highest_wave, battle_pass_level, battle_pass_xp, equipped_weapon_id
     FROM users WHERE auth_token = ? LIMIT 1`,
    [token]
  );
  return rows[0] || null;
}

async function getOwnedWeapons(userId) {
  const [rows] = await pool.query('SELECT weapon_id FROM user_weapons WHERE user_id = ?', [userId]);
  const owned = new Set(['viper']);
  for (const r of rows) owned.add(r.weapon_id);
  return Array.from(owned);
}

async function getWeaponsCatalog(user = null) {
  const owned = user ? await getOwnedWeapons(user.id) : ['viper'];
  const coins = user ? Number(user.l_coins) : 0;
  const [rows] = await pool.query(
    `SELECT id, name, category, rarity, cost_coins, is_starter,
            base_damage, base_rpm, base_mag
     FROM weapons ORDER BY cost_coins ASC`
  );
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    category: r.category,
    rarity: r.rarity,
    cost_coins: Number(r.cost_coins),
    is_starter: Boolean(r.is_starter),
    base_damage: Number(r.base_damage),
    base_rpm: Number(r.base_rpm),
    base_mag: Number(r.base_mag),
    owned: owned.includes(r.id),
    can_afford: coins >= Number(r.cost_coins),
  }));
}

async function getHistoryRows(userId = null, filter = 'ALL') {
  const upper = String(filter || 'ALL').toUpperCase();
  const params = [];
  let sql = `SELECT id, room_code, mode_label, filter_key, title, blue_label, red_label,
                    blue_score, red_score, outcome, player_details,
                    UNIX_TIMESTAMP(created_at) * 1000 AS ts_ms
             FROM match_history WHERE 1=1`;
  if (upper !== 'ALL' && ['SOLO', '1V1', 'TEAM'].includes(upper)) {
    sql += ' AND filter_key = ?';
    params.push(upper);
  }
  if (userId !== null && upper === 'SOLO') {
    sql += ' AND (user_id = ? OR user_id IS NULL)';
    params.push(userId);
  }
  sql += ' ORDER BY id DESC LIMIT 60';
  const [rows] = await pool.query(sql, params);
  return rows.map((r) => ({
    id: String(r.id),
    room_code: r.room_code || '',
    mode_label: r.mode_label,
    filter_key: r.filter_key,
    title: r.title,
    blue_label: r.blue_label,
    red_label: r.red_label,
    blue_score: Number(r.blue_score),
    red_score: Number(r.red_score),
    outcome: r.outcome,
    player_details: r.player_details || '',
    timestamp_ms: Number(r.ts_ms),
  }));
}

async function fetchRoomPayload(roomId) {
  const [rooms] = await pool.query('SELECT * FROM live_rooms WHERE room_id = ? LIMIT 1', [roomId]);
  const room = rooms[0];
  if (!room) return null;

  const now = Date.now();
  if (room.status === 'COUNTDOWN' && Number(room.countdown_ends_ms) <= now) {
    const matchEnds = now + Number(room.duration_sec) * 1000;
    await pool.query(
      `UPDATE live_rooms SET status='IN_MATCH', match_ends_ms=?, status_message='LIVE!' WHERE room_id=?`,
      [matchEnds, roomId]
    );
    room.status = 'IN_MATCH';
    room.match_ends_ms = matchEnds;
    room.status_message = 'LIVE!';
  }

  const [pRows] = await pool.query(
    'SELECT * FROM live_room_players WHERE room_id = ? ORDER BY id ASC',
    [roomId]
  );
  let blueScore = 0;
  let redScore = 0;
  const players = pRows.map((p) => {
    const sc = Number(p.score);
    if (p.team === 'BLUE') blueScore += sc;
    else redScore += sc;
    return {
      id: p.player_id,
      user_id: p.user_id ? Number(p.user_id) : null,
      name: p.name,
      team: p.team,
      is_host: Boolean(p.is_host),
      is_bot: Boolean(p.is_bot),
      ready: Boolean(p.ready),
      hp: Number(p.hp),
      kills: Number(p.kills),
      score: sc,
      weapon_id: p.weapon_id,
    };
  });

  let matchLeft = Number(room.duration_sec);
  if (room.status === 'IN_MATCH') {
    matchLeft = Math.max(0, Math.ceil((Number(room.match_ends_ms) - now) / 1000));
    if (matchLeft === 0 || blueScore >= Number(room.target_score) || redScore >= Number(room.target_score)) {
      const winner = blueScore > redScore ? 'BLUE' : redScore > blueScore ? 'RED' : '';
      const msg = winner === 'BLUE' ? 'BLUE WINS!' : winner === 'RED' ? 'RED WINS!' : 'DRAW MATCH!';
      await pool.query(
        `UPDATE live_rooms SET status='FINISHED', winner_side=?, status_message=? WHERE room_id=?`,
        [winner, msg, roomId]
      );
      room.status = 'FINISHED';
      room.winner_side = winner;
      room.status_message = msg;

      if (!room.history_saved) {
        const is1v1 = room.kind === 'ONE_VS_ONE';
        const bluePlayers = players.filter((x) => x.team === 'BLUE');
        const redPlayers = players.filter((x) => x.team === 'RED');
        const blueLabel = is1v1 ? (bluePlayers[0]?.name || 'BLUE') : 'BLUE SQUAD';
        const redLabel = is1v1 ? (redPlayers[0]?.name || 'RED') : 'RED SQUAD';
        const title = `${blueLabel}  vs  ${redLabel}`;
        const details =
          bluePlayers.map((x) => `${x.name} ${x.kills}K·${x.score}`).join(', ') +
          '  |  ' +
          redPlayers.map((x) => `${x.name} ${x.kills}K·${x.score}`).join(', ');
        const modeLabel = is1v1 ? '1 VS 1' : 'TEAM 3V3';
        const filterKey = is1v1 ? '1V1' : 'TEAM';
        const outcome = winner === 'BLUE' ? 'VICTORY' : winner === 'RED' ? 'DEFEAT' : 'DRAW';
        await pool.query(
          `INSERT INTO match_history
            (room_code, mode_label, filter_key, title, blue_label, red_label, blue_score, red_score, outcome, player_details)
           VALUES (?,?,?,?,?,?,?,?,?,?)`,
          [roomId, modeLabel, filterKey, title, blueLabel, redLabel, blueScore, redScore, outcome, details]
        );
        await pool.query('UPDATE live_rooms SET history_saved=1 WHERE room_id=?', [roomId]);
      }
    }
  }

  const countdownSec =
    room.status === 'COUNTDOWN' ? Math.max(0, Math.ceil((Number(room.countdown_ends_ms) - now) / 1000)) : 0;

  return {
    room_id: room.room_id,
    kind: room.kind,
    blue_code: room.blue_code,
    red_code: room.red_code,
    status: room.status,
    countdown_sec: countdownSec,
    match_time_left_sec: matchLeft,
    blue_score: blueScore,
    red_score: redScore,
    winner_side: room.winner_side || '',
    status_message: room.status_message,
    players,
  };
}

function broadcastRoom(roomPayload) {
  if (!roomPayload) return;
  const set = roomSockets.get(roomPayload.room_id);
  if (!set) return;
  const msg = JSON.stringify({ type: 'room', room: roomPayload });
  for (const ws of set) {
    if (ws.readyState === 1) ws.send(msg);
  }
}

// 1. HEALTH
app.get('/api/health', async (_req, res) => {
  try {
    const [[w]] = await pool.query('SELECT COUNT(*) AS cnt FROM weapons');
    const [[u]] = await pool.query('SELECT COUNT(*) AS cnt FROM users');
    const [[h]] = await pool.query('SELECT COUNT(*) AS cnt FROM match_history');
    res.json({
      ok: true,
      service: 'V_AR Node.js Game Server',
      database: dbConfig.database,
      mysql_port: dbConfig.port,
      server_port: PORT,
      weapons_count: Number(w.cnt),
      users_count: Number(u.cnt),
      history_count: Number(h.cnt),
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// 2. NORMAL ACCOUNT REGISTER (NO Google signup)
app.post('/api/auth/register', async (req, res) => {
  try {
    const username = String(req.body.username || '').trim().toUpperCase();
    const email = String(req.body.email || '').trim().toLowerCase();
    const password = String(req.body.password || '');

    if (username.length < 2 || username.length > 20) {
      return res.status(400).json({ ok: false, error: 'Name must be 2–20 characters' });
    }
    if (!email.includes('@') || !email.includes('.')) {
      return res.status(400).json({ ok: false, error: 'Enter a valid email address' });
    }
    if (password.length < 4) {
      return res.status(400).json({ ok: false, error: 'Password must be at least 4 characters' });
    }

    const [exists] = await pool.query(
      'SELECT id FROM users WHERE email = ? OR username = ? LIMIT 1',
      [email, username]
    );
    if (exists.length > 0) {
      return res.status(409).json({ ok: false, error: 'Account with that name or email already exists' });
    }

    const hash = await bcrypt.hash(password, 10);
    const token = crypto.randomBytes(24).toString('hex');
    const [ins] = await pool.query(
      `INSERT INTO users (username, email, password_hash, auth_token, display_name)
       VALUES (?, ?, ?, ?, ?)`,
      [username, email, hash, token, username]
    );
    const userId = ins.insertId;

    // Free starter gun VIPER (0 coins)
    await pool.query(
      `INSERT IGNORE INTO user_weapons (user_id, weapon_id, cost_coins_paid)
       VALUES (?, 'viper', 0)`,
      [userId]
    );

    const user = await getUserByToken(token);
    res.json({
      ok: true,
      token,
      user,
      unlocked_weapons: await getOwnedWeapons(userId),
      weapons: await getWeaponsCatalog(user),
      history: await getHistoryRows(userId, 'ALL'),
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// 3. NORMAL ACCOUNT SIGN IN
app.post('/api/auth/login', async (req, res) => {
  try {
    const identity = String(req.body.identity || req.body.email || req.body.username || '').trim();
    const password = String(req.body.password || '');
    if (!identity || !password) {
      return res.status(400).json({ ok: false, error: 'Enter email/name and password' });
    }

    const [rows] = await pool.query(
      'SELECT * FROM users WHERE email = ? OR username = ? LIMIT 1',
      [identity.toLowerCase(), identity.toUpperCase()]
    );
    const row = rows[0];
    if (!row || !(await bcrypt.compare(password, row.password_hash))) {
      return res.status(401).json({ ok: false, error: 'Invalid email/name or password' });
    }

    const token = crypto.randomBytes(24).toString('hex');
    await pool.query('UPDATE users SET auth_token = ? WHERE id = ?', [token, row.id]);
    const user = await getUserByToken(token);
    res.json({
      ok: true,
      token,
      user,
      unlocked_weapons: await getOwnedWeapons(row.id),
      weapons: await getWeaponsCatalog(user),
      history: await getHistoryRows(row.id, 'ALL'),
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// 4. PROFILE SYNC
app.get('/api/profile', async (req, res) => {
  try {
    const user = await getUserByToken(extractToken(req));
    if (!user) return res.status(401).json({ ok: false, error: 'Sign in required' });
    res.json({
      ok: true,
      user,
      unlocked_weapons: await getOwnedWeapons(user.id),
      weapons: await getWeaponsCatalog(user),
      history: await getHistoryRows(user.id, 'ALL'),
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// 5. WEAPONS CATALOG (VIPER FREE, GEPARD 1000, RATTLER 2500, SQUALL 3500, KODIAK 4500, LOCUST 5500 COINS)
app.get('/api/weapons', async (req, res) => {
  try {
    const user = await getUserByToken(extractToken(req));
    res.json({
      ok: true,
      coin_rules: { solo_per_kill: 5, one_vs_one_per_kill: 10, team_per_kill: 20 },
      user_coins: user ? Number(user.l_coins) : 0,
      weapons: await getWeaponsCatalog(user),
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// 6. UNLOCK WEAPON WITH COINS (ATOMIC DEDUCTION — ZERO REAL-MONEY PAYMENT)
app.post('/api/weapons/unlock', async (req, res) => {
  try {
    const token = extractToken(req);
    const user = await getUserByToken(token);
    if (!user) return res.status(401).json({ ok: false, error: 'Sign in required to buy weapons' });

    const weaponId = String(req.body.weapon_id || '').trim().toLowerCase();
    const [wRows] = await pool.query('SELECT * FROM weapons WHERE id = ? LIMIT 1', [weaponId]);
    const w = wRows[0];
    if (!w) return res.status(404).json({ ok: false, error: 'Unknown weapon' });

    const owned = await getOwnedWeapons(user.id);
    if (owned.includes(weaponId)) {
      await pool.query('UPDATE users SET equipped_weapon_id = ? WHERE id = ?', [weaponId, user.id]);
      const fresh = await getUserByToken(token);
      return res.json({
        ok: true,
        already_owned: true,
        unlocked_weapons: owned,
        user: fresh,
        weapons: await getWeaponsCatalog(fresh),
      });
    }

    const costCoins = Number(w.cost_coins);
    const [deduct] = await pool.query(
      'UPDATE users SET l_coins = l_coins - ?, equipped_weapon_id = ? WHERE id = ? AND l_coins >= ?',
      [costCoins, weaponId, user.id, costCoins]
    );
    if (deduct.affectedRows === 0) {
      const need = Math.max(0, costCoins - Number(user.l_coins));
      return res.status(400).json({
        ok: false,
        error: `Need ${need} more coins to buy ${w.name} (${costCoins} coins)`,
        need_coins: need,
      });
    }

    await pool.query(
      `INSERT IGNORE INTO user_weapons (user_id, weapon_id, cost_coins_paid) VALUES (?, ?, ?)`,
      [user.id, weaponId, costCoins]
    );

    const fresh = await getUserByToken(token);
    res.json({
      ok: true,
      weapon_id: weaponId,
      cost_coins_paid: costCoins,
      unlocked_weapons: await getOwnedWeapons(user.id),
      user: fresh,
      weapons: await getWeaponsCatalog(fresh),
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// 7. MATCH HISTORY (SOLO, 1 VS 1, TEAM MATCH)
app.get('/api/history', async (req, res) => {
  try {
    const user = await getUserByToken(extractToken(req));
    const filter = String(req.query.filter || 'ALL').toUpperCase();
    res.json({
      ok: true,
      history: await getHistoryRows(user ? user.id : null, filter),
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.post('/api/history', async (req, res) => {
  try {
    const token = extractToken(req);
    const user = await getUserByToken(token);
    const uid = user ? user.id : null;

    const modeLabel = String(req.body.mode_label || 'SOLO').toUpperCase();
    const rawFilter = String(req.body.filter_key || 'SOLO').toUpperCase();
    const filterKey = ['SOLO', '1V1', 'TEAM'].includes(rawFilter) ? rawFilter : 'SOLO';
    const title = String(req.body.title || 'MATCH');
    const blueLabel = String(req.body.blue_label || 'YOU');
    const redLabel = String(req.body.red_label || 'AI');
    const blueScore = Number(req.body.blue_score || 0);
    const redScore = Number(req.body.red_score || 0);
    const outcome = String(req.body.outcome || 'PLAYED').toUpperCase();
    const details = String(req.body.player_details || '');

    await pool.query(
      `INSERT INTO match_history
        (mode_label, filter_key, title, blue_label, red_label, blue_score, red_score, outcome, player_details, user_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [modeLabel, filterKey, title, blueLabel, redLabel, blueScore, redScore, outcome, details, uid]
    );

    if (uid !== null) {
      const killsGain = Math.max(0, Number(req.body.kills_gain || 0));
      const perKillCoins = filterKey === 'TEAM' ? 20 : filterKey === '1V1' ? 10 : 5;
      const computedCoins = killsGain * perKillCoins;
      const coinsGain = Math.max(computedCoins, Number(req.body.coins_gain || 0));
      const scoreGain = Math.max(0, Number(req.body.score_gain || 0));
      const wave = Math.max(0, Number(req.body.wave_reached || 0));
      await pool.query(
        `UPDATE users
         SET total_score = total_score + ?,
             total_kills = total_kills + ?,
             total_matches = total_matches + 1,
             highest_wave = GREATEST(highest_wave, ?),
             l_coins = l_coins + ?
         WHERE id = ?`,
        [scoreGain, killsGain, wave, coinsGain, uid]
      );
    }

    const fresh = user ? await getUserByToken(token) : null;
    res.json({
      ok: true,
      user: fresh,
      history: await getHistoryRows(uid, 'ALL'),
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// 8. LIVE ROOMS — 1 VS 1 & TEAM 3 VS 3
app.post('/api/rooms/create', async (req, res) => {
  try {
    const user = await getUserByToken(extractToken(req));
    const rawKind = String(req.body.kind || 'ONE_VS_ONE').toUpperCase();
    const kind = rawKind === 'TEAM_3V3' ? 'TEAM_3V3' : 'ONE_VS_ONE';
    const playerId = String(req.body.player_id || `host_${crypto.randomBytes(4).toString('hex')}`);
    const name = String(req.body.name || user?.display_name || 'MAHI').trim().toUpperCase().slice(0, 14);
    const weaponId = String(req.body.weapon_id || 'viper');

    const roomId = randomCode(4);
    const blueCode = kind === 'ONE_VS_ONE' ? `V${roomId}` : `B${roomId}`;
    const redCode = kind === 'ONE_VS_ONE' ? `V${roomId}` : `R${roomId}`;
    const dur = kind === 'ONE_VS_ONE' ? 90 : 120;
    const target = kind === 'ONE_VS_ONE' ? 1500 : 3000;
    const msg =
      kind === 'ONE_VS_ONE'
        ? `Share code ${redCode} so your opponent can join!`
        : `Blue: ${blueCode} · Red: ${redCode}`;

    await pool.query(
      `INSERT INTO live_rooms
        (room_id, kind, blue_code, red_code, host_player_id, duration_sec, target_score, status_message)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [roomId, kind, blueCode, redCode, playerId, dur, target, msg]
    );
    await pool.query(
      `INSERT INTO live_room_players
        (room_id, player_id, user_id, name, team, is_host, is_bot, ready, weapon_id)
       VALUES (?, ?, ?, ?, 'BLUE', 1, 0, 1, ?)`,
      [roomId, playerId, user ? user.id : null, name, weaponId]
    );

    const payload = await fetchRoomPayload(roomId);
    broadcastRoom(payload);
    res.json({ ok: true, room: payload });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.post('/api/rooms/join', async (req, res) => {
  try {
    const user = await getUserByToken(extractToken(req));
    const code = String(req.body.code || '').trim().toUpperCase().replace(/[-\s]/g, '');
    const playerId = String(req.body.player_id || `p_${crypto.randomBytes(4).toString('hex')}`);
    const name = String(req.body.name || user?.display_name || 'RAVI').trim().toUpperCase().slice(0, 14);
    const weaponId = String(req.body.weapon_id || 'viper');

    const [rRows] = await pool.query(
      'SELECT * FROM live_rooms WHERE blue_code = ? OR red_code = ? LIMIT 1',
      [code, code]
    );
    const room = rRows[0];
    if (!room) return res.status(404).json({ ok: false, error: `Room ${code} not found` });
    if (room.status !== 'LOBBY') return res.status(409).json({ ok: false, error: 'Match already started!' });

    const roomId = room.room_id;
    const maxPerTeam = room.kind === 'ONE_VS_ONE' ? 1 : 3;
    const team = room.kind === 'ONE_VS_ONE' ? 'RED' : code === room.blue_code ? 'BLUE' : 'RED';

    const [[cnt]] = await pool.query(
      'SELECT COUNT(*) AS c FROM live_room_players WHERE room_id=? AND team=? AND player_id != ?',
      [roomId, team, playerId]
    );
    if (Number(cnt.c) >= maxPerTeam) {
      return res.status(409).json({ ok: false, error: `${team} team is full (${maxPerTeam}/${maxPerTeam})` });
    }

    await pool.query(
      `INSERT INTO live_room_players
        (room_id, player_id, user_id, name, team, is_host, is_bot, ready, weapon_id)
       VALUES (?, ?, ?, ?, ?, 0, 0, 1, ?)
       ON DUPLICATE KEY UPDATE name=VALUES(name), team=VALUES(team), weapon_id=VALUES(weapon_id), ready=1`,
      [roomId, playerId, user ? user.id : null, name, team, weaponId]
    );
    await pool.query('UPDATE live_rooms SET status_message=? WHERE room_id=?', [`${name} joined ${team}!`, roomId]);

    const payload = await fetchRoomPayload(roomId);
    broadcastRoom(payload);
    res.json({ ok: true, room: payload });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.get('/api/rooms/:roomId', async (req, res) => {
  try {
    const roomId = String(req.params.roomId || '').trim().toUpperCase();
    const payload = await fetchRoomPayload(roomId);
    if (!payload) return res.status(404).json({ ok: false, error: 'Room not found' });
    res.json({ ok: true, room: payload });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.post('/api/rooms/:roomId/action', async (req, res) => {
  try {
    const roomId = String(req.params.roomId || '').trim().toUpperCase();
    const playerId = String(req.body.player_id || '');
    const op = String(req.body.op || '').toLowerCase();

    const [rRows] = await pool.query('SELECT * FROM live_rooms WHERE room_id = ? LIMIT 1', [roomId]);
    const room = rRows[0];
    if (!room) return res.status(404).json({ ok: false, error: 'Room not found' });

    const maxPerTeam = room.kind === 'ONE_VS_ONE' ? 1 : 3;

    if (op === 'ready') {
      await pool.query('UPDATE live_room_players SET ready=? WHERE room_id=? AND player_id=?', [
        req.body.ready ? 1 : 0,
        roomId,
        playerId,
      ]);
    } else if (op === 'add_bot' || op === 'fill_bots') {
      const teams = op === 'fill_bots' ? ['BLUE', 'RED'] : [String(req.body.team || 'RED').toUpperCase()];
      const blueNames = ['KAI', 'ARYA', 'NOVA'];
      const redNames = ['RAVI', 'VIKRAM', 'ZARA'];
      for (const t of teams) {
        if (!['BLUE', 'RED'].includes(t)) continue;
        const [[c]] = await pool.query('SELECT COUNT(*) AS cnt FROM live_room_players WHERE room_id=? AND team=?', [
          roomId,
          t,
        ]);
        let cur = Number(c.cnt);
        while (cur < maxPerTeam) {
          const poolNames = t === 'BLUE' ? blueNames : redNames;
          const bName = poolNames[cur % poolNames.length] + (cur > 2 ? cur : '');
          const bid = `bot_${crypto.randomBytes(3).toString('hex')}`;
          await pool.query(
            `INSERT INTO live_room_players
              (room_id, player_id, name, team, is_host, is_bot, ready, weapon_id)
             VALUES (?, ?, ?, ?, 0, 1, 1, 'viper')`,
            [roomId, bid, bName, t]
          );
          cur++;
          if (op === 'add_bot') break;
        }
      }
    } else if (op === 'start') {
      const cdEnd = Date.now() + 3000;
      await pool.query(
        `UPDATE live_rooms SET status='COUNTDOWN', countdown_ends_ms=?, history_saved=0, winner_side=NULL, status_message='Starting...' WHERE room_id=?`,
        [cdEnd, roomId]
      );
      await pool.query('UPDATE live_room_players SET score=0, kills=0, hp=500 WHERE room_id=?', [roomId]);
    } else if (op === 'score') {
      const sd = Math.max(0, Number(req.body.score_delta || 0));
      const kd = Math.max(0, Number(req.body.kills_delta || 0));
      const hp = Math.max(0, Number(req.body.hp || 500));
      await pool.query(
        'UPDATE live_room_players SET score=score+?, kills=kills+?, hp=? WHERE room_id=? AND player_id=?',
        [sd, kd, hp, roomId, playerId]
      );
      // Light bot activity for solo testing inside 1v1 / 3v3
      await pool.query(
        'UPDATE live_room_players SET score=score+100, kills=kills+1 WHERE room_id=? AND is_bot=1 AND RAND() < 0.28',
        [roomId]
      );
    } else if (op === 'rematch') {
      await pool.query(
        `UPDATE live_rooms SET status='LOBBY', countdown_ends_ms=0, match_ends_ms=0, history_saved=0, winner_side=NULL, status_message='Ready for rematch!' WHERE room_id=?`,
        [roomId]
      );
      await pool.query('UPDATE live_room_players SET score=0, kills=0, hp=500 WHERE room_id=?', [roomId]);
    } else if (op === 'leave') {
      await pool.query('DELETE FROM live_room_players WHERE room_id=? AND player_id=?', [roomId, playerId]);
      if (room.host_player_id === playerId) {
        await pool.query('DELETE FROM live_rooms WHERE room_id=?', [roomId]);
        return res.json({ ok: true, closed: true });
      }
    }

    const payload = await fetchRoomPayload(roomId);
    broadcastRoom(payload);
    res.json({ ok: true, room: payload });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// HTTP + WebSocket Server
const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });

wss.on('connection', (ws, req) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  const roomId = String(url.searchParams.get('room_id') || '').toUpperCase();
  if (roomId) {
    if (!roomSockets.has(roomId)) roomSockets.set(roomId, new Set());
    roomSockets.get(roomId).add(ws);
    fetchRoomPayload(roomId).then((p) => {
      if (p && ws.readyState === 1) ws.send(JSON.stringify({ type: 'room', room: p }));
    });
  }
  ws.on('close', () => {
    if (roomId && roomSockets.has(roomId)) {
      roomSockets.get(roomId).delete(ws);
      if (roomSockets.get(roomId).size === 0) roomSockets.delete(roomId);
    }
  });
});

// Authoritative background tick for live room countdowns & timers
setInterval(async () => {
  try {
    const [active] = await pool.query(
      "SELECT room_id FROM live_rooms WHERE status IN ('COUNTDOWN','IN_MATCH')"
    );
    for (const r of active) {
      const payload = await fetchRoomPayload(r.room_id);
      if (payload) broadcastRoom(payload);
    }
  } catch (_) {
    // Keep server loop resilient
  }
}, 1000);

initSchema()
  .then(() => {
    server.listen(PORT, '0.0.0.0', () => {
      console.log(`V_AR Node.js Game Server running on http://0.0.0.0:${PORT}`);
      console.log(`Connected to MySQL ${dbConfig.host}:${dbConfig.port}/${dbConfig.database} (schema ready)`);
    });
  })
  .catch((err) => {
    console.error('Failed to initialize V_AR MySQL schema:', err);
    process.exit(1);
  });
