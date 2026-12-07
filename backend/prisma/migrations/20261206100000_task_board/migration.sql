CREATE TABLE "tasks" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "organisation_id" UUID NOT NULL,
    "title" VARCHAR(200) NOT NULL,
    "description" JSONB,
    "priority" VARCHAR(16) NOT NULL,
    "board_column" VARCHAR(16) NOT NULL,
    "rank" VARCHAR(64) COLLATE "C" NOT NULL,
    "due_at" DATE,
    "done_at" TIMESTAMPTZ(3),
    "linked_employee_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "created_by" UUID NOT NULL,
    "updated_by" UUID,
    "version" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "pk_tasks" PRIMARY KEY ("id")
);

CREATE TABLE "task_assignees" (
    "organisation_id" UUID NOT NULL,
    "task_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID,

    CONSTRAINT "pk_task_assignees" PRIMARY KEY ("task_id","user_id")
);

CREATE TABLE "task_comments" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "organisation_id" UUID NOT NULL,
    "task_id" UUID NOT NULL,
    "author_id" UUID NOT NULL,
    "body" VARCHAR(1000) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "edited_at" TIMESTAMPTZ(3),

    CONSTRAINT "pk_task_comments" PRIMARY KEY ("id")
);

CREATE INDEX "idx_tasks_organisation_id_linked_employee_id" ON "tasks"("organisation_id", "linked_employee_id");

CREATE INDEX "idx_tasks_organisation_id_created_by" ON "tasks"("organisation_id", "created_by");

CREATE INDEX "idx_tasks_due_at" ON "tasks"("due_at");

CREATE UNIQUE INDEX "uq_tasks_organisation_id_id" ON "tasks"("organisation_id", "id");

ALTER TABLE "tasks" ADD CONSTRAINT "uq_tasks_organisation_id_board_column_rank"
    UNIQUE ("organisation_id", "board_column", "rank") DEFERRABLE INITIALLY IMMEDIATE;

CREATE INDEX "idx_task_assignees_organisation_id_user_id" ON "task_assignees"("organisation_id", "user_id");

CREATE INDEX "idx_task_assignees_organisation_id_task_id" ON "task_assignees"("organisation_id", "task_id");

CREATE INDEX "idx_task_comments_organisation_id_task_id_created_at" ON "task_comments"("organisation_id", "task_id", "created_at");

CREATE INDEX "idx_task_comments_organisation_id_author_id" ON "task_comments"("organisation_id", "author_id");

