import AddOutlined from '@mui/icons-material/AddOutlined';
import Alert from '@mui/material/Alert';
import Button from '@mui/material/Button';
import Skeleton from '@mui/material/Skeleton';
import Snackbar from '@mui/material/Snackbar';
import Typography from '@mui/material/Typography';
import type { ReactElement } from 'react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useAccess, useCurrentUser } from '@/features/auth';
import { useDocumentTitle } from '@/shared/hooks/use-document-title';
import { usePageHeadingFocus } from '@/shared/hooks/use-page-heading-focus';

import { BoardFilters } from '../components/board-filters';
import { CreateTaskDialog } from '../components/create-task-dialog';
import { TaskBoard } from '../components/task-board';
import { TaskDialog } from '../components/task-dialog';
import { toBoardQuery, useBoardParams } from '../hooks/use-board-params';
import { usePlaceTask } from '../hooks/use-place-task';
import { useTaskBoard } from '../hooks/use-task-queries';
import { TASK_COLUMNS, type TaskPerson } from '../types';

/**
 * The company's task board (every role; employees see the tasks given to them or about them).
 * Filters and the open task live in the URL; the board polls while nothing is dragged or open.
 */
export function TaskBoardPage(): ReactElement | null {
    const { t } = useTranslation(['task', 'errors']);
    useDocumentTitle(t('page.title'));
    const headingRef = usePageHeadingFocus<HTMLHeadingElement>();
    const { data: user } = useCurrentUser();
    const can = useAccess();
    const isAdmin = can('task.manage');
    const { params, update, taskHref } = useBoardParams();
    const query = toBoardQuery(params);
    const [isDragging, setIsDragging] = useState(false);
    const [creation, setCreation] = useState<number | null>(null);
    const board = useTaskBoard(query, isDragging || params.task !== undefined);
    const place = usePlaceTask(query);
    const people = new Map<string, TaskPerson>(
        (board.data?.columns ?? []).flatMap((column) =>
            column.tasks.flatMap((task) => [
                ...task.assignees.map((person) => [person.id, person] as const),
                ...(task.linkedEmployee ? [[task.linkedEmployee.id, task.linkedEmployee] as const] : []),
            ]),
        ),
    );

    if (!user) {
        return null;
    }

    return (
        <>
            <div className="app-stagger flex flex-col gap-6 [--enter-step:70ms]">
                <div className="flex flex-wrap items-end justify-between gap-4">
                    <div className="flex flex-col gap-1">
                        <Typography ref={headingRef} tabIndex={-1} variant="h4" component="h1" className="outline-none">
                            {t('page.title')}
                        </Typography>
                        <Typography variant="body2" color="textSecondary">
                            {isAdmin ? t('page.subtitle') : t('page.subtitleEmployee')}
                        </Typography>
                    </div>
                    {isAdmin && (
                        <Button
                            variant="contained"
                            startIcon={<AddOutlined aria-hidden />}
                            onClick={() => {
                                setCreation((count) => (count ?? 0) + 1);
                            }}
                        >
                            {t('page.newTask')}
                        </Button>
                    )}
                </div>
                <BoardFilters params={params} people={people} canFilterPeople={isAdmin} onChange={update} />
                {board.isError ? (
                    <Alert
                        severity="error"
                        action={
                            <Button color="inherit" size="small" onClick={() => void board.refetch()}>
                                {t('page.retry')}
                            </Button>
                        }
                    >
                        {t('page.error')}
                    </Alert>
                ) : board.data ? (
                    <div aria-busy={board.isFetching}>
                        <TaskBoard
                            board={board.data}
                            canMove={(task) => isAdmin || task.assignees.some((person) => person.id === user.id)}
                            taskHref={taskHref}
                            creatorId={isAdmin ? user.id : undefined}
                            onPlace={(placement) => {
                                place.mutate(placement);
                            }}
                            onDragging={setIsDragging}
                        />
                    </div>
                ) : (
                    <div className="flex gap-4 overflow-hidden" aria-busy="true">
                        <span className="sr-only">{t('page.loading')}</span>
                        {TASK_COLUMNS.map((column) => (
                            <Skeleton key={column} variant="rounded" className="h-96 w-72 shrink-0" />
                        ))}
                    </div>
                )}
            </div>
            {params.task && (
                <TaskDialog
                    key={params.task}
                    taskId={params.task}
                    viewerId={user.id}
                    isAdmin={isAdmin}
                    isMoving={place.isPending}
                    onMove={(task, column) => {
                        place.mutate({ card: task, column, index: 0, afterTaskId: null, beforeTaskId: null });
                    }}
                    onClose={() => {
                        update({ task: undefined });
                    }}
                />
            )}
            {creation !== null && (
                <CreateTaskDialog
                    key={creation}
                    open
                    onClose={() => {
                        setCreation(null);
                    }}
                    onCreated={(task) => {
                        setCreation(null);
                        update({ task: task.id });
                    }}
                />
            )}
            <Snackbar
                open={place.isError}
                autoHideDuration={null}
                onClose={() => {
                    place.reset();
                }}
                message={place.error ? t(`errors:${place.error.code}`) : ''}
            />
        </>
    );
}
