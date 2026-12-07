import ChatBubbleOutlineOutlined from '@mui/icons-material/ChatBubbleOutlineOutlined';
import Link from '@mui/material/Link';
import Typography from '@mui/material/Typography';
import type { ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Link as RouterLink } from 'react-router';

import { fullName } from '../format';
import type { TaskCard } from '../types';
import { TaskAssignees } from './task-assignees';
import { TaskDue } from './task-due';
import { TaskPriorityChip } from './task-priority-chip';

export interface TaskCardBodyProps {
    task: TaskCard;
    href: string;
}

/** What a card shows wherever it appears: the title (a link that opens it), priority, due day, people. */
export function TaskCardBody({ task, href }: TaskCardBodyProps): ReactElement {
    const { t } = useTranslation('task');
    return (
        <div className="flex min-w-0 flex-1 flex-col gap-2">
            <Link
                component={RouterLink}
                to={href}
                variant="subtitle2"
                color="textPrimary"
                underline="hover"
                className="text-wrap [overflow-wrap:anywhere]"
            >
                {task.title}
            </Link>
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
                <TaskPriorityChip priority={task.priority} />
                <TaskDue dueAt={task.dueAt} isOverdue={task.isOverdue} />
            </div>
            {task.linkedEmployee && (
                <Typography variant="caption" color="textSecondary" className="truncate">
                    {t('card.linked', { name: fullName(task.linkedEmployee) })}
                </Typography>
            )}
            <div className="flex items-center justify-between gap-2">
                <TaskAssignees people={task.assignees} />
                {task.commentCount > 0 && (
                    <Typography variant="caption" color="textSecondary" className="app-tabular flex items-center gap-1">
                        <ChatBubbleOutlineOutlined aria-hidden fontSize="inherit" />
                        {t('card.comments', { count: task.commentCount })}
                    </Typography>
                )}
            </div>
        </div>
    );
}
