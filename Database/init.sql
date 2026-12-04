-- Creates the post2push schema. Safe to run repeatedly: existing tables and data are kept.
-- Used by docker-compose.yml to initialize the development database.

CREATE TABLE IF NOT EXISTS `channel`
    ( `name`                VARCHAR(50)     NOT NULL COMMENT 'Channel name, which also uniquely identifies the channel',
      `push_secret`         CHAR(50)        CHARACTER SET ascii COLLATE ascii_bin NOT NULL COMMENT 'Secret required to push to this channel',
      `icon_url`            VARCHAR(200)    NULL COMMENT 'Optional URL of an icon shown in the notifications',
      `subscription_secret` VARCHAR(40)     NULL COMMENT 'Secret required to subscribe to this channel',
      `creation_timestamp`  TIMESTAMP       NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT 'Time this channel was created',
      `last_push_timestamp` TIMESTAMP       NULL     DEFAULT NULL COMMENT 'Time of the latest push to this channel; set by the application',
      PRIMARY KEY (`name`)
    ) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4 COMMENT = 'All push channels';

CREATE TABLE IF NOT EXISTS `client`
    ( `token`                   CHAR(45)        CHARACTER SET ascii COLLATE ascii_bin NOT NULL COMMENT 'Unique client token',
      `name`                    VARCHAR(50)     NULL COMMENT 'Optional display name of this client',
      `delivery_details`        TEXT            NOT NULL COMMENT 'JSON object with everything needed to deliver push notifications to the client',
      `delivery_details_hash`   CHAR(64)        CHARACTER SET ascii COLLATE ascii_bin NOT NULL COMMENT 'SHA2 hash of delivery_details; guards conditional updates against concurrent changes',
      `endpoint_hash`           CHAR(64)        CHARACTER SET ascii COLLATE ascii_bin NOT NULL COMMENT 'SHA2 hash of the push endpoint; one client per endpoint',
      `delivery_disabled`       TINYINT(1)      NOT NULL DEFAULT 0 COMMENT 'Delivery disabled after a push provider reports an expired endpoint; reset on client update',
      `modification_timestamp`  TIMESTAMP       NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP COMMENT 'Time of the latest activity (registration, update, or accepted push); set explicitly by the application',
      PRIMARY KEY (`token`),
      CONSTRAINT `uk_client_endpoint_hash` UNIQUE (`endpoint_hash`)
    ) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4 COMMENT = 'All clients (push notification receivers)';

CREATE TABLE IF NOT EXISTS `subscription`
    ( `token`                   CHAR(45)        CHARACTER SET ascii COLLATE ascii_bin NOT NULL COMMENT 'Unique subscription token',
      `channel_name`            VARCHAR(50)     NOT NULL COMMENT 'Name of the subscribed channel',
      `client_token`            CHAR(45)        CHARACTER SET ascii COLLATE ascii_bin NOT NULL COMMENT 'Token of the client receiving the messages of this subscription',
      `creation_timestamp`      TIMESTAMP       NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT 'Time this subscription was created',
      PRIMARY KEY (`token`),
      CONSTRAINT `uk_subscription_channel_client` UNIQUE (`channel_name`, `client_token`),
      CONSTRAINT `fk_subscription_channel_name`
          FOREIGN KEY (`channel_name`) REFERENCES `channel`(`name`) ON DELETE CASCADE ON UPDATE CASCADE,
      CONSTRAINT `fk_subscription_client_token`
          FOREIGN KEY (`client_token`) REFERENCES `client`(`token`) ON DELETE CASCADE ON UPDATE CASCADE
    ) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4 COMMENT = 'All subscriptions of clients to channels';

-- Channel used by the web client for test subscriptions; the purge never deletes it but removes its subscriptions.
INSERT IGNORE INTO `channel` (`name`, `push_secret`, `icon_url`, `subscription_secret`)
VALUES ('TestChannel', 'TestChannelPushSecret', NULL, 'TestSubscriptionSecret');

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
