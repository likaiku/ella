-- A draft version may replace definition and definitionDigest. Every other
-- committed column stays frozen, and a row that is not a draft — including
-- rows already stored as PUBLISHED — still changes only status and publishedAt.
-- Replaces the function from 20270101230000_workflow_tables. That migration,
-- its columns, and its rows are left in place. The trigger name is unchanged.
CREATE OR REPLACE FUNCTION workflow_versions_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status = 'draft' AND NEW.status = 'draft' THEN
    IF to_jsonb(NEW) - 'definition' - 'definitionDigest'
       IS DISTINCT FROM
       to_jsonb(OLD) - 'definition' - 'definitionDigest' THEN
      RAISE EXCEPTION 'WorkflowVersion is immutable';
    END IF;
  ELSIF to_jsonb(NEW) - 'status' - 'publishedAt'
        IS DISTINCT FROM
        to_jsonb(OLD) - 'status' - 'publishedAt' THEN
    RAISE EXCEPTION 'WorkflowVersion is immutable';
  END IF;
  RETURN NEW;
END;
$$;
