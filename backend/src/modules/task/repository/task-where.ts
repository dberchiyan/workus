import { Prisma } from '../../../generated/prisma/client';
import type { TaskBoardCriteria } from '../service/filter/task-board.criteria';
import { TaskColumn } from '../service/task-column';

/** Tasks assigned to the user or linked to the user's employee record. */
export const visibleTo = (userId: string): Prisma.TaskWhereInput => ({
    OR: [{ assignees: { some: { userId } } }, { linkedEmployee: { is: { userId } } }],
});

/** The board's filters as SQL (the board ranks each column in one query — Prisma cannot). */
export const boardFilterSql = (criteria: TaskBoardCriteria): Prisma.Sql => {
    const parts: Prisma.Sql[] = [
        Prisma.sql`(t.board_column <> ${TaskColumn.DONE} OR t.done_at >= ${criteria.doneSince})`,
    ];
    if (!criteria.isViewerAdmin) {
        parts.push(Prisma.sql`(
            EXISTS (SELECT 1 FROM task_assignees a
                    WHERE a.task_id = t.id AND a.organisation_id = t.organisation_id
                      AND a.user_id = ${criteria.viewerUserId}::uuid)
            OR EXISTS (SELECT 1 FROM employees e
                       WHERE e.id = t.linked_employee_id AND e.organisation_id = t.organisation_id
                         AND e.user_id = ${criteria.viewerUserId}::uuid))`);
    }
    if (criteria.assigneeUserId) {
        parts.push(Prisma.sql`EXISTS (SELECT 1 FROM task_assignees a
                                     WHERE a.task_id = t.id AND a.organisation_id = t.organisation_id
                                       AND a.user_id = ${criteria.assigneeUserId}::uuid)`);
    }
    if (criteria.linkedEmployeeId) {
        parts.push(Prisma.sql`t.linked_employee_id = ${criteria.linkedEmployeeId}::uuid`);
    }
    if (criteria.priority) {
        parts.push(Prisma.sql`t.priority = ${criteria.priority}`);
    }
    if (criteria.isOverdue) {
        parts.push(Prisma.sql`t.due_at < ${criteria.today}::date AND t.board_column <> ${TaskColumn.DONE}`);
    }
    return Prisma.join(parts, ' AND ');
};
