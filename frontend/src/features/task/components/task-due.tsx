import EventOutlined from '@mui/icons-material/EventOutlined';
import Typography from '@mui/material/Typography';
import type { ReactElement } from 'react';
import { useTranslation } from 'react-i18next';

import { StatusBadge } from '@/shared/components/status-badge';

import { formatDay } from '../format';

export interface TaskDueProps {
    dueAt: string | null;
    isOverdue: boolean;
}

/** The due day; an overdue task also says "Overdue" in words (the server decides it, UTC). */
export function TaskDue({ dueAt, isOverdue }: TaskDueProps): ReactElement | null {
    const { t, i18n } = useTranslation('task');
    if (!dueAt) {
        return null;
    }
    return (
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <Typography
                variant="caption"
                color={isOverdue ? 'error' : 'textSecondary'}
                className="app-tabular flex items-center gap-1 whitespace-nowrap"
            >
                <EventOutlined aria-hidden fontSize="inherit" />
                {t('card.due', { date: formatDay(dueAt, i18n.language) })}
            </Typography>
            {isOverdue && <StatusBadge tone="danger" label={t('card.overdue')} />}
        </span>
    );
}
