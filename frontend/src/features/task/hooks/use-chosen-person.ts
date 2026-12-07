import { useState } from 'react';

import type { TaskPerson } from '../types';

/**
 * The chosen person as one object for as long as the same id stays chosen. MUI Autocomplete clears its typed text
 * whenever `value` changes identity, and each search or board refetch hands over a new object for the same person —
 * so the first object found for the id is kept (React's "state from the previous render" pattern, no effect).
 */
export function useChosenPerson(
    id: string | undefined,
    candidates: readonly (TaskPerson | undefined)[],
): TaskPerson | null {
    const [kept, setKept] = useState<TaskPerson>();
    if (!id) {
        return null;
    }
    if (kept?.id === id) {
        return kept;
    }
    const found = candidates.find((person) => person?.id === id);
    if (found) {
        setKept(found);
    }
    return found ?? null;
}
