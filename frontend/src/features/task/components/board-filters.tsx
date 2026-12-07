import CheckOutlined from '@mui/icons-material/CheckOutlined';
import Button from '@mui/material/Button';
import Divider from '@mui/material/Divider';
import MenuItem from '@mui/material/MenuItem';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import type { ReactElement } from 'react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { cn } from '@/shared/lib/cn';
import { trackScrollEdges } from '@/shared/lib/scroll-edges';

import type { BoardParams } from '../hooks/use-board-params';
import { useChosenPerson } from '../hooks/use-chosen-person';
import { useAssigneeCandidates, useEmployeeOptions } from '../hooks/use-task-queries';
import { isTaskPriority, TASK_PRIORITIES, type TaskPerson } from '../types';
import { PersonFilter } from './person-filter';

const ANY = 'ANY';

interface FilterPillProps {
    label: string;
    checked: boolean;
    onChange: (checked: boolean) => void;
}

/** An on/off filter drawn as a pill; still a real checkbox underneath, so it reads and toggles as one. */
function FilterPill({ label, checked, onChange }: FilterPillProps): ReactElement {
    return (
        <label
            className={cn(
                'relative flex h-10 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border px-3.5 transition-colors select-none',
                'has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-primary',
                checked
                    ? 'border-transparent bg-badge-active-background text-badge-active-text'
                    : 'border-divider bg-background-paper text-text-primary hover:bg-badge-neutral-background/60',
            )}
        >
            <input
                type="checkbox"
                className="absolute inset-0 m-0 cursor-pointer appearance-none rounded-full"
                checked={checked}
                onChange={(event) => {
                    onChange(event.target.checked);
                }}
            />
            {checked && <CheckOutlined aria-hidden fontSize="small" className="-ml-1" />}
            <Typography variant="subtitle2" component="span">
                {label}
            </Typography>
        </label>
    );
}

export interface BoardFiltersProps {
    params: BoardParams;
    people: ReadonlyMap<string, TaskPerson>;
    canFilterPeople: boolean;
    onChange: (changes: Partial<BoardParams>) => void;
}

/** Mine, assignee and employee (admins), priority, overdue — all kept in the URL. */
export function BoardFilters({ params, people, canFilterPeople, onChange }: BoardFiltersProps): ReactElement {
    const { t } = useTranslation('task');
    const [assigneeSearch, setAssigneeSearch] = useState('');
    const [employeeSearch, setEmployeeSearch] = useState('');
    const assignees = useAssigneeCandidates(assigneeSearch, canFilterPeople);
    const employees = useEmployeeOptions(employeeSearch, canFilterPeople);
    const assigneeOptions: TaskPerson[] = assignees.data ?? [];
    const employeeOptions: TaskPerson[] = employees.data ?? [];
    const assignee = useChosenPerson(params.assigneeId, [
        ...assigneeOptions,
        params.assigneeId ? people.get(params.assigneeId) : undefined,
    ]);
    const linkedEmployee = useChosenPerson(params.linkedEmployeeId, [
        ...employeeOptions,
        params.linkedEmployeeId ? people.get(params.linkedEmployeeId) : undefined,
    ]);
    const isFiltered =
        params.isMine || params.isOverdue || Boolean(params.priority ?? params.assigneeId ?? params.linkedEmployeeId);

    return (
        <div
            ref={trackScrollEdges}
            role="group"
            aria-label={t('filters.label')}
            className="app-scroll-fade -mx-4 flex items-center gap-2 overflow-x-auto px-4 py-1 md:mx-0 md:flex-wrap md:px-0"
        >
            <FilterPill
                label={t('filters.mine')}
                checked={params.isMine}
                onChange={(checked) => {
                    onChange({ isMine: checked });
                }}
            />
            <FilterPill
                label={t('filters.overdue')}
                checked={params.isOverdue}
                onChange={(checked) => {
                    onChange({ isOverdue: checked });
                }}
            />
            <Divider orientation="vertical" flexItem className="mx-1 my-1.5" />
            {canFilterPeople && (
                <>
                    <PersonFilter
                        label={t('filters.assignee')}
                        value={assignee}
                        options={assigneeOptions}
                        isLoading={assignees.isFetching}
                        onSearch={setAssigneeSearch}
                        onChange={(person) => {
                            onChange({ assigneeId: person?.id });
                        }}
                    />
                    <PersonFilter
                        label={t('filters.linked')}
                        value={linkedEmployee}
                        options={employeeOptions}
                        isLoading={employees.isFetching}
                        onSearch={setEmployeeSearch}
                        onChange={(person) => {
                            onChange({ linkedEmployeeId: person?.id });
                        }}
                    />
                </>
            )}
            <TextField
                select
                size="small"
                className="w-40 shrink-0"
                value={params.priority ?? ANY}
                slotProps={{ htmlInput: { 'aria-label': t('filters.priority') } }}
                onChange={(event) => {
                    const value = event.target.value;
                    onChange({ priority: isTaskPriority(value) ? value : undefined });
                }}
            >
                <MenuItem value={ANY}>{t('filters.anyPriority')}</MenuItem>
                {TASK_PRIORITIES.map((priority) => (
                    <MenuItem key={priority} value={priority}>
                        {t(`priority.${priority}`)}
                    </MenuItem>
                ))}
            </TextField>
            {isFiltered && (
                <Button
                    size="small"
                    className="shrink-0"
                    onClick={() => {
                        onChange({
                            isMine: false,
                            assigneeId: undefined,
                            linkedEmployeeId: undefined,
                            priority: undefined,
                            isOverdue: false,
                        });
                    }}
                >
                    {t('filters.clear')}
                </Button>
            )}
        </div>
    );
}
