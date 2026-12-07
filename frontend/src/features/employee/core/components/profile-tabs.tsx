import Card from '@mui/material/Card';
import Tab from '@mui/material/Tab';
import Tabs from '@mui/material/Tabs';
import type { ReactElement } from 'react';
import { useId } from 'react';
import { useTranslation } from 'react-i18next';

import { useUpgrade } from '@/features/auth';
import { ReviewTab } from '@/features/employee/review';
import { EmployeeTasksTab } from '@/features/task';
import { UpgradePrompt } from '@/shared/components/upgrade-prompt';

import { PROFILE_TABS, type ProfileTab, useProfileTab } from '../hooks/use-profile-tab';
import type { EmployeeProfileMock } from '../mocks/employee-profile-mock';
import type { EmployeeProfile } from '../types';
import { ProfileActivityTab } from './profile-activity-tab';
import { ProfileFilesTab } from './profile-files-tab';
import { ProfileInfoTab } from './profile-info-tab';
import { ProfileSecurityTab } from './profile-security-tab';

export interface ProfileTabsProps {
    employee: EmployeeProfile;
    mock: EmployeeProfileMock;
}

/** Info, Files, Review, Tasks, Activity, Security — the open tab is kept in the URL. */
export function ProfileTabs({ employee, mock }: ProfileTabsProps): ReactElement {
    const { t } = useTranslation('employee');
    const { tab, setTab } = useProfileTab();
    const baseId = useId();
    const reviews = useUpgrade('reviews');
    const labels: Record<ProfileTab, string> = {
        info: t('profile.tabs.info'),
        files: t('profile.tabs.files', { count: mock.fileCount }),
        review: t('profile.tabs.review'),
        tasks: t('profile.tabs.tasks'),
        activity: t('profile.tabs.activity'),
        security: t('profile.tabs.security'),
    };

    return (
        <Card variant="outlined" className="flex flex-1 flex-col">
            <Tabs
                value={tab}
                onChange={(_event, value: ProfileTab) => {
                    setTab(value);
                }}
                variant="scrollable"
                scrollButtons={false}
                aria-label={t('profile.tabs.label')}
                slotProps={{ indicator: { className: 'h-0.5' } }}
                className="border-b border-divider px-2"
            >
                {PROFILE_TABS.map((value) => (
                    <Tab
                        key={value}
                        value={value}
                        label={labels[value]}
                        id={`${baseId}-tab-${value}`}
                        aria-controls={`${baseId}-panel-${value}`}
                        className="min-h-11 min-w-0 px-4"
                    />
                ))}
            </Tabs>
            <div
                key={tab}
                role="tabpanel"
                id={`${baseId}-panel-${tab}`}
                aria-labelledby={`${baseId}-tab-${tab}`}
                className="app-enter min-w-0 flex-1 [--enter-rise:0.5rem]"
            >
                {tab === 'info' && <ProfileInfoTab employee={employee} mock={mock} />}
                {tab === 'files' && <ProfileFilesTab mock={mock} />}
                {tab === 'review' &&
                    (reviews.locked ? (
                        <UpgradePrompt
                            reason={{ kind: 'feature', feature: 'reviews' }}
                            requiredPlan={reviews.requiredPlan}
                            hasBillingAccount={reviews.hasBillingAccount}
                        />
                    ) : (
                        <ReviewTab employeeId={employee.id} />
                    ))}
                {tab === 'tasks' && <EmployeeTasksTab employeeId={employee.id} />}
                {tab === 'activity' && <ProfileActivityTab employeeId={employee.id} />}
                {tab === 'security' && <ProfileSecurityTab employeeId={employee.id} />}
            </div>
        </Card>
    );
}
