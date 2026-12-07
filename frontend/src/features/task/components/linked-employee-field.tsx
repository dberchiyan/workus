import Autocomplete from '@mui/material/Autocomplete';
import TextField from '@mui/material/TextField';
import type { ReactElement } from 'react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { fullName } from '../format';
import { useEmployeeOptions } from '../hooks/use-task-queries';
import type { TaskPerson } from '../types';

const DEBOUNCE_MS = 300;

export interface LinkedEmployeeFieldProps {
    value: TaskPerson | null;
    onChange: (person: TaskPerson | null) => void;
    error: boolean;
    helperText: string;
}

/** The employee the task is about (optional): searched among the company's active employees. */
export function LinkedEmployeeField({ value, onChange, error, helperText }: LinkedEmployeeFieldProps): ReactElement {
    const { t } = useTranslation('task');
    const [input, setInput] = useState('');
    const [search, setSearch] = useState('');
    const options = useEmployeeOptions(search, true);
    useEffect(() => {
        const timer = setTimeout(() => {
            setSearch(input.trim());
        }, DEBOUNCE_MS);
        return () => {
            clearTimeout(timer);
        };
    }, [input]);
    const people = (options.data ?? []).map((employee) => ({
        id: employee.id,
        firstName: employee.firstName,
        lastName: employee.lastName,
    }));

    return (
        <Autocomplete
            options={people}
            value={value}
            onChange={(_event, person) => {
                onChange(person);
            }}
            onInputChange={(_event, text, reason) => {
                if (reason === 'input') {
                    setInput(text);
                }
            }}
            filterOptions={(items) => items}
            getOptionLabel={fullName}
            isOptionEqualToValue={(option, selected) => option.id === selected.id}
            loading={options.isFetching}
            noOptionsText={t('filters.noOptions')}
            loadingText={t('filters.loading')}
            renderInput={(params) => (
                <TextField {...params} label={t('form.linkedEmployee')} error={error} helperText={helperText} />
            )}
        />
    );
}
