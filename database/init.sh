#!/bin/sh
set -eu
export LC_ALL=C

# Only public demo bootstrap values use sqlcmd substitution. Restrict its alphabet.
for value in "$BOOKING_API_PASSWORD" "$BOOKING_WORKER_PASSWORD"; do
  case "$value" in ""|*[!a-zA-Z0-9_!.-]*) echo "Invalid booking DB password alphabet" >&2; exit 1 ;; esac
done

plan=$(mktemp)
trap 'rm -f "$plan"' EXIT
cat > "$plan" <<'SQL'
:On Error exit
USE master;
GO
DECLARE @lock int;
EXEC @lock=sys.sp_getapplock @Resource='booking.schema.migrations',
 @LockMode='Exclusive', @LockOwner='Session', @LockTimeout=120000;
IF @lock<0 THROW 51451,'Could not acquire the Booking migration lock.',1;
GO
IF DB_ID('BookingLab') IS NULL CREATE DATABASE BookingLab;
GO
USE BookingLab;
GO
SET NOCOUNT ON;
SET XACT_ABORT ON;
SET ANSI_NULLS ON;
SET ANSI_PADDING ON;
SET ANSI_WARNINGS ON;
SET ARITHABORT ON;
SET CONCAT_NULL_YIELDS_NULL ON;
SET QUOTED_IDENTIFIER ON;
SET NUMERIC_ROUNDABORT OFF;
IF OBJECT_ID('dbo.BookingSchemaMigration','U') IS NULL
 CREATE TABLE dbo.BookingSchemaMigration(
  Version char(2) NOT NULL PRIMARY KEY, FileName varchar(128) NOT NULL,
  Digest char(64) NOT NULL, AppliedAt datetime2 NOT NULL DEFAULT SYSUTCDATETIME());
CREATE TABLE #BookingMigration(Apply bit NOT NULL);
GO
SQL

# The connection owns the lock until sqlcmd exits, including between GO batches.
# Migrations are immutable; the two idempotent demo seed scripts run separately.
for file in /database/[0-9][0-9]-*.sql; do
  name=${file##*/}
  case "$name" in
    06-demo-catalog.sql|07-expanded-catalog.sql) continue ;;
    *[!a-z0-9.-]*) echo "Invalid migration filename: $name" >&2; exit 1 ;;
  esac
  version=${name%%-*}
  hash=$(sha256sum "$file")
  hash=${hash%% *}
  transactional=1
  # The guarded database-level CHANGE_TRACKING setting requires autocommit.
  [ "$name" != 08-listing-index.sql ] || transactional=0
  printf "IF EXISTS(SELECT 1 FROM dbo.BookingSchemaMigration WHERE Version='%s' AND (Digest<>'%s' OR FileName<>'%s'))\n" "$version" "$hash" "$name" >> "$plan"
  cat >> "$plan" <<'SQL'
 THROW 51452,'An applied Booking migration changed. Add a new migration instead.',1;
DELETE FROM #BookingMigration;
SQL
  printf "INSERT #BookingMigration SELECT CASE WHEN EXISTS(SELECT 1 FROM dbo.BookingSchemaMigration WHERE Version='%s') THEN 0 ELSE 1 END;\n" "$version" >> "$plan"
  if [ "$transactional" = 1 ]; then
    printf 'IF EXISTS(SELECT 1 FROM #BookingMigration WHERE Apply=1) BEGIN TRAN;\n' >> "$plan"
  fi
  printf 'GO\n' >> "$plan"
  awk -f /database/migration-batches.awk "$file" >> "$plan"
  printf "IF EXISTS(SELECT 1 FROM #BookingMigration WHERE Apply=1)\nBEGIN\n INSERT dbo.BookingSchemaMigration(Version,FileName,Digest) VALUES('%s','%s','%s');\n" "$version" "$name" "$hash" >> "$plan"
  if [ "$transactional" = 1 ]; then
    printf ' COMMIT;\n' >> "$plan"
  fi
  printf " PRINT 'Applied Booking migration %s';\nEND;\nGO\n" "$name" >> "$plan"
done

cat >> "$plan" <<'SQL'
:r /database/06-demo-catalog.sql
:r /database/07-expanded-catalog.sql
:r /database/permissions.sql
SQL
/opt/mssql-tools18/bin/sqlcmd -S sql -U sa -C -I -b -f 65001 -i "$plan"
