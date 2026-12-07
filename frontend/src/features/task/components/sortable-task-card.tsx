import { useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import DragIndicatorOutlined from '@mui/icons-material/DragIndicatorOutlined';
import Card from '@mui/material/Card';
import IconButton from '@mui/material/IconButton';
import type { ReactElement } from 'react';
import { useTranslation } from 'react-i18next';

import { cn } from '@/shared/lib/cn';

import type { TaskCard } from '../types';
import { TaskCardBody } from './task-card-body';

export interface SortableTaskCardProps {
    task: TaskCard;
    href: string;
    canMove: boolean;
}

/**
 * A card on the board. A mouse or a finger drags the whole card; the keyboard picks it up only by
 * its handle (the activator node — dnd-kit ignores Space or Enter from anywhere else), so the
 * title link inside stays a plain link. A card the viewer may not move
 * (linked to them, not given to them) has no handle and does not drag.
 */
export function SortableTaskCard({ task, href, canMove }: SortableTaskCardProps): ReactElement {
    const { t } = useTranslation('task');
    const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({
        id: task.id,
        disabled: !canMove,
    });
    return (
        <li
            ref={setNodeRef}
            style={{ transform: CSS.Translate.toString(transform), transition }}
            className={cn('group/card touch-manipulation list-none', isDragging && 'relative z-10')}
            {...listeners}
        >
            <Card
                className={cn(
                    'app-lift flex items-start gap-1 p-3',
                    canMove && 'cursor-grab',
                    isDragging && 'app-lifted cursor-grabbing',
                )}
            >
                <TaskCardBody task={task} href={href} />
                {canMove && (
                    <IconButton
                        ref={setActivatorNodeRef}
                        {...attributes}
                        size="small"
                        aria-label={t('card.move', { title: task.title })}
                        className="app-reveal -mt-1 -mr-1.5 shrink-0"
                    >
                        <DragIndicatorOutlined aria-hidden fontSize="small" />
                    </IconButton>
                )}
            </Card>
        </li>
    );
}