ALTER TABLE "tasks" ADD CONSTRAINT "fk_tasks_organisation_id" FOREIGN KEY ("organisation_id") REFERENCES "organisations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "tasks" ADD CONSTRAINT "fk_tasks_linked_employee_id" FOREIGN KEY ("organisation_id", "linked_employee_id") REFERENCES "employees"("organisation_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "tasks" ADD CONSTRAINT "fk_tasks_created_by" FOREIGN KEY ("organisation_id", "created_by") REFERENCES "users"("organisation_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "task_assignees" ADD CONSTRAINT "fk_task_assignees_organisation_id" FOREIGN KEY ("organisation_id") REFERENCES "organisations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "task_assignees" ADD CONSTRAINT "fk_task_assignees_task_id" FOREIGN KEY ("organisation_id", "task_id") REFERENCES "tasks"("organisation_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "task_assignees" ADD CONSTRAINT "fk_task_assignees_user_id" FOREIGN KEY ("organisation_id", "user_id") REFERENCES "users"("organisation_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "task_comments" ADD CONSTRAINT "fk_task_comments_organisation_id" FOREIGN KEY ("organisation_id") REFERENCES "organisations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "task_comments" ADD CONSTRAINT "fk_task_comments_task_id" FOREIGN KEY ("organisation_id", "task_id") REFERENCES "tasks"("organisation_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "task_comments" ADD CONSTRAINT "fk_task_comments_author_id" FOREIGN KEY ("organisation_id", "author_id") REFERENCES "users"("organisation_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "tasks" ADD CONSTRAINT "ck_tasks_priority" CHECK ("priority" IN ('LOW', 'MEDIUM', 'HIGH', 'URGENT'));
ALTER TABLE "tasks" ADD CONSTRAINT "ck_tasks_board_column"
    CHECK ("board_column" IN ('BACKLOG', 'UP_NEXT', 'IN_PROGRESS', 'REVIEW', 'DONE'));
ALTER TABLE "tasks" ADD CONSTRAINT "ck_tasks_done_at" CHECK (("board_column" = 'DONE') = ("done_at" IS NOT NULL));
ALTER TABLE "tasks" ADD CONSTRAINT "ck_tasks_title" CHECK (char_length(btrim("title")) > 0);
ALTER TABLE "tasks" ADD CONSTRAINT "ck_tasks_rank" CHECK ("rank" ~ '^[0-9a-z]*[1-9a-z]$');
ALTER TABLE "tasks" ADD CONSTRAINT "ck_tasks_description"
    CHECK ("description" IS NULL OR jsonb_typeof("description") = 'object');
ALTER TABLE "task_comments" ADD CONSTRAINT "ck_task_comments_body" CHECK (char_length(btrim("body")) > 0);

ALTER TABLE "audit_events" DROP CONSTRAINT "ck_audit_events_action";
ALTER TABLE "audit_events" ADD CONSTRAINT "ck_audit_events_action"
    CHECK ("action" IN ('employee.created', 'employee.updated', 'employee.terminated',
                        'employee.termination_canceled', 'review.created', 'review.updated',
                        'review.deleted', 'time_off_request.created', 'time_off_request.approved',
                        'time_off_request.rejected', 'time_off_request.canceled',
                        'time_off_request.updated', 'holiday.created', 'holiday.updated',
                        'holiday.deleted', 'organisation.created', 'organisation.updated',
                        'organisation.approved', 'organisation.rejected',
                        'organisation.plan_changed',
                        'user.role_changed', 'user.created', 'user.updated',
                        'department.created', 'department.updated', 'department.deleted',
                        'position.created', 'position.updated', 'position.deleted',
                        'task.created', 'task.updated', 'task.moved', 'task.deleted',
                        'auth.signed_in', 'auth.sign_in_failed',
                        'auth.sign_in_refused', 'auth.signed_out', 'auth.password_changed',
                        'auth.password_reset', 'auth.session_ended', 'auth.other_sessions_ended',
                        'auth.session_evicted', 'auth.sessions_ended_on_termination',
                        'auth.sign_in_locked'));
ALTER TABLE "audit_events" DROP CONSTRAINT "ck_audit_events_target_type";
ALTER TABLE "audit_events" ADD CONSTRAINT "ck_audit_events_target_type"
    CHECK ("target_type" IN ('employee', 'review', 'time_off_request', 'holiday', 'user',
                             'organisation', 'department', 'position', 'task'));

ALTER TABLE "notifications" DROP CONSTRAINT "ck_notifications_type";
ALTER TABLE "notifications" ADD CONSTRAINT "ck_notifications_type"
    CHECK ("type" IN ('TIME_OFF_REQUESTED', 'TIME_OFF_APPROVED', 'TIME_OFF_REJECTED',
                      'TIME_OFF_CANCELED', 'TIME_OFF_WITHDRAWN', 'TIME_OFF_ASSIGNED',
                      'TIME_OFF_COMMENTED', 'TIME_OFF_REMINDER',
                      'TASK_ASSIGNED', 'TASK_IN_REVIEW', 'TASK_DUE_TOMORROW'));
ALTER TABLE "notifications" DROP CONSTRAINT "ck_notifications_subject_type";
ALTER TABLE "notifications" ADD CONSTRAINT "ck_notifications_subject_type"
    CHECK ("subject_type" IN ('time_off_request', 'task'));
