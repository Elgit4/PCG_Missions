-- Retire capability grants for owner-removed standalone modules.
-- Preserve the capability catalogue rows and historical role_capability rows;
-- authorization checks require capability.is_active = 1 and will fail closed.
-- This migration follows the shared Arkesel foundation migrations 0050 and 0051.

CREATE TABLE product_scope_v52_guard (
  ok INTEGER NOT NULL CHECK (ok = 1)
);

INSERT INTO product_scope_v52_guard (ok)
SELECT CASE WHEN
  (SELECT schema_version FROM app_meta WHERE id = 1) = 51
  AND (SELECT environment FROM app_meta WHERE id = 1) IN ('non-production', 'production')
  AND (SELECT COUNT(*) FROM role WHERE code IN (
    'admin_pastor', 'coordinator', 'team_leader',
    'field_worker', 'follow_up_volunteer', 'prayer_intercessor'
  ) AND is_active = 1) = 6
  AND (SELECT COUNT(*) FROM capability WHERE code IN (
    'announcement.create.scoped',
    'announcement.publish.scoped',
    'announcement.read.scoped',
    'announcements.manage',
    'announcements.read',
    'area.manage',
    'area.read',
    'calendar.manage.scoped',
    'calendar.read.scoped',
    'calendar.manage',
    'calendar.read',
    'content.manage.draft',
    'content.publish',
    'content.manage',
    'event.registration.manage.scoped',
    'report.export.scoped',
    'report.read.scoped',
    'report.review.scoped',
    'report.submit.scoped'
  )) = 19
THEN 1 ELSE 0 END;

UPDATE capability
SET is_active = 0
WHERE code IN (
  'announcement.create.scoped',
  'announcement.publish.scoped',
  'announcement.read.scoped',
  'announcements.manage',
  'announcements.read',
  'area.manage',
  'area.read',
  'calendar.manage.scoped',
  'calendar.read.scoped',
  'calendar.manage',
  'calendar.read',
  'content.manage.draft',
  'content.publish',
  'content.manage',
    'event.registration.manage.scoped',
  'report.export.scoped',
  'report.read.scoped',
  'report.review.scoped',
  'report.submit.scoped'
);

UPDATE app_meta
SET schema_version = 52
WHERE id = 1 AND schema_version = 51;

DELETE FROM product_scope_v52_guard;
DROP TABLE product_scope_v52_guard;
