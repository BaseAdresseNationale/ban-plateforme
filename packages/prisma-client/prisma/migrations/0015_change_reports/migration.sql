-- [REPORT-02] Proposals are separate from BAN entities and never apply themselves.
BEGIN;

CREATE TABLE ban.report_source (
  id text PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 128),
  label text NOT NULL CHECK (length(label) BETWEEN 1 AND 255),
  active boolean NOT NULL DEFAULT true
);
CREATE TABLE ban.report_token (
  token_hash text PRIMARY KEY CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  source_id text NOT NULL REFERENCES ban.report_source(id),
  permissions text[] NOT NULL CHECK (permissions <@ ARRAY['submit','read']::text[]),
  active boolean NOT NULL DEFAULT true
);
CREATE TABLE ban.report_import (
  id uuid PRIMARY KEY,
  source_id text NOT NULL REFERENCES ban.report_source(id),
  format text NOT NULL CHECK (format IN ('csv','json','ndjson')),
  payload text NOT NULL CHECK (octet_length(payload) <= 20971520),
  payload_hash text NOT NULL,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','processing','success','partial','error')),
  total integer NOT NULL DEFAULT 0,
  accepted integer NOT NULL DEFAULT 0,
  errors jsonb NOT NULL DEFAULT '[]',
  received_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  dispatched_at timestamptz
);

CREATE TABLE ban.address_s (
  id uuid PRIMARY KEY,
  import_id uuid NOT NULL REFERENCES ban.report_import(id),
  source_id text NOT NULL REFERENCES ban.report_source(id),
  type text NOT NULL DEFAULT 'address' CHECK (type = 'address'),
  target_id uuid NOT NULL,
  district_id uuid NOT NULL,
  operation text NOT NULL CHECK (operation IN ('create','update','disable')),
  status text NOT NULL CHECK (status IN ('pending','obsolete','conflict')),
  author text CHECK (author IS NULL OR length(author) <= 1024),
  external_ref text CHECK (external_ref IS NULL OR length(external_ref) BETWEEN 1 AND 255),
  reported_at timestamptz,
  received_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  changes jsonb NOT NULL CHECK (jsonb_typeof(changes) = 'object'),
  submitted_changes jsonb NOT NULL CHECK (jsonb_typeof(submitted_changes) = 'object'),
  base jsonb,
  proposal jsonb,
  position_mode text CHECK (position_mode IS NULL OR position_mode IN ('main','all')),
  input_hash text NOT NULL
);
CREATE TABLE ban.common_toponym_s (LIKE ban.address_s INCLUDING ALL);
ALTER TABLE ban.common_toponym_s DROP CONSTRAINT address_s_type_check;
ALTER TABLE ban.common_toponym_s ALTER COLUMN type SET DEFAULT 'toponym';
ALTER TABLE ban.common_toponym_s ADD CHECK (type = 'toponym');
ALTER TABLE ban.common_toponym_s ADD FOREIGN KEY (import_id) REFERENCES ban.report_import(id);
ALTER TABLE ban.common_toponym_s ADD FOREIGN KEY (source_id) REFERENCES ban.report_source(id);
CREATE TABLE ban.district_s (LIKE ban.address_s INCLUDING ALL);
ALTER TABLE ban.district_s DROP CONSTRAINT address_s_type_check;
ALTER TABLE ban.district_s ALTER COLUMN type SET DEFAULT 'district';
ALTER TABLE ban.district_s ADD CHECK (type = 'district');
ALTER TABLE ban.district_s ADD FOREIGN KEY (import_id) REFERENCES ban.report_import(id);
ALTER TABLE ban.district_s ADD FOREIGN KEY (source_id) REFERENCES ban.report_source(id);

CREATE VIEW ban.change_report AS
  SELECT * FROM ban.address_s UNION ALL
  SELECT * FROM ban.common_toponym_s UNION ALL SELECT * FROM ban.district_s;

