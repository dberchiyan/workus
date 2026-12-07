import type {
    Announcements,
    DragEndEvent,
    DragOverEvent,
    DragStartEvent,
    SensorDescriptor,
    SensorOptions,
    UniqueIdentifier,
} from '@dnd-kit/core';
import { KeyboardSensor, MouseSensor, TouchSensor, useSensor, useSensors } from '@dnd-kit/core';
import { arrayMove, sortableKeyboardCoordinates } from '@dnd-kit/sortable';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import type { TaskBoard, TaskCard, TaskColumn } from '../types';
import { isTaskColumn, TASK_COLUMNS } from '../types';
import type { Placement } from './use-place-task';

type ColumnItems = Record<TaskColumn, string[]>;

const MOUSE_DISTANCE_PX = 6;
const TOUCH_DELAY_MS = 250;
const TOUCH_TOLERANCE_PX = 8;

const itemsOf = (board: TaskBoard | undefined): ColumnItems => {
    const items: ColumnItems = { BACKLOG: [], UP_NEXT: [], IN_PROGRESS: [], REVIEW: [], DONE: [] };
    for (const column of board?.columns ?? []) {
        items[column.column] = column.tasks.map((task) => task.id);
    }
    return items;
};

const columnOf = (items: ColumnItems, id: UniqueIdentifier): TaskColumn | undefined => {
    const key = String(id);
    return isTaskColumn(key) ? key : TASK_COLUMNS.find((column) => items[column].includes(key));
};

export interface BoardDnd {
    items: ColumnItems;
    activeId: string | null;
    sensors: SensorDescriptor<SensorOptions>[];
    announcements: Announcements;
    onDragStart: (event: DragStartEvent) => void;
    onDragOver: (event: DragOverEvent) => void;
    onDragEnd: (event: DragEndEvent) => void;
    onDragCancel: () => void;
}

/**
 * A11Y-2: cards move with a mouse, a finger (long press, so a sideways swipe still scrolls the
 * columns) or the keyboard (Space, arrows, Space), with spoken announcements. While a card is
 * dragged the columns are local state; on drop the neighbours are sent and the board updates
 * optimistically.
 */
export const useBoardDnd = (board: TaskBoard | undefined, onPlace: (placement: Placement) => void): BoardDnd => {
    const { t } = useTranslation('task');
    const [dragItems, setDragItems] = useState<ColumnItems | null>(null);
    const [activeId, setActiveId] = useState<string | null>(null);
    const items = dragItems ?? itemsOf(board);
    const cards = new Map<string, TaskCard>(
        (board?.columns ?? []).flatMap((column) => column.tasks.map((task) => [task.id, task] as const)),
    );
    const sensors = useSensors(
        useSensor(MouseSensor, { activationConstraint: { distance: MOUSE_DISTANCE_PX } }),
        useSensor(TouchSensor, { activationConstraint: { delay: TOUCH_DELAY_MS, tolerance: TOUCH_TOLERANCE_PX } }),
        useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
    );

    const titleOf = (id: UniqueIdentifier): string => cards.get(String(id))?.title ?? '';
    const where = (id: UniqueIdentifier, overId: UniqueIdentifier) => {
        const column = columnOf(items, overId) ?? 'BACKLOG';
        const position = Math.max(items[column].indexOf(String(id)), 0) + 1;
        return { title: titleOf(id), column: t(`columns.${column}`), position, count: items[column].length };
    };
    const announcements: Announcements = {
        onDragStart: ({ active }) => t('dnd.pickedUp', { title: titleOf(active.id) }),
        onDragOver: ({ active, over }) =>
            over ? t('dnd.over', where(active.id, over.id)) : t('dnd.outside', { title: titleOf(active.id) }),
        onDragEnd: ({ active, over }) =>
            over ? t('dnd.dropped', where(active.id, over.id)) : t('dnd.cancelled', { title: titleOf(active.id) }),
        onDragCancel: ({ active }) => t('dnd.cancelled', { title: titleOf(active.id) }),
    };

    const reset = (): void => {
        setDragItems(null);
        setActiveId(null);
    };

    const onDragOver = ({ active, over }: DragOverEvent): void => {
        if (!over) {
            return;
        }
        const from = columnOf(items, active.id);
        const to = columnOf(items, over.id);
        if (!from || !to || from === to) {
            return;
        }
        const id = String(active.id);
        const target = items[to].filter((item) => item !== id);
        const overIndex = target.indexOf(String(over.id));
        target.splice(overIndex < 0 ? target.length : overIndex, 0, id);
        setDragItems({ ...items, [from]: items[from].filter((item) => item !== id), [to]: target });
    };

    const onDragEnd = ({ active, over }: DragEndEvent): void => {
        const id = String(active.id);
        const card = cards.get(id);
        const column = over ? columnOf(items, over.id) : undefined;
        reset();
        if (!card || !over || !column) {
            return;
        }
        const ids = items[column];
        const from = ids.indexOf(id);
        const overIndex = ids.indexOf(String(over.id));
        const final = arrayMove(ids, from, overIndex < 0 ? from : overIndex);
        const index = final.indexOf(id);
        const afterTaskId = final[index - 1] ?? null;
        const beforeTaskId = final[index + 1] ?? null;
        const original = itemsOf(board)[card.column];
        const originalIndex = original.indexOf(id);
        const isSamePlace =
            column === card.column &&
            (original[originalIndex - 1] ?? null) === afterTaskId &&
            (original[originalIndex + 1] ?? null) === beforeTaskId;
        if (!isSamePlace) {
            onPlace({ card, column, index, afterTaskId, beforeTaskId });
        }
    };

    return {
        items,
        activeId,
        sensors,
        announcements,
        onDragStart: ({ active }: DragStartEvent) => {
            setActiveId(String(active.id));
            setDragItems(itemsOf(board));
        },
        onDragOver,
        onDragEnd,
        onDragCancel: reset,
    };
};
