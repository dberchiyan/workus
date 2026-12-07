import Alert from '@mui/material/Alert';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import Link from '@mui/material/Link';
import Skeleton from '@mui/material/Skeleton';
import Typography from '@mui/material/Typography';
import type { ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Link as RouterLink } from 'react-router';

import { PATHS } from '@/shared/lib/paths';

import { useAssignedTasks } from '../hooks/use-task-queries';
import { TaskList } from './task-list';

const SKELETON_ROWS = 3;

/** Dashboard "My tasks" (every role): the caller's five open tasks with the nearest due day. */
export function MyTasks(): ReactElement {
    const { t } = useTranslation('task');
    const tasks = useAssignedTasks();

    return (
        <section aria-labelledby="my-tasks" className="flex flex-col gap-4">
            <div className="flex items-baseline justify-between gap-4">
                <Typography id="my-tasks" variant="h5" component="h2">
                    {t('myTasks.title')}
                </Typography>
                <Link component={RouterLink} to={PATHS.tasks} variant="body2">
                    {t('myTasks.all')}
                </Link>
            </div>
            <Card className="px-4">
                {tasks.isPending ? (
                    <div className="flex flex-col gap-3 py-4" aria-busy="true">
                        <span className="sr-only">{t('myTasks.loading')}</span>
                        {Array.from({ length: SKELETON_ROWS }, (_, index) => (
                            <Skeleton key={index} variant="rounded" className="h-12" />
                        ))}
                    </div>
                ) : tasks.isError ? (
                    <Alert
                        severity="error"
                        className="my-4"
                        action={
                            <Button color="inherit" size="small" onClick={() => void tasks.refetch()}>
                                {t('page.retry')}
                            </Button>
                        }
                    >
                        {t('myTasks.error')}
                    </Alert>
                ) : tasks.data.length === 0 ? (
                    <Typography variant="body2" color="textSecondary" className="py-6 text-center">
                        {t('myTasks.empty')}
                    </Typography>
                ) : (
                    <TaskList tasks={tasks.data} />
                )}
            </Card>
        </section>
    );
}
