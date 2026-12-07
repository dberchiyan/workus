import type { ReactElement } from 'react';

import { taskPath } from '@/shared/lib/paths';

import type { TaskCard } from '../types';
import { TaskCardBody } from './task-card-body';

/** Cards in a plain list (dashboard, profile); each title opens the task on the board. */
export function TaskList({ tasks }: { tasks: TaskCard[] }): ReactElement {
    return (
        <ul className="m-0 flex list-none flex-col p-0">
            {tasks.map((task) => (
                <li key={task.id} className="border-b border-divider py-3 last:border-b-0">
                    <TaskCardBody task={task} href={taskPath(task.id)} />
                </li>
            ))}
        </ul>
    );
}
