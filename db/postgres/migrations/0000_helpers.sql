-- =============================================================================
-- 0000_helpers.sql  ::  shared functions and domains used by every migration
-- =============================================================================

-- Keep updated_at honest without application cooperation.
CREATE OR REPLACE FUNCTION vc_touch_updated_at()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
    NEW.updated_at := now();
    RETURN NEW;
END;
$$;

-- Money is always integer minor units. This domain documents that intent and
-- rejects the accidental float at the type level.
CREATE DOMAIN vc_money AS BIGINT
    CHECK (VALUE >= 0);

CREATE DOMAIN vc_positive_money AS BIGINT
    CHECK (VALUE > 0);
