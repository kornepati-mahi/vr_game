const fs = require('fs');
const mysql = require('mysql2/promise');

function loadDbConfig() {
  // 1. Railway MYSQL_URL / DATABASE_URL support (zero manual config!)
  const urlStr = process.env.MYSQL_URL || process.env.DATABASE_URL || '';
  if (urlStr) {
    const u = new URL(urlStr);
    return {
      host: u.hostname,
      port: Number(u.port || 3306),
      user: decodeURIComponent(u.username || 'root'),
      password: decodeURIComponent(u.password || ''),
      database: (u.pathname || '/railway').replace(/^\//, '') || 'railway',
    };
  }

  // 2. Railway individual MYSQL* env vars OR custom DB_* env vars
  let host = process.env.DB_HOST || process.env.MYSQLHOST || '127.0.0.1';
  let port = Number(process.env.DB_PORT || process.env.MYSQLPORT || 3306);
  let user = process.env.DB_USER || process.env.MYSQLUSER || '';
  let pass = process.env.DB_PASS !== undefined ? process.env.DB_PASS : process.env.MYSQLPASSWORD;
  let database = process.env.DB_NAME || process.env.MYSQLDATABASE || 'v_ar_db';

  // 3. Local Windows XAMPP fallback (only used when running on your local PC)
  if (!user || pass === undefined) {
    try {
      const cfg = fs.readFileSync('C:/xampp/phpMyAdmin/config.inc.php', 'utf8');
      if (!user) {
        const mu = cfg.match(/\$cfg\['Servers'\]\[\$i\]\['user'\]\s*=\s*'([^']*)'/);
        if (mu) user = mu[1];
      }
      if (pass === undefined) {
        const mp = cfg.match(/\$cfg\['Servers'\]\[\$i\]\['password'\]\s*=\s*'([^']*)'/);
        if (mp) pass = mp[1];
      }
    } catch (_) {
      // Ignore on Linux / Railway
    }
  }

  return {
    host,
    port,
    user: user || 'root',
    password: pass !== undefined ? pass : '',
    database,
  };
}

const creds = loadDbConfig();
const pool = mysql.createPool({
  ...creds,
  waitForConnections: true,
  connectionLimit: 12,
  queueLimit: 0,
  charset: 'utf8mb4',
  allowPublicKeyRetrieval: true,
});

/**
 * Automatically creates all V_AR tables and seeds all 6 coin-priced weapons
 * on first boot — works seamlessly on a fresh Railway MySQL database OR local XAMPP!
 */
