-- Run once on existing installations before deploying disabled-endpoint handling.
-- Existing clients remain enabled; no registrations or subscriptions are removed.
ALTER TABLE `client`
    ADD COLUMN `delivery_disabled` TINYINT(1) NOT NULL DEFAULT 0
    COMMENT 'Delivery disabled after a push provider reports an expired endpoint; reset on client update';
