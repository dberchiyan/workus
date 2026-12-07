import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';

import enAuth from '@/locales/en/auth.json';
import enBilling from '@/locales/en/billing.json';
import enCommon from '@/locales/en/common.json';
import enDashboard from '@/locales/en/dashboard.json';
import enEmployee from '@/locales/en/employee.json';
import enErrors from '@/locales/en/errors.json';
import enInsights from '@/locales/en/insights.json';
import enNotification from '@/locales/en/notification.json';
import enOrganisation from '@/locales/en/organisation.json';
import enPlatform from '@/locales/en/platform.json';
import enReview from '@/locales/en/review.json';
import enSettings from '@/locales/en/settings.json';
import enShell from '@/locales/en/shell.json';
import enTask from '@/locales/en/task.json';
import enTimeOff from '@/locales/en/time-off.json';
import enValidation from '@/locales/en/validation.json';
import { env } from '@/shared/config/env';

export const SUPPORTED_LOCALES = ['en'] as const;
export const DEFAULT_NAMESPACE = 'common';

export const resources = {
    en: {
        common: enCommon,
        validation: enValidation,
        errors: enErrors,
        auth: enAuth,
        billing: enBilling,
        dashboard: enDashboard,
        employee: enEmployee,
        insights: enInsights,
        notification: enNotification,
        organisation: enOrganisation,
        platform: enPlatform,
        review: enReview,
        settings: enSettings,
        shell: enShell,
        task: enTask,
        timeOff: enTimeOff,
    },
} as const;

i18n.on('languageChanged', (language) => {
    document.documentElement.lang = language;
});

await i18n.use(initReactI18next).init({
    resources,
    lng: env.VITE_DEFAULT_LOCALE,
    fallbackLng: SUPPORTED_LOCALES[0],
    supportedLngs: SUPPORTED_LOCALES,
    ns: Object.keys(resources.en),
    defaultNS: DEFAULT_NAMESPACE,
    interpolation: { escapeValue: false },
    returnNull: false,
});
