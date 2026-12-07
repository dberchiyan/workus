import { closestCorners, DndContext } from '@dnd-kit/core';
import type { ReactElement } from 'react';
import { useTranslation } from 'react-i18next';

import { trackScrollEdges } from '@/shared/lib/scroll-edges';

import { useBoardDnd } from '../hooks/use-board-dnd';
import type { Placement } from '../hooks/use-place-task';
import type { TaskBoard as Board, TaskCard } from '../types';
import { TASK_COLUMNS } from '../types';
import { BoardColumn } from './board-column';

export interface TaskBoardProps {
    board: Board;
    canMove: (task: TaskCard) => boolean;
    taskHref: (taskId: string) => string;
    creatorId: string | undefined;
    onPlace: (placement: Placement) => void;
    onDragging: (isDragging: boolean) => void;
}

/**
 * The five columns in one row; on narrow screens the row scrolls sideways and snaps to a column
 * (RESP-4). Drag and drop through dnd-kit (mouse, touch, keyboard).
 */
export function TaskBoard({ board, canMove, taskHref, creatorId, onPlace, onDragging }: TaskBoardProps): ReactElement {
    const { t } = useTranslation('task');
    const dnd = useBoardDnd(board, onPlace);
    const cards = new Map(board.columns.flatMap((column) => column.tasks.map((task) => [task.id, task] as const)));
    const columns = new Map(board.columns.map((column) => [column.column, column]));

    return (
        <DndContext
            sensors={dnd.sensors}
            collisionDetection={closestCorners}
            accessibility={{
                announcements: dnd.announcements,
                screenReaderInstructions: { draggable: t('dnd.instructions') },
            }}
            onDragStart={(event) => {
                onDragging(true);
                dnd.onDragStart(event);
            }}
            onDragOver={dnd.onDragOver}
            onDragEnd={(event) => {
                onDragging(false);
                dnd.onDragEnd(event);
            }}
            onDragCancel={() => {
                onDragging(false);
                dnd.onDragCancel();
            }}
        >
            <div
                ref={trackScrollEdges}
                className="app-scroll-fade app-stagger relative -mx-4 flex snap-x snap-mandatory scroll-px-4 items-start gap-4 overflow-x-auto px-4 pb-2 [--enter-delay:140ms] sm:mx-0 sm:snap-none sm:scroll-px-0 sm:px-0"
            >
                {TASK_COLUMNS.map((column) => (
                    <BoardColumn
                        key={column}
                        column={column}
                        ids={dnd.items[column]}
                        cards={cards}
                        total={columns.get(column)?.totalElements ?? 0}
                        loaded={columns.get(column)?.tasks.length ?? 0}
                        canMove={canMove}
                        taskHref={taskHref}
                        creatorId={creatorId}
                    />
                ))}
            </div>
        </DndContext>
    );
}
