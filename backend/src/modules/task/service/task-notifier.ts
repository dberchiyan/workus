import { Injectable } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { Transactional } from '@nestjs-cls/transactional';
import { InjectPinoLogger, PinoLogger } from 'nestjs-pino';

import { isoDay } from '../../../common/time/iso-day';
import { todayUtc } from '../../../common/time/today-utc';
import { DAY_MS } from '../../../common/time/units';
import { type Notice, NotificationService } from '../../notification/service/notification.service';
import { NotificationSubjectType, NotificationType } from '../../notification/service/notification-type';
import type { TaskNoticeRecord } from '../repository/record/task.record';
import { TaskRepository } from '../repository/task.repository';
import type { JobRun } from './task.types';

const DUE_REMINDER_JOB = 'task-due-reminders';

/** DATA-40: tasks read and notified per batch; a run pages through every task due tomorrow batch by batch. */
const DUE_REMINDER_BATCH = 500;

const taskNotice = (
    task: TaskNoticeRecord,
    type: NotificationType,
    actorUserId: string | null,
    recipientUserIds: readonly string[],
): Notice => ({
    organisationId: task.organisationId,
    type,
    actorUserId,
    recipientUserIds,
    subject: { type: NotificationSubjectType.TASK, id: task.id },
    params: { title: task.title, dueAt: task.dueAt ? isoDay(task.dueAt) : null },
});

/**
 * CORE-17: tells people about tasks through the bell (task → notification, never back). Called
 * inside the change's transaction, so a notice never outlives a change that rolled back; the
 * notification service never tells the actor.
 */
@Injectable()
export class TaskNotifier {
    constructor(
        private readonly taskRepository: TaskRepository,
        private readonly notificationService: NotificationService,
        @InjectPinoLogger(TaskNotifier.name) private readonly logger: PinoLogger,
    ) {}

    /** "Assigned to you" for people newly given the task. */
    async notifyAssigned(
        organisationId: string,
        taskId: string,
        recipientUserIds: readonly string[],
        actorUserId: string,
    ): Promise<void> {
        const task = await this.taskRepository.findNotice(organisationId, taskId);
        if (!task || recipientUserIds.length === 0) {
            return;
        }
        await this.notificationService.send([
            taskNotice(task, NotificationType.TASK_ASSIGNED, actorUserId, recipientUserIds),
        ]);
    }

    /** "Waiting for your review" for the task's creator. */
    async notifyInReview(
        organisationId: string,
        taskId: string,
        creatorUserId: string,
        actorUserId: string,
    ): Promise<void> {
        const task = await this.taskRepository.findNotice(organisationId, taskId);
        if (!task) {
            return;
        }
        await this.notificationService.send([
            taskNotice(task, NotificationType.TASK_IN_REVIEW, actorUserId, [creatorUserId]),
        ]);
    }

    @Cron('0 8 * * *', { timeZone: 'UTC' })
    async remindDueTomorrow(): Promise<void> {
        await this.runDueReminders();
    }

    /**
     * Every assignee of each open task due tomorrow (UTC) hears of it once a day: a second run the
     * same day finds the notices already sent. Tasks are read in bounded batches (keyset by id), so
     * nobody is missed however many tasks fall due — a task due tomorrow has no later run to wait
     * for. The cron and the run endpoint share the lock.
     */
    @Transactional()
    async runDueReminders(): Promise<JobRun> {
        if (!(await this.taskRepository.tryLockJob(DUE_REMINDER_JOB))) {
            return { isSkipped: true, count: 0 };
        }
        const today = todayUtc();
        const tomorrow = new Date(today.getTime() + DAY_MS);
        let count = 0;
        let afterId: string | undefined;
        for (;;) {
            const tasks = await this.taskRepository.findDueOn(tomorrow, afterId, DUE_REMINDER_BATCH);
            count += await this.notificationService.sendUnlessSentSince(
                tasks.map((task) =>
                    taskNotice(
                        task,
                        NotificationType.TASK_DUE_TOMORROW,
                        null,
                        task.assignees.map(({ userId }) => userId),
                    ),
                ),
                today,
            );
            afterId = tasks.at(-1)?.id;
            if (tasks.length < DUE_REMINDER_BATCH || afterId === undefined) {
                break;
            }
        }
        this.logger.info({ count }, 'Task due-tomorrow reminders sent');
        return { isSkipped: false, count };
    }
}
