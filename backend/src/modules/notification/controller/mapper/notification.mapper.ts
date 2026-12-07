import type { NotificationRecord } from '../../repository/record/notification.record';
import {
    isNotificationType,
    NotificationSubjectType,
    TaskNoticeParamsSchema,
    TimeOffNoticeParamsSchema,
} from '../../service/notification-type';
import type { NotificationResponse } from '../dto/notification.response';

type NoticeContent = Pick<NotificationResponse, 'subject' | 'request' | 'task'>;

/** The subject-specific part; null when the params no longer parse for that subject type. */
const contentOf = (notification: NotificationRecord): NoticeContent | null => {
    if (notification.subjectType === NotificationSubjectType.TASK) {
        const params = TaskNoticeParamsSchema.safeParse(notification.params);
        return params.success
            ? {
                  subject: { type: NotificationSubjectType.TASK, id: notification.subjectId },
                  request: null,
                  task: { title: params.data.title, dueAt: params.data.dueAt },
              }
            : null;
    }
    const params = TimeOffNoticeParamsSchema.safeParse(notification.params);
    if (!params.success || notification.subjectType !== NotificationSubjectType.TIME_OFF_REQUEST) {
        return null;
    }
    return {
        subject: { type: NotificationSubjectType.TIME_OFF_REQUEST, id: notification.subjectId },
        request: {
            type: params.data.requestType,
            startsAt: params.data.startsAt,
            endsAt: params.data.endsAt,
            employee: params.data.employee,
            waitingDays: params.data.waitingDays ?? null,
        },
        task: null,
    };
};

/** Rows of an unknown type or with params that no longer parse are left out, never guessed. */
export const toNotificationResponse = (notification: NotificationRecord): NotificationResponse | null => {
    if (!isNotificationType(notification.type)) {
        return null;
    }
    const content = contentOf(notification);
    if (!content) {
        return null;
    }
    return {
        id: notification.id,
        type: notification.type,
        createdAt: notification.createdAt.toISOString(),
        readAt: notification.readAt?.toISOString() ?? null,
        actor: notification.actor,
        ...content,
    };
};