CREATE TABLE ban.report_reference (
  source_id text NOT NULL REFERENCES ban.report_source(id),
  external_ref text NOT NULL,
  report_id uuid NOT NULL,
  type text NOT NULL CHECK (type IN ('district','toponym','address')),
  input_hash text NOT NULL,
  PRIMARY KEY (source_id, external_ref)
);
CREATE TABLE ban.report_recheck (
  type text NOT NULL CHECK (type IN ('district','toponym','address')),
  target_id uuid NOT NULL,
  PRIMARY KEY (type,target_id)
);
CREATE TABLE ban.report_projection (
  id uuid PRIMARY KEY,
  queued_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE ban.report_export (
  id uuid PRIMARY KEY,
  source_id text NOT NULL REFERENCES ban.report_source(id),
  export_type text NOT NULL CHECK (export_type IN ('full','diff')),
  departments text[] NOT NULL CHECK (cardinality(departments) BETWEEN 1 AND 10),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','processing','success','error')),
  report jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  dispatched_at timestamptz
);
CREATE INDEX report_import_dispatch ON ban.report_import(received_at) WHERE dispatched_at IS NULL;
CREATE INDEX report_export_dispatch ON ban.report_export(created_at) WHERE dispatched_at IS NULL;

DO $indexes$
DECLARE name text;
BEGIN
  FOREACH name IN ARRAY ARRAY['address_s','common_toponym_s','district_s'] LOOP
    EXECUTE format('CREATE INDEX ON ban.%I(district_id,status,id)',name);
    EXECUTE format('CREATE INDEX ON ban.%I(target_id) WHERE status <> ''obsolete''',name);
  END LOOP;
END;
$indexes$;

-- Canonical business data, shared by writer and exporter in their own snapshots.
CREATE FUNCTION ban.report_point(value jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE AS $point$
  SELECT CASE WHEN value IS NULL OR value = 'null'::jsonb THEN NULL ELSE
    jsonb_build_object('type','Point','coordinates',jsonb_build_array(
      (value #>> '{coordinates,0}')::double precision,
      (value #>> '{coordinates,1}')::double precision)) END;
$point$;
CREATE FUNCTION ban.report_positions(value jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE AS $positions$
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'type',CASE item->>'type'
      WHEN 'entrée' THEN 'entrance' WHEN 'bâtiment' THEN 'building'
      WHEN 'cage d’escalier' THEN 'staircase identifier' WHEN 'logement' THEN 'unit identifier'
      WHEN 'service technique' THEN 'utility service' WHEN 'délivrance postale' THEN 'postal delivery'
      WHEN 'parcelle' THEN 'parcel' WHEN 'autre' THEN 'other'
      ELSE item->>'type' END,
    'geometry',ban.report_point(item->'geometry')) ORDER BY ordinal),'[]'::jsonb)
  FROM jsonb_array_elements(COALESCE(value,'[]'::jsonb)) WITH ORDINALITY AS p(item,ordinal);
$positions$;
CREATE FUNCTION ban.report_postal_codes(value jsonb) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE AS $postal$
DECLARE item jsonb; result jsonb := '[]'::jsonb;
BEGIN
  IF value IS NULL OR value = 'null'::jsonb THEN RETURN result; END IF;
  IF jsonb_typeof(value) = 'string' THEN RETURN jsonb_build_array(value); END IF;
  IF jsonb_typeof(value) = 'array' THEN
    FOR item IN SELECT * FROM jsonb_array_elements(value) LOOP
      result := result || ban.report_postal_codes(item);
    END LOOP;
  END IF;
  RETURN result;
END;
$postal$;

CREATE FUNCTION ban.report_current_entity(p_type text,p_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE AS $current$
DECLARE value jsonb; metadata jsonb;
BEGIN
  IF p_type = 'district' THEN
    SELECT jsonb_build_object('id',id,'status',CASE WHEN "isActive" THEN 'active' ELSE 'disabled' END,
      'labels',to_jsonb(labels),'inseeCode',meta #>> '{insee,cog}',
      'updatedAt',to_char("updateDate" AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')),meta INTO value,metadata
    FROM ban.district WHERE id = p_id;
  ELSIF p_type = 'toponym' THEN
    SELECT jsonb_build_object('id',id,'status',CASE WHEN "isActive" THEN 'active' ELSE 'disabled' END,
      'labels',to_jsonb(labels),'districtID',"districtID",'geometry',ban.report_point(geometry),
      'updatedAt',to_char("updateDate" AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')),meta INTO value,metadata
    FROM ban.common_toponym WHERE id = p_id;
  ELSIF p_type = 'address' THEN
    SELECT jsonb_build_object('id',id,'status',CASE WHEN "isActive" THEN 'active' ELSE 'disabled' END,
      'labels',to_jsonb(labels),'districtID',"districtID",'mainToponymID',"mainCommonToponymID",
      'secondaryToponymIDs',to_jsonb("secondaryCommonToponymIDs"),'number',number,'suffix',suffix,
      'certified',COALESCE(certified,false),'positions',ban.report_positions(to_jsonb(positions)),
      'postalCodes',ban.report_postal_codes(meta #> '{laPoste,codePostal}'),
      'updatedAt',to_char("updateDate" AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')),meta INTO value,metadata
    FROM ban.address WHERE id = p_id;
  ELSE RAISE EXCEPTION 'Unknown report entity type'; END IF;
  IF metadata #>> '{ban,oldDistrict,id}' IS NOT NULL THEN
    value := value || jsonb_build_object('historicalDistrictID', metadata #>> '{ban,oldDistrict,id}');
  END IF;
  IF metadata #>> '{ban,oldDistrict,code}' IS NOT NULL THEN
    value := value || jsonb_build_object('historicalInseeCode', metadata #>> '{ban,oldDistrict,code}');
  END IF;
  RETURN value;
END;
$current$;

CREATE FUNCTION ban.queue_report_recheck() RETURNS trigger LANGUAGE plpgsql AS $queue$
DECLARE kind text := CASE TG_TABLE_NAME WHEN 'common_toponym' THEN 'toponym'
  WHEN 'district' THEN 'district' ELSE 'address' END;
  changed uuid := CASE WHEN TG_OP = 'DELETE' THEN OLD.id ELSE NEW.id END;
BEGIN
  INSERT INTO ban.report_recheck(type,target_id) VALUES (kind,changed) ON CONFLICT DO NOTHING;
  IF kind <> 'address' THEN
    INSERT INTO ban.report_recheck(type,target_id)
      SELECT DISTINCT r.type,r.target_id FROM ban.change_report r WHERE r.status <> 'obsolete'
      AND (r.district_id = changed OR r.proposal->>'mainToponymID' = changed::text
        OR r.proposal->'secondaryToponymIDs' ? changed::text)
      ON CONFLICT DO NOTHING;
  END IF;
  RETURN NULL;
END;
$queue$;
CREATE TRIGGER report_address_changed AFTER INSERT OR UPDATE OR DELETE ON ban.address
  FOR EACH ROW EXECUTE FUNCTION ban.queue_report_recheck();
CREATE TRIGGER report_toponym_changed AFTER INSERT OR UPDATE OR DELETE ON ban.common_toponym
  FOR EACH ROW EXECUTE FUNCTION ban.queue_report_recheck();
CREATE TRIGGER report_district_changed AFTER INSERT OR UPDATE OR DELETE ON ban.district
  FOR EACH ROW EXECUTE FUNCTION ban.queue_report_recheck();

CREATE FUNCTION ban.protect_report_proposal() RETURNS trigger LANGUAGE plpgsql AS $immutable$
BEGIN
  IF (to_jsonb(NEW) - ARRAY['status','proposal','revision','updated_at'])
      IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status','proposal','revision','updated_at']) THEN
    RAISE EXCEPTION 'Report proposals are immutable';
  END IF;
  RETURN NEW;
END;
$immutable$;
CREATE TRIGGER immutable_address_report BEFORE UPDATE ON ban.address_s
  FOR EACH ROW EXECUTE FUNCTION ban.protect_report_proposal();
CREATE TRIGGER immutable_toponym_report BEFORE UPDATE ON ban.common_toponym_s
  FOR EACH ROW EXECUTE FUNCTION ban.protect_report_proposal();
CREATE TRIGGER immutable_district_report BEFORE UPDATE ON ban.district_s
  FOR EACH ROW EXECUTE FUNCTION ban.protect_report_proposal();
COMMIT;
