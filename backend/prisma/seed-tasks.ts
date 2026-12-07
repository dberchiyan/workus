import type { PrismaClient } from '../src/generated/prisma/client';
import { AuditAction, AuditTargetType } from '../src/modules/audit/service/audit-action';
import { taskStateSelect } from '../src/modules/task/repository/record/task.record';
import { taskCreatedChanges } from '../src/modules/task/service/task-audit';
import { TaskColumn } from '../src/modules/task/service/task-column';
import { TaskPriority } from '../src/modules/task/service/task-priority';
import { evenRanks } from '../src/modules/task/service/task-rank';

const DAY_MS = 86_400_000;

interface SeedTask {
    title: string;
    column: TaskColumn;
    priority: TaskPriority;
    dueInDays: number | null;
    assignees: ('admin' | 'second-admin' | 'employee' | 'colleague')[];
    linksNewcomer?: boolean;
    description?: string;
    doneDaysAgo?: number;
}

const TASKS: readonly SeedTask[] = [
    {
        title: 'Refresh the employee handbook',
        column: TaskColumn.BACKLOG,
        priority: TaskPriority.LOW,
        dueInDays: null,
        assignees: ['admin'],
        description: 'Bring the leave and remote work sections in line with this year’s policy.',
    },
    {
        title: 'Plan the summer team offsite',
        column: TaskColumn.BACKLOG,
        priority: TaskPriority.MEDIUM,
        dueInDays: 45,
        assignees: ['second-admin', 'colleague'],
    },
    {
        title: 'Prepare onboarding for the newest starter',
        column: TaskColumn.UP_NEXT,
        priority: TaskPriority.HIGH,
        dueInDays: 5,
        assignees: ['admin', 'employee'],
        linksNewcomer: true,
        description: 'Laptop, accounts, a buddy and the first-week plan.',
    },
    {
        title: 'Collect the laptop return forms',
        column: TaskColumn.UP_NEXT,
        priority: TaskPriority.MEDIUM,
        dueInDays: 12,
        assignees: ['second-admin'],
    },
    {
        title: 'Update next year’s holiday calendar',
        column: TaskColumn.IN_PROGRESS,
        priority: TaskPriority.MEDIUM,
        dueInDays: -3,
        assignees: ['admin'],
    },
    {
        title: 'Review the contractor agreements',
        column: TaskColumn.IN_PROGRESS,
        priority: TaskPriority.URGENT,
        dueInDays: 1,
        assignees: ['admin', 'employee'],
    },
    {
        title: 'Draft the remote work policy',
        column: TaskColumn.REVIEW,
        priority: TaskPriority.HIGH,
        dueInDays: -1,
        assignees: ['employee', 'colleague'],
        description: 'A first draft for the admins to review: core hours, equipment and expenses.',
    },
    {
        title: 'Run the engagement survey',
        column: TaskColumn.DONE,
        priority: TaskPriority.LOW,
        dueInDays: -6,
        assignees: ['colleague'],
        doneDaysAgo: 4,
    },
];

const paragraph = (text: string) => ({
    type: 'doc',
    content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
});

/**
 * A handful of tasks in every column, some overdue and one due tomorrow, given to the first
 * admins and the first active employees in seed order (the showcase employee among them); each
 * with its "created" history. Only for a company without tasks yet, so a re-seed adds none.
 */
export const seedTasks = async (
    prisma: PrismaClient,
    organisationId: string,
    adminUserIds: readonly string[],
    employeeUserIds: readonly string[],
): Promise<number> => {
    if ((await prisma.task.count({ where: { organisationId } })) > 0 || adminUserIds.length === 0) {
        return 0;
    }
    const now = new Date();
    const today = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    const employed = await prisma.employee.findMany({
        where: {
            organisationId,
            userId: { in: [...employeeUserIds] },
            OR: [{ terminatedAt: null }, { terminatedAt: { gt: today } }],
        },
        select: { id: true, userId: true, startsAt: true },
        take: employeeUserIds.length,
    });
    const byOrder = employeeUserIds.flatMap((userId) => employed.filter((employee) => employee.userId === userId));
    const newcomer = employed.toSorted((left, right) => right.startsAt.getTime() - left.startsAt.getTime())[0];
    const people = {
        admin: adminUserIds[0],
        'second-admin': adminUserIds[1] ?? adminUserIds[0],
        employee: byOrder[0]?.userId ?? adminUserIds[0],
        colleague: byOrder[1]?.userId ?? adminUserIds[0],
    };
    const creator = adminUserIds[0] ?? '';
    let created = 0;
    for (const column of Object.values(TaskColumn)) {
        const tasks = TASKS.filter((task) => task.column === column);
        const ranks = evenRanks(tasks.length);
        for (const [index, task] of tasks.entries()) {
            const { id } = await prisma.task.create({
                data: {
                    organisationId,
                    title: task.title,
                    priority: task.priority,
                    boardColumn: task.column,
                    rank: ranks[index] ?? 'i',
                    dueAt: task.dueInDays === null ? null : new Date(today.getTime() + task.dueInDays * DAY_MS),
                    doneAt: task.doneDaysAgo === undefined ? null : new Date(now.getTime() - task.doneDaysAgo * DAY_MS),
                    ...(task.description ? { description: paragraph(task.description) } : {}),
                    linkedEmployeeId: task.linksNewcomer ? (newcomer?.id ?? null) : null,
                    createdBy: creator,
                },
                select: { id: true },
            });
            const assignees = [...new Set(task.assignees.map((who) => people[who]))].flatMap((userId) =>
                userId ? [userId] : [],
            );
            await prisma.taskAssignee.createMany({
                data: assignees.map((userId) => ({ organisationId, taskId: id, userId, createdBy: creator })),
            });
            const state = await prisma.task.findUniqueOrThrow({ where: { id }, select: taskStateSelect });
            await prisma.auditEvent.create({
                data: {
                    organisationId,
                    action: AuditAction.TASK_CREATED,
                    actorUserId: creator,
                    targetType: AuditTargetType.TASK,
                    targetId: id,
                    targetLabel: task.title,
                    changes: taskCreatedChanges(state),
                    traceId: 'seed-tasks',
                },
                select: { id: true },
            });
            created += 1;
        }
    }
    return created;
};
