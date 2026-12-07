import type { ReactElement } from 'react';
import { useTranslation } from 'react-i18next';

import { StatusBadge, type StatusTone } from '@/shared/components/status-badge';

import type { TaskPriority } from '../types';

const TONES: Record<TaskPriority, StatusTone> = {
    LOW: 'neutral',
    MEDIUM: 'info',
    HIGH: 'warning',
    URGENT: 'danger',
};

/** A priority as a word in its tone — never colour alone (A11Y-6). */
export function TaskPriorityChip({ priority }: { priority: TaskPriority }): ReactElement {
    const { t } = useTranslation('task');
    return <StatusBadge tone={TONES[priority]} label={t(`priority.${priority}`)} />;
}
