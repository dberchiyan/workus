import Tab from '@mui/material/Tab';
import Tabs from '@mui/material/Tabs';
import type { ReactElement } from 'react';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';

import type { Task } from '../types';
import { TaskComments } from './task-comments';
import { TaskHistory } from './task-history';

type ActivityTab = 'comments' | 'history';

export interface TaskActivityProps {
    task: Task;
    viewerId: string;
    canComment: boolean;
}

/** Comments and history of a task, a tab each (WAI-ARIA tabs through MUI). */
export function TaskActivity({ task, viewerId, canComment }: TaskActivityProps): ReactElement {
    const { t } = useTranslation('task');
    const [tab, setTab] = useState<ActivityTab>('comments');
    const baseId = useId();

    return (
        <section className="flex min-w-0 flex-col gap-4 md:border-l md:border-divider md:pl-6">
            <Tabs
                value={tab}
                onChange={(_event, value: ActivityTab) => {
                    setTab(value);
                }}
                aria-label={t('dialog.activity')}
            >
                <Tab
                    value="comments"
                    label={t('dialog.commentsTab', { count: task.commentCount })}
                    id={`${baseId}-tab-comments`}
                    aria-controls={`${baseId}-panel-comments`}
                />
                <Tab
                    value="history"
                    label={t('dialog.historyTab')}
                    id={`${baseId}-tab-history`}
                    aria-controls={`${baseId}-panel-history`}
                />
            </Tabs>
            <div role="tabpanel" id={`${baseId}-panel-${tab}`} aria-labelledby={`${baseId}-tab-${tab}`}>
                {tab === 'comments' ? (
                    <TaskComments task={task} viewerId={viewerId} canComment={canComment} />
                ) : (
                    <TaskHistory history={task.history} total={task.historyCount} />
                )}
            </div>
        </section>
    );
}
