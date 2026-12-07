import Typography from '@mui/material/Typography';
import type { ReactElement } from 'react';
import { useTranslation } from 'react-i18next';

import { InitialsAvatar } from '@/shared/components/initials-avatar';
import { cn } from '@/shared/lib/cn';

import { fullName } from '../format';
import type { TaskPerson } from '../types';

/** Who the task is given to: overlapping initials, the names in words for screen readers and on hover. */
export function TaskAssignees({ people }: { people: readonly TaskPerson[] }): ReactElement {
    const { t } = useTranslation('task');
    const names = people.map(fullName).join(', ');
    return (
        <span className="flex min-w-0 items-center gap-2" title={names}>
            <span aria-hidden className="flex shrink-0">
                {people.map((person, index) => (
                    <InitialsAvatar
                        key={person.id}
                        id={person.id}
                        firstName={person.firstName}
                        lastName={person.lastName}
                        size="sm"
                        className={cn('ring-2 ring-background-paper', index > 0 && '-ml-2')}
                    />
                ))}
            </span>
            <Typography variant="caption" color="textSecondary" className="truncate">
                <span className="sr-only">{t('card.assignedTo')} </span>
                {people.length === 1 && people[0] ? fullName(people[0]) : <span className="sr-only">{names}</span>}
            </Typography>
        </span>
    );
}
