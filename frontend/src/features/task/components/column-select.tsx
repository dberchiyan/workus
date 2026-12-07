import MenuItem from '@mui/material/MenuItem';
import TextField from '@mui/material/TextField';
import type { ReactElement } from 'react';
import { useTranslation } from 'react-i18next';

import { isTaskColumn, TASK_COLUMNS, type TaskColumn } from '../types';

export interface ColumnSelectProps {
    column: TaskColumn;
    disabled: boolean;
    onMove: (column: TaskColumn) => void;
}

/** WCAG 2.5.7: a way to move a task without dragging — it goes to the top of the chosen column. */
export function ColumnSelect({ column, disabled, onMove }: ColumnSelectProps): ReactElement {
    const { t } = useTranslation('task');
    return (
        <TextField
            select
            size="small"
            className="w-48"
            label={t('dialog.column')}
            value={column}
            disabled={disabled}
            onChange={(event) => {
                const value = event.target.value;
                if (isTaskColumn(value) && value !== column) {
                    onMove(value);
                }
            }}
        >
            {TASK_COLUMNS.map((option) => (
                <MenuItem key={option} value={option}>
                    {t(`columns.${option}`)}
                </MenuItem>
            ))}
        </TextField>
    );
}
