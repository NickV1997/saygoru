BEGIN;
ALTER TABLE user_devices ADD COLUMN "runHost" boolean NOT NULL DEFAULT false,
  ADD COLUMN "runnerSeenAt" timestamp(3);
ALTER TABLE runs ADD COLUMN "executionDeviceId" text REFERENCES user_devices(id) DEFERRABLE INITIALLY DEFERRED;
CREATE INDEX "runs_executionDeviceId_status_wakeAt_idx" ON runs ("executionDeviceId", status, "wakeAt");

-- Snapshot placement once, on every creation path including routines and handoffs.
CREATE FUNCTION team_place_run() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  SELECT d.id INTO NEW."executionDeviceId" FROM bots b JOIN user_devices d ON d.id=b."userDeviceId"
    WHERE b.id=NEW."botId" AND b."userId"=NEW."userId" AND d."userId"=NEW."userId" AND d."runHost";
  RETURN NEW;
END $$;
CREATE TRIGGER team_place_run BEFORE INSERT ON runs FOR EACH ROW EXECUTE FUNCTION team_place_run();

-- Each row commits with the source change. The account is part of the hashed envelope.
CREATE TABLE team_history (
  "userId" text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  seq bigint NOT NULL,
  previous text NOT NULL,
  body text NOT NULL,
  hash text NOT NULL,
  PRIMARY KEY ("userId", seq)
);
ALTER TABLE team_history ENABLE ROW LEVEL SECURITY;
CREATE POLICY team_history_read ON team_history FOR SELECT USING (
  "userId"=current_setting('app.user_id', true)
);
CREATE POLICY team_history_system ON team_history FOR SELECT USING ((SELECT app_rls_bypass()));

CREATE FUNCTION team_record_change() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  item record;
  owner_id text;
  old_hash text;
  sequence_no bigint;
  detail jsonb;
  envelope text;
BEGIN
  IF TG_OP='DELETE' THEN item := OLD; ELSE item := NEW; END IF;
  IF TG_TABLE_NAME='messages' THEN
    SELECT "userId" INTO owner_id FROM public.threads WHERE id=item."threadId" AND "temporaryBotId" IS NULL;
    detail := jsonb_build_array(item."threadId", item.seq, item.role, encode(sha256(convert_to(item.blocks::text,'UTF8')),'hex'));
  ELSIF TG_TABLE_NAME='runs' THEN
    SELECT "userId" INTO owner_id FROM public.threads WHERE id=item."threadId" AND "temporaryBotId" IS NULL;
    detail := jsonb_build_array(item."botId", item."executionDeviceId", item.status);
  ELSIF TG_TABLE_NAME='bots' THEN
    owner_id := item."userId";
    detail := jsonb_build_array(item."spaceId", item."userDeviceId", item."archivedAt",
      encode(sha256(convert_to(to_jsonb(item)::text,'UTF8')),'hex'));
  ELSIF TG_TABLE_NAME='memory_documents' THEN
    owner_id := item."userId";
    detail := jsonb_build_array(item."spaceId", item."botId", item.revision,
      encode(sha256(convert_to(item.content,'UTF8')),'hex'));
  ELSIF TG_TABLE_NAME='threads' THEN
    IF item."temporaryBotId" IS NOT NULL THEN RETURN NULL; END IF;
    owner_id := item."userId";
    detail := jsonb_build_array(item."spaceId",item."botId",item."groupId");
  ELSE
    owner_id := item."userId";
    detail := jsonb_build_array(item.platform, item."revokedAt", item."runHost");
  END IF;
  IF owner_id IS NULL OR NOT EXISTS (SELECT 1 FROM public."user" WHERE id=owner_id) THEN RETURN NULL; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(owner_id, 508154));
  SELECT seq, hash INTO sequence_no, old_hash FROM public.team_history
    WHERE "userId"=owner_id ORDER BY seq DESC LIMIT 1;
  sequence_no := coalesce(sequence_no,0)+1;
  old_hash := coalesce(old_hash, repeat('0',64));
  envelope := jsonb_build_array(1, owner_id, sequence_no::text, TG_TABLE_NAME, TG_OP, item.id, detail)::text;
  INSERT INTO public.team_history VALUES (owner_id, sequence_no, old_hash, envelope,
    encode(sha256(convert_to(old_hash || envelope,'UTF8')),'hex'));
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION team_record_change() FROM PUBLIC;
CREATE TRIGGER team_device_added AFTER INSERT ON user_devices FOR EACH ROW EXECUTE FUNCTION team_record_change();
CREATE TRIGGER team_device_revoked AFTER UPDATE OF "revokedAt" ON user_devices FOR EACH ROW
  WHEN (OLD."revokedAt" IS DISTINCT FROM NEW."revokedAt") EXECUTE FUNCTION team_record_change();
CREATE TRIGGER team_agent_added AFTER INSERT OR DELETE ON bots FOR EACH ROW EXECUTE FUNCTION team_record_change();
CREATE TRIGGER team_agent_changed AFTER UPDATE OF "userDeviceId","archivedAt",name,instructions,description ON bots FOR EACH ROW
  WHEN ((OLD."userDeviceId",OLD."archivedAt",OLD.name,OLD.instructions,OLD.description) IS DISTINCT FROM (NEW."userDeviceId",NEW."archivedAt",NEW.name,NEW.instructions,NEW.description)) EXECUTE FUNCTION team_record_change();
CREATE TRIGGER team_message_added AFTER INSERT OR DELETE ON messages FOR EACH ROW EXECUTE FUNCTION team_record_change();
CREATE TRIGGER team_message_changed AFTER UPDATE OF blocks ON messages FOR EACH ROW
  WHEN (OLD.blocks IS DISTINCT FROM NEW.blocks) EXECUTE FUNCTION team_record_change();
CREATE TRIGGER team_thread_changed AFTER INSERT OR DELETE ON threads FOR EACH ROW EXECUTE FUNCTION team_record_change();
CREATE TRIGGER team_memory_changed AFTER INSERT OR UPDATE OF content OR DELETE ON memory_documents FOR EACH ROW EXECUTE FUNCTION team_record_change();
CREATE TRIGGER team_run_added AFTER INSERT ON runs FOR EACH ROW EXECUTE FUNCTION team_record_change();
CREATE TRIGGER team_run_changed AFTER UPDATE OF status ON runs FOR EACH ROW
  WHEN (OLD.status IS DISTINCT FROM NEW.status) EXECUTE FUNCTION team_record_change();
COMMIT;
