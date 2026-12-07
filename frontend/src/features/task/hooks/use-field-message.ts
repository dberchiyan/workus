import { useTranslation } from 'react-i18next';

import { isTaskValidationMessage } from '../schemas';

export const RESERVED_LINE = ' ';

/** FORM-2: client errors carry i18n keys, server field errors arrive localised; an empty line is kept. */
export const useFieldMessage = (): ((
    error: { type?: string | undefined; message?: string | undefined } | undefined,
    max?: number,
) => string) => {
    const { t } = useTranslation(['task', 'validation']);
    return (error, max) => {
        if (!error?.message) {
            return RESERVED_LINE;
        }
        if (error.type === 'server' || !isTaskValidationMessage(error.message)) {
            return error.message;
        }
        return max === undefined ? t(error.message) : t(error.message, { max });
    };
};
