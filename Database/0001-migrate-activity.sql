-- Optional broker activity storage. Safe to run before enabling any feature, or repeatedly.
CREATE TABLE IF NOT EXISTS `push_activity_minute` (
    `minute_start` BIGINT UNSIGNED NOT NULL COMMENT 'Unix timestamp in seconds, floored to a minute',
    `channel_name` VARCHAR(50) NOT NULL,
    `pushes` BIGINT UNSIGNED NOT NULL,
    `accepted` BIGINT UNSIGNED NOT NULL,
    `errors` BIGINT UNSIGNED NOT NULL,
    PRIMARY KEY (`minute_start`, `channel_name`)
) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4 COLLATE = utf8mb4_bin;

CREATE TABLE IF NOT EXISTS `push_activity_log` (
    `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    `occurred_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    `channel_name` VARCHAR(50) NOT NULL,
    `title` TEXT NOT NULL,
    `accepted` BIGINT UNSIGNED NOT NULL,
    `errors` BIGINT UNSIGNED NOT NULL,
    PRIMARY KEY (`id`),
    INDEX `idx_activity_log_time` (`occurred_at`, `id`)
) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4 COLLATE = utf8mb4_bin;

-- These counters outlive channels. Removing a channel must not decrease an exported counter.
CREATE TABLE IF NOT EXISTS `push_activity_counter` (
    `channel_name` VARCHAR(50) NOT NULL,
    `pushes` BIGINT UNSIGNED NOT NULL,
    `accepted` BIGINT UNSIGNED NOT NULL,
    `errors` BIGINT UNSIGNED NOT NULL,
    PRIMARY KEY (`channel_name`)
) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4 COLLATE = utf8mb4_bin;
