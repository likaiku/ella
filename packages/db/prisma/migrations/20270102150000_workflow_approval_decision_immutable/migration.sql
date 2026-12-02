-- Keep the recorded decision immutable after the approval leaves pending.
-- Foreign-key cleanup may still clear nodeExecutionId.
CREATE FUNCTION workflow_approval_decision_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF lower(OLD."status") <> 'pending' AND
    (NEW."status", NEW."decidedAt", NEW."decidedByUserId", NEW."decisionNote")
    IS DISTINCT FROM
    (OLD."status", OLD."decidedAt", OLD."decidedByUserId", OLD."decisionNote")
  THEN
    RAISE EXCEPTION 'Workflow approval decision is immutable';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER workflow_approval_decision_immutable
BEFORE UPDATE ON "workflow_approvals"
FOR EACH ROW EXECUTE FUNCTION workflow_approval_decision_immutable();