async function initSchema() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id INT AUTO_INCREMENT PRIMARY KEY,
      username VARCHAR(32) NOT NULL UNIQUE,
      email VARCHAR(120) NOT NULL UNIQUE,
      password_hash VARCHAR(255) NOT NULL,
      auth_token VARCHAR(64) NULL UNIQUE,
      display_name VARCHAR(32) NOT NULL,
      l_coins INT NOT NULL DEFAULT 0,
      total_score INT NOT NULL DEFAULT 0,
      total_kills INT NOT NULL DEFAULT 0,
      total_matches INT NOT NULL DEFAULT 0,
      highest_wave INT NOT NULL DEFAULT 0,
      battle_pass_level INT NOT NULL DEFAULT 1,
      battle_pass_xp INT NOT NULL DEFAULT 0,
      equipped_weapon_id VARCHAR(24) NOT NULL DEFAULT 'viper',
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
    ) ENGINE=InnoDB
  `);
  await pool.query(`ALTER TABLE users MODIFY COLUMN l_coins INT NOT NULL DEFAULT 0`);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS weapons (
      id VARCHAR(24) PRIMARY KEY,
      name VARCHAR(32) NOT NULL,
      category VARCHAR(20) NOT NULL,
      rarity VARCHAR(20) NOT NULL,
      cost_coins INT NOT NULL DEFAULT 0,
      is_starter TINYINT(1) NOT NULL DEFAULT 0,
      base_damage INT NOT NULL,
      base_rpm INT NOT NULL,
      base_mag INT NOT NULL
    ) ENGINE=InnoDB
  `);

  await pool.query(`
    INSERT INTO weapons (id,name,category,rarity,cost_coins,is_starter,base_damage,base_rpm,base_mag) VALUES
      ('viper',   'VIPER',   'PRIMARY',   'UNCOMMON',  0,    1, 25, 306, 17),
      ('gepard',  'GEPARD',  'SECONDARY', 'UNCOMMON',  1000, 0, 18, 680, 28),
      ('rattler', 'RATTLER', 'PRIMARY',   'RARE',      2500, 0, 32, 480, 26),
      ('squall',  'SQUALL',  'PRIMARY',   'RARE',      3500, 0, 17, 120, 8),
      ('kodiak',  'KODIAK',  'TACTICAL',  'RARE',      4500, 0, 44, 240, 18),
      ('locust',  'LOCUST',  'TACTICAL',  'LEGENDARY', 5500, 0, 22, 900, 90)
    ON DUPLICATE KEY UPDATE
      cost_coins = VALUES(cost_coins),
      is_starter = VALUES(is_starter),
      base_damage = VALUES(base_damage),
      base_rpm = VALUES(base_rpm),
      base_mag = VALUES(base_mag)
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS user_weapons (
      id INT AUTO_INCREMENT PRIMARY KEY,
      user_id INT NOT NULL,
      weapon_id VARCHAR(24) NOT NULL,
      cost_coins_paid INT NOT NULL DEFAULT 0,
      unlocked_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uniq_user_weapon (user_id, weapon_id),
      CONSTRAINT fk_uw_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      CONSTRAINT fk_uw_weapon FOREIGN KEY (weapon_id) REFERENCES weapons(id) ON DELETE CASCADE
    ) ENGINE=InnoDB
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS match_history (
      id INT AUTO_INCREMENT PRIMARY KEY,
      client_match_id VARCHAR(80) NULL UNIQUE,
      room_code VARCHAR(16) NULL,
      mode_label VARCHAR(24) NOT NULL,
      filter_key ENUM('SOLO','1V1','TEAM') NOT NULL DEFAULT 'SOLO',
      title VARCHAR(120) NOT NULL,
      blue_label VARCHAR(64) NOT NULL,
      red_label VARCHAR(64) NOT NULL,
      blue_score INT NOT NULL DEFAULT 0,
      red_score INT NOT NULL DEFAULT 0,
      outcome VARCHAR(16) NOT NULL DEFAULT 'PLAYED',
      coins_earned INT NOT NULL DEFAULT 0,
      enemy_kills_json TEXT NULL,
      player_details TEXT NULL,
      user_id INT NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_mh_filter (filter_key),
      INDEX idx_mh_user (user_id)
    ) ENGINE=InnoDB
  `);

  // Safe schema migrations for existing Railway / XAMPP databases
  const [mhCols] = await pool.query(`SHOW COLUMNS FROM match_history`);
  const colNames = new Set(mhCols.map((c) => c.Field));
  if (!colNames.has('client_match_id')) {
    await pool.query(`ALTER TABLE match_history ADD COLUMN client_match_id VARCHAR(80) NULL UNIQUE AFTER id`);
  }
  if (!colNames.has('coins_earned')) {
    await pool.query(`ALTER TABLE match_history ADD COLUMN coins_earned INT NOT NULL DEFAULT 0 AFTER outcome`);
  }
  if (!colNames.has('enemy_kills_json')) {
    await pool.query(`ALTER TABLE match_history ADD COLUMN enemy_kills_json TEXT NULL AFTER coins_earned`);
  }

  await pool.query(`
    CREATE TABLE IF NOT EXISTS live_rooms (
      room_id VARCHAR(12) PRIMARY KEY,
      kind ENUM('ONE_VS_ONE','TEAM_3V3') NOT NULL,
      blue_code VARCHAR(12) NOT NULL UNIQUE,
      red_code VARCHAR(12) NOT NULL UNIQUE,
      host_player_id VARCHAR(64) NOT NULL,
      status ENUM('LOBBY','COUNTDOWN','IN_MATCH','FINISHED') NOT NULL DEFAULT 'LOBBY',
      countdown_ends_ms BIGINT NOT NULL DEFAULT 0,
      match_ends_ms BIGINT NOT NULL DEFAULT 0,
      duration_sec INT NOT NULL DEFAULT 90,
      target_score INT NOT NULL DEFAULT 1500,
      winner_side VARCHAR(12) NULL,
      history_saved TINYINT(1) NOT NULL DEFAULT 0,
      status_message VARCHAR(160) NOT NULL DEFAULT '',
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    ) ENGINE=InnoDB
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS live_room_players (
      id INT AUTO_INCREMENT PRIMARY KEY,
      room_id VARCHAR(12) NOT NULL,
      player_id VARCHAR(64) NOT NULL,
      user_id INT NULL,
      name VARCHAR(32) NOT NULL,
      team ENUM('BLUE','RED') NOT NULL,
      is_host TINYINT(1) NOT NULL DEFAULT 0,
      is_bot TINYINT(1) NOT NULL DEFAULT 0,
      ready TINYINT(1) NOT NULL DEFAULT 1,
      hp INT NOT NULL DEFAULT 100,
      deaths INT NOT NULL DEFAULT 0,
      respawn_at_ms BIGINT NOT NULL DEFAULT 0,
      last_hit_ms BIGINT NOT NULL DEFAULT 0,
      last_hit_by VARCHAR(32) NULL,
      last_hit_damage INT NOT NULL DEFAULT 0,
      last_hit_yaw_deg FLOAT NOT NULL DEFAULT 0,
      last_hit_zone VARCHAR(16) NOT NULL DEFAULT '',
      kills INT NOT NULL DEFAULT 0,
      score INT NOT NULL DEFAULT 0,
      weapon_id VARCHAR(24) NOT NULL DEFAULT 'viper',
      UNIQUE KEY uniq_room_player (room_id, player_id),
      CONSTRAINT fk_lrp_room FOREIGN KEY (room_id) REFERENCES live_rooms(room_id) ON DELETE CASCADE
    ) ENGINE=InnoDB
  `);

  // Safe PvP 100-HP migrations for existing Railway / XAMPP databases
  const [lrpCols] = await pool.query(`SHOW COLUMNS FROM live_room_players`);
  const lrpNames = new Set(lrpCols.map((c) => c.Field));
  if (!lrpNames.has('deaths')) {
    await pool.query(`ALTER TABLE live_room_players ADD COLUMN deaths INT NOT NULL DEFAULT 0 AFTER hp`);
  }
  if (!lrpNames.has('respawn_at_ms')) {
    await pool.query(`ALTER TABLE live_room_players ADD COLUMN respawn_at_ms BIGINT NOT NULL DEFAULT 0 AFTER deaths`);
  }
  if (!lrpNames.has('last_hit_ms')) {
    await pool.query(`ALTER TABLE live_room_players ADD COLUMN last_hit_ms BIGINT NOT NULL DEFAULT 0 AFTER respawn_at_ms`);
  }
  if (!lrpNames.has('last_hit_by')) {
    await pool.query(`ALTER TABLE live_room_players ADD COLUMN last_hit_by VARCHAR(32) NULL AFTER last_hit_ms`);
  }
  if (!lrpNames.has('last_hit_damage')) {
    await pool.query(`ALTER TABLE live_room_players ADD COLUMN last_hit_damage INT NOT NULL DEFAULT 0 AFTER last_hit_by`);
  }
  if (!lrpNames.has('last_hit_yaw_deg')) {
    await pool.query(`ALTER TABLE live_room_players ADD COLUMN last_hit_yaw_deg FLOAT NOT NULL DEFAULT 0 AFTER last_hit_damage`);
  }
  if (!lrpNames.has('last_hit_zone')) {
    await pool.query(`ALTER TABLE live_room_players ADD COLUMN last_hit_zone VARCHAR(16) NOT NULL DEFAULT '' AFTER last_hit_yaw_deg`);
  }
  await pool.query(`ALTER TABLE live_room_players MODIFY COLUMN hp INT NOT NULL DEFAULT 100`);
}

module.exports = {
  pool,
  initSchema,
  dbConfig: { host: creds.host, port: creds.port, database: creds.database },
};
