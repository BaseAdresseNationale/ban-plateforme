-- Minimal BAN business tables for the disposable change-report integration suite.
-- No existing application schema or personal database is used by this fixture.
CREATE SCHEMA ban;
CREATE TABLE ban.district (
  id uuid PRIMARY KEY,
  labels jsonb[] NOT NULL DEFAULT '{}',
  meta jsonb,
  "updateDate" timestamptz,
  "isActive" boolean NOT NULL DEFAULT true
);
CREATE TABLE ban.common_toponym (
  id uuid PRIMARY KEY,
  "districtID" uuid NOT NULL,
  labels jsonb[] NOT NULL DEFAULT '{}',
  geometry jsonb,
  meta jsonb,
  "updateDate" timestamptz,
  "isActive" boolean NOT NULL DEFAULT true
);
CREATE TABLE ban.address (
  id uuid PRIMARY KEY,
  "districtID" uuid NOT NULL,
  "mainCommonToponymID" uuid NOT NULL,
  "secondaryCommonToponymIDs" uuid[] NOT NULL DEFAULT '{}',
  number integer NOT NULL,
  suffix text,
  labels jsonb[] NOT NULL DEFAULT '{}',
  certified boolean NOT NULL DEFAULT false,
  positions jsonb[] NOT NULL DEFAULT '{}',
  meta jsonb,
  "updateDate" timestamptz,
  "isActive" boolean NOT NULL DEFAULT true
);
