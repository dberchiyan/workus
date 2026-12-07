import Alert from '@mui/material/Alert';
import Button from '@mui/material/Button';
import Skeleton from '@mui/material/Skeleton';
import TablePagination from '@mui/material/TablePagination';
import Typography from '@mui/material/Typography';
import type { ReactElement } from 'react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { EMPLOYEE_TASKS_PAGE_SIZE, useEmployeeTasks } from '../hooks/use-task-queries';
import { TaskList } from './task-list';

const SKELETON_ROWS = 3;

/** Profile → Tasks: the tasks linked to this employee, newest first, 20 a page. */
export function EmployeeTasksTab({ employeeId }: { employeeId: string }): ReactElement {
    const { t } = useTranslation('task');
    const [page, setPage] = useState(0);
    const tasks = useEmployeeTasks(employeeId, page);

    if (tasks.isPending) {
        return (
            <div className="flex flex-col gap-3 p-6" aria-busy="true">
                <span className="sr-only">{t('employeeTab.loading')}</span>
                {Array.from({ length: SKELETON_ROWS }, (_, index) => (
                    <Skeleton key={index} variant="rounded" className="h-12" />
                ))}
            </div>
        );
    }
    if (tasks.isError) {
        return (
            <Alert
                severity="error"
                className="m-6"
                action={
                    <Button color="inherit" size="small" onClick={() => void tasks.refetch()}>
                        {t('page.retry')}
                    </Button>
                }
            >
                {t('employeeTab.error')}
            </Alert>
        );
    }
    if (tasks.data.totalElements === 0) {
        return (
            <Typography variant="body2" color="textSecondary" className="p-6 text-center">
                {t('employeeTab.empty')}
            </Typography>
        );
    }
    return (
        <div className="flex flex-col px-6 pt-2" aria-busy={tasks.isFetching}>
            <TaskList tasks={tasks.data.content} />
            {tasks.data.totalElements > EMPLOYEE_TASKS_PAGE_SIZE && (
                <TablePagination
                    component="div"
                    count={tasks.data.totalElements}
                    page={page}
                    rowsPerPage={EMPLOYEE_TASKS_PAGE_SIZE}
                    rowsPerPageOptions={[]}
                    onPageChange={(_event, next) => {
                        setPage(next);
                    }}
                />
            )}
        </div>
    );
}
