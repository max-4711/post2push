-- Run once on existing installations immediately before deploying endpoint-based client
-- deduplication; until the new version runs, new client registrations fail. Back up first.
--
-- Clients sharing a push endpoint are merged into the most recently active one. Its token
-- is kept; the subscriptions of the others are moved to it (their subscription tokens stay
-- valid), except subscriptions to channels it already has, which are removed.

ALTER TABLE `client`
    ADD COLUMN `endpoint_hash` CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL
    COMMENT 'SHA2 hash of the push endpoint; one client per endpoint' AFTER `delivery_details_hash`;

-- SHA2 returns the connection character set and older installations use the server default
-- collation for `delivery_details_hash`; convert both so any SQL client and schema works.
UPDATE `client`
SET `endpoint_hash` = COALESCE(
    CONVERT(SHA2(JSON_UNQUOTE(JSON_EXTRACT(`delivery_details`, '$.endpoint')), 256) USING ascii),
    CONVERT(`delivery_details_hash` USING ascii)) COLLATE ascii_bin;

CREATE TEMPORARY TABLE `client_keeper` AS
SELECT c.`endpoint_hash`, c.`token`
FROM `client` c
WHERE NOT EXISTS (
    SELECT 1 FROM `client` b
    WHERE b.`endpoint_hash` = c.`endpoint_hash`
      AND (b.`modification_timestamp` > c.`modification_timestamp`
           OR (b.`modification_timestamp` = c.`modification_timestamp` AND b.`token` > c.`token`)));

UPDATE IGNORE `subscription` s
    JOIN `client` c ON c.`token` = s.`client_token`
    JOIN `client_keeper` k ON k.`endpoint_hash` = c.`endpoint_hash`
SET s.`client_token` = k.`token`
WHERE c.`token` <> k.`token`;

-- Remaining subscriptions of merged clients duplicate the keeper's and are removed by cascade.
DELETE c FROM `client` c
    JOIN `client_keeper` k ON k.`endpoint_hash` = c.`endpoint_hash`
WHERE c.`token` <> k.`token`;

DROP TEMPORARY TABLE `client_keeper`;

ALTER TABLE `client`
    MODIFY `endpoint_hash` CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL
        COMMENT 'SHA2 hash of the push endpoint; one client per endpoint',
    ADD CONSTRAINT `uk_client_endpoint_hash` UNIQUE (`endpoint_hash`),
    DROP INDEX `uk_client_delivery_details_hash`;
