ALTER TABLE "notifications" DROP CONSTRAINT "ck_notifications_subject_type";
DELETE FROM "notifications" WHERE "subject_type" = 'task';
ALTER TABLE "notifications" ADD CONSTRAINT "ck_notifications_subject_type"
    CHECK ("subject_type" IN ('time_off_request'));
ALTER TABLE "notifications" DROP CONSTRAINT "ck_notifications_type";
ALTER TABLE "notifications" ADD CONSTRAINT "ck_notifications_type"
    CHECK ("type" IN ('TIME_OFF_REQUESTED', 'TIME_OFF_APPROVED', 'TIME_OFF_REJECTED',
                      'TIME_OFF_CANCELED', 'TIME_OFF_WITHDRAWN', 'TIME_OFF_ASSIGNED',
                      'TIME_OFF_COMMENTED', 'TIME_OFF_REMINDER'));

DROP TABLE "task_comments";
DROP TABLE "task_assignees";
DROP TABLE "tasks";
