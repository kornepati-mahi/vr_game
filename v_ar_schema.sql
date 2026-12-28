CREATE DATABASE IF NOT EXISTS `v_ar_db`
  CHARACTER SET utf8mb4
  COLLATE utf8mb4_unicode_ci;

USE `v_ar_db`;

CREATE TABLE IF NOT EXISTS `users` (
  `id` INT AUTO_INCREMENT PRIMARY KEY,
  `username` VARCHAR(32) NOT NULL UNIQUE,
  `email` VARCHAR(120) NOT NULL UNIQUE,
  `password_hash` VARCHAR(255) NOT NULL,
  `auth_token` VARCHAR(64) NULL UNIQUE,
  `display_name` VARCHAR(32) NOT NULL,
  `l_coins` INT NOT NULL DEFAULT 0,
  `total_score` INT NOT NULL DEFAULT 0,
  `total_kills` INT NOT NULL DEFAULT 0,
  `total_matches` INT NOT NULL DEFAULT 0,
  `highest_wave` INT NOT NULL DEFAULT 0,
  `battle_pass_level` INT NOT NULL DEFAULT 1,
  `battle_pass_xp` INT NOT NULL DEFAULT 0,
  `equipped_weapon_id` VARCHAR(24) NOT NULL DEFAULT 'viper',
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS `weapons` (
  `id` VARCHAR(24) PRIMARY KEY,
  `name` VARCHAR(32) NOT NULL,
  `category` VARCHAR(20) NOT NULL,
  `rarity` VARCHAR(20) NOT NULL,
  `cost_coins` INT NOT NULL DEFAULT 0,
  `is_starter` TINYINT(1) NOT NULL DEFAULT 0,
  `base_damage` INT NOT NULL,
  `base_rpm` INT NOT NULL,
  `base_mag` INT NOT NULL
) ENGINE=InnoDB;

INSERT INTO `weapons` (`id`,`name`,`category`,`rarity`,`cost_coins`,`is_starter`,`base_damage`,`base_rpm`,`base_mag`) VALUES
  ('viper',   'VIPER',   'PRIMARY',   'UNCOMMON',  0,    1, 25, 306, 17),
  ('gepard',  'GEPARD',  'SECONDARY', 'UNCOMMON',  1000, 0, 18, 680, 28),
  ('rattler', 'RATTLER', 'PRIMARY',   'RARE',      2500, 0, 32, 480, 26),
  ('squall',  'SQUALL',  'PRIMARY',   'RARE',      3500, 0, 17, 120, 8),
  ('kodiak',  'KODIAK',  'TACTICAL',  'RARE',      4500, 0, 44, 240, 18),
  ('locust',  'LOCUST',  'TACTICAL',  'LEGENDARY', 5500, 0, 22, 900, 90)
ON DUPLICATE KEY UPDATE
  `cost_coins` = VALUES(`cost_coins`),
  `is_starter` = VALUES(`is_starter`),
  `base_damage` = VALUES(`base_damage`),
  `base_rpm` = VALUES(`base_rpm`),
  `base_mag` = VALUES(`base_mag`);

CREATE TABLE IF NOT EXISTS `user_weapons` (
  `id` INT AUTO_INCREMENT PRIMARY KEY,
  `user_id` INT NOT NULL,
  `weapon_id` VARCHAR(24) NOT NULL,
  `cost_coins_paid` INT NOT NULL DEFAULT 0,
  `unlocked_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY `uniq_user_weapon` (`user_id`, `weapon_id`),
  CONSTRAINT `fk_uw_user` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_uw_weapon` FOREIGN KEY (`weapon_id`) REFERENCES `weapons`(`id`) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS `match_history` (
  `id` INT AUTO_INCREMENT PRIMARY KEY,
  `client_match_id` VARCHAR(80) NULL UNIQUE,
  `room_code` VARCHAR(16) NULL,
  `mode_label` VARCHAR(24) NOT NULL,
  `filter_key` ENUM('SOLO','1V1','TEAM') NOT NULL DEFAULT 'SOLO',
  `title` VARCHAR(120) NOT NULL,
  `blue_label` VARCHAR(64) NOT NULL,
  `red_label` VARCHAR(64) NOT NULL,
  `blue_score` INT NOT NULL DEFAULT 0,
  `red_score` INT NOT NULL DEFAULT 0,
  `outcome` VARCHAR(16) NOT NULL DEFAULT 'PLAYED',
  `coins_earned` INT NOT NULL DEFAULT 0,
  `enemy_kills_json` TEXT NULL,
  `player_details` TEXT NULL,
  `user_id` INT NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX `idx_mh_filter` (`filter_key`),
  INDEX `idx_mh_user` (`user_id`)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS `live_rooms` (
  `room_id` VARCHAR(12) PRIMARY KEY,
  `kind` ENUM('ONE_VS_ONE','TEAM_3V3') NOT NULL,
  `blue_code` VARCHAR(12) NOT NULL UNIQUE,
  `red_code` VARCHAR(12) NOT NULL UNIQUE,
  `host_player_id` VARCHAR(64) NOT NULL,
  `status` ENUM('LOBBY','COUNTDOWN','IN_MATCH','FINISHED') NOT NULL DEFAULT 'LOBBY',
  `countdown_ends_ms` BIGINT NOT NULL DEFAULT 0,
  `match_ends_ms` BIGINT NOT NULL DEFAULT 0,
  `duration_sec` INT NOT NULL DEFAULT 90,
  `target_score` INT NOT NULL DEFAULT 1500,
  `winner_side` VARCHAR(12) NULL,
  `history_saved` TINYINT(1) NOT NULL DEFAULT 0,
  `status_message` VARCHAR(160) NOT NULL DEFAULT '',
  `updated_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS `live_room_players` (
  `id` INT AUTO_INCREMENT PRIMARY KEY,
  `room_id` VARCHAR(12) NOT NULL,
  `player_id` VARCHAR(64) NOT NULL,
  `user_id` INT NULL,
  `name` VARCHAR(32) NOT NULL,
  `team` ENUM('BLUE','RED') NOT NULL,
  `is_host` TINYINT(1) NOT NULL DEFAULT 0,
  `is_bot` TINYINT(1) NOT NULL DEFAULT 0,
  `ready` TINYINT(1) NOT NULL DEFAULT 1,
  `hp` INT NOT NULL DEFAULT 100,
  `deaths` INT NOT NULL DEFAULT 0,
  `respawn_at_ms` BIGINT NOT NULL DEFAULT 0,
  `last_hit_ms` BIGINT NOT NULL DEFAULT 0,
  `last_hit_by` VARCHAR(32) NULL,
  `last_hit_damage` INT NOT NULL DEFAULT 0,
  `last_hit_yaw_deg` FLOAT NOT NULL DEFAULT 0,
  `kills` INT NOT NULL DEFAULT 0,
  `score` INT NOT NULL DEFAULT 0,
  `weapon_id` VARCHAR(24) NOT NULL DEFAULT 'viper',
  UNIQUE KEY `uniq_room_player` (`room_id`, `player_id`),
  CONSTRAINT `fk_lrp_room` FOREIGN KEY (`room_id`) REFERENCES `live_rooms`(`room_id`) ON DELETE CASCADE
) ENGINE=InnoDB;
