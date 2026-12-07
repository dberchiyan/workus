import { pageableOptions } from '../../../common/dto/pageable';

export const TASK_PAGEABLE = pageableOptions({
    sortable: ['createdAt'] as const,
    defaultSort: 'createdAt,desc',
});

export type TaskSortField = (typeof TASK_PAGEABLE.sortable)[number];
