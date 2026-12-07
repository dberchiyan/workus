import { useTranslation } from 'react-i18next';

import { formatTaskDay } from '@/features/task';
import { formatTimeOffPeriod, isTimeOffType } from '@/features/time-off';
import { PATHS, requestPath, taskPath } from '@/shared/lib/paths';

import type { AppNotification, NotificationType } from '../types';

export interface NotificationView {
    message: string;
    period: string;
    href: string;
}

const fullName = (person: { firstName: string; lastName: string }): string => `${person.firstName} ${person.lastName}`;

type RequestMessage = Exclude<NotificationType, `TASK_${string}` | 'TIME_OFF_REMINDER'>;
const isRequestMessage = (type: NotificationType): type is RequestMessage =>
    !type.startsWith('TASK_') && type !== 'TIME_OFF_REMINDER';

/** The texts and link of one notification, as the viewer reads it: a task opens on the board. */
export const useNotificationView = (): ((notification: AppNotification, viewerId: string) => NotificationView) => {
    const { t, i18n } = useTranslation('notification');
    const actorOf = (notification: AppNotification): string =>
        notification.actor ? fullName(notification.actor) : t('someone');

    const taskView = (notification: AppNotification, task: NonNullable<AppNotification['task']>): NotificationView => {
        const values = { actor: actorOf(notification), title: task.title };
        const message =
            notification.type === 'TASK_IN_REVIEW'
                ? t('message.TASK_IN_REVIEW', values)
                : notification.type === 'TASK_DUE_TOMORROW'
                  ? t('message.TASK_DUE_TOMORROW', values)
                  : t('message.TASK_ASSIGNED', values);
        return {
            message,
            period: task.dueAt ? t('taskDue', { date: formatTaskDay(task.dueAt, i18n.language) }) : t('taskNoDue'),
            href: taskPath(notification.subject.id),
        };
    };

    const requestView = (
        notification: AppNotification,
        request: NonNullable<AppNotification['request']>,
        viewerId: string,
    ): NotificationView => {
        const own = request.employee.userId === viewerId;
        const typeKey = isTimeOffType(request.type) ? request.type : 'OTHER';
        const values = {
            actor: actorOf(notification),
            employee: fullName(request.employee),
            type: t(`type.${typeKey}.plain`),
            typeWithArticle: t(`type.${typeKey}.withArticle`),
        };
        const { type } = notification;
        const message =
            type === 'TIME_OFF_REMINDER'
                ? t('message.TIME_OFF_REMINDER', { ...values, count: request.waitingDays ?? 0 })
                : type === 'TIME_OFF_COMMENTED' && own
                  ? t('message.TIME_OFF_COMMENTED_own', values)
                  : t(`message.${isRequestMessage(type) ? type : 'TIME_OFF_REQUESTED'}`, values);
        return {
            message,
            period: formatTimeOffPeriod(request.startsAt, request.endsAt, i18n.language),
            href: own
                ? `${PATHS.dashboard}?request=${encodeURIComponent(notification.subject.id)}`
                : requestPath(notification.subject.id),
        };
    };

    return (notification: AppNotification, viewerId: string): NotificationView => {
        if (notification.task) {
            return taskView(notification, notification.task);
        }
        if (notification.request) {
            return requestView(notification, notification.request, viewerId);
        }
        return { message: t('someone'), period: '', href: PATHS.dashboard };
    };
};
