import PersonOutlined from '@mui/icons-material/PersonOutlined';
import Autocomplete from '@mui/material/Autocomplete';
import TextField from '@mui/material/TextField';
import type { ReactElement } from 'react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { fullName } from '../format';
import type { TaskPerson } from '../types';

const DEBOUNCE_MS = 300;

export interface PersonFilterProps {
    label: string;
    value: TaskPerson | null;
    options: TaskPerson[];
    isLoading: boolean;
    onSearch: (search: string) => void;
    onChange: (person: TaskPerson | null) => void;
}

/** Narrows the board to one person; searches as you type (the data comes from the caller's query). */
export function PersonFilter({
    label,
    value,
    options,
    isLoading,
    onSearch,
    onChange,
}: PersonFilterProps): ReactElement {
    const { t } = useTranslation('task');
    const [input, setInput] = useState('');
    useEffect(() => {
        const timer = setTimeout(() => {
            onSearch(input.trim());
        }, DEBOUNCE_MS);
        return () => {
            clearTimeout(timer);
        };
    }, [input, onSearch]);

    return (
        <Autocomplete
            size="small"
            className="w-56 shrink-0"
            options={options}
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
            loading={isLoading}
            noOptionsText={t('filters.noOptions')}
            loadingText={t('filters.loading')}
            renderInput={(params) => (
                <TextField
                    {...params}
                    placeholder={label}
                    slotProps={{
                        ...params.slotProps,
                        input: {
                            ...params.slotProps.input,
                            startAdornment: (
                                <>
                                    <PersonOutlined aria-hidden fontSize="small" className="ml-1 text-text-secondary" />
                                    {params.slotProps.input.startAdornment}
                                </>
                            ),
                        },
                        htmlInput: { ...params.slotProps.htmlInput, 'aria-label': label },
                    }}
                />
            )}
        />
    );
}
