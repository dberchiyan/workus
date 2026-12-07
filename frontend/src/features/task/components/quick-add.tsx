import AddOutlined from '@mui/icons-material/AddOutlined';
import InputBase from '@mui/material/InputBase';
import Typography from '@mui/material/Typography';
import type { ReactElement } from 'react';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { isApiError } from '@/shared/api/api-error';
import { cn } from '@/shared/lib/cn';

import { useCreateTask } from '../hooks/use-task-mutations';
import { TASK_LIMITS } from '../schemas';
import type { TaskColumn } from '../types';

export interface QuickAddProps {
    column: TaskColumn;
    columnLabel: string;
    creatorId: string;
}

/**
 * Enter adds the title as a card at the top of the column — Medium priority, given to the admin
 * who adds it (decision 2026-12-06); Esc clears; an empty title does nothing. One
 * Idempotency-Key per card being added, reused if the same one is retried.
 */
export function QuickAdd({ column, columnLabel, creatorId }: QuickAddProps): ReactElement {
    const { t } = useTranslation(['task', 'errors']);
    const create = useCreateTask();
    const [title, setTitle] = useState('');
    const [idempotencyKey, setIdempotencyKey] = useState(() => crypto.randomUUID());
    const [error, setError] = useState<string | null>(null);
    const errorId = useId();

    const add = async (): Promise<void> => {
        const text = title.trim();
        if (text.length === 0 || create.isPending) {
            return;
        }
        setError(null);
        try {
            await create.mutateAsync({
                body: { title: text, column, priority: 'MEDIUM', assigneeIds: [creatorId] },
                idempotencyKey,
            });
            setTitle('');
            setIdempotencyKey(crypto.randomUUID());
        } catch (caught) {
            if (!isApiError(caught)) {
                throw caught;
            }
            setError(caught.details[0]?.message ?? t(`errors:${caught.code}`));
        }
    };

    return (
        <div className="flex flex-col gap-1">
            <InputBase
                value={title}
                onChange={(event) => {
                    setTitle(event.target.value);
                    setError(null);
                }}
                onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                        event.preventDefault();
                        void add();
                    } else if (event.key === 'Escape') {
                        setTitle('');
                        setError(null);
                    }
                }}
                aria-busy={create.isPending}
                placeholder={t('quickAdd.placeholder')}
                error={error !== null}
                startAdornment={<AddOutlined aria-hidden fontSize="small" className="mr-2 text-text-secondary" />}
                inputProps={{
                    'aria-label': t('quickAdd.label', { column: columnLabel }),
                    'aria-invalid': error !== null,
                    'aria-describedby': error === null ? undefined : errorId,
                    maxLength: TASK_LIMITS.title,
                }}
                className={cn(
                    'rounded-md px-2.5 py-1 outline-2 -outline-offset-2 outline-transparent transition-colors',
                    'focus-within:bg-background-paper focus-within:outline-primary hover:bg-background-paper/70',
                    error !== null && 'bg-background-paper outline-error',
                )}
            />
            {error !== null && (
                <Typography id={errorId} variant="caption" color="error" className="px-2.5">
                    {error}
                </Typography>
            )}
        </div>
    );
}
