import { isEmptyRichText, readRichText, type RichTextDoc } from '../../../common/dto/rich-text';
import {
    type AuditChange,
    AuditField,
    type AuditValue,
    auditValue,
    changeOf,
    isSameJson,
} from '../../audit/service/audit-change';
import type { TaskStateRecord } from '../repository/record/task.record';

const descriptionOf = (task: TaskStateRecord): RichTextDoc | null => {
    const doc = readRichText(task.description);
    return doc && !isEmptyRichText(doc) ? doc : null;
};

const presence = (doc: RichTextDoc | null): AuditValue | null => (doc ? auditValue.feedback() : null);

/** Fields logged with their values (the description is apart: present / absent only). */
const valuesOf = (task: TaskStateRecord): [AuditField, AuditValue | null][] => [
    [AuditField.TITLE, auditValue.text(task.title)],
    [AuditField.PRIORITY, auditValue.taskPriority(task.priority)],
    [AuditField.DUE_AT, task.dueAt ? auditValue.date(task.dueAt) : null],
    [AuditField.ASSIGNEES, auditValue.people(task.assignees.map(({ user }) => user))],
    [AuditField.LINKED_EMPLOYEE, task.linkedEmployee ? auditValue.people([task.linkedEmployee.user]) : null],
];

/** Everything the new task holds, its column included. */
export const taskCreatedChanges = (task: TaskStateRecord): AuditChange[] => [
    ...changeOf(AuditField.COLUMN, null, auditValue.taskColumn(task.boardColumn)),
    ...valuesOf(task).flatMap(([field, value]) => changeOf(field, null, value)),
    ...changeOf(AuditField.DESCRIPTION, null, presence(descriptionOf(task))),
];

/** DATA-33: only what differs; an edited description is `present → present` (its text is never logged). */
export const taskUpdatedChanges = (before: TaskStateRecord, after: TaskStateRecord): AuditChange[] => {
    const afterValues = new Map(valuesOf(after));
    const descriptionBefore = descriptionOf(before);
    const descriptionAfter = descriptionOf(after);
    return [
        ...valuesOf(before).flatMap(([field, value]) => changeOf(field, value, afterValues.get(field) ?? null)),
        ...(isSameJson(descriptionBefore, descriptionAfter)
            ? []
            : [{ field: AuditField.DESCRIPTION, from: presence(descriptionBefore), to: presence(descriptionAfter) }]),
    ];
};

/** What the task held when it was deleted. */
export const taskDeletedChanges = (task: TaskStateRecord): AuditChange[] =>
    taskCreatedChanges(task).map((change) => ({ ...change, from: change.to, to: null }));

/** The column change of a move; none for a reorder inside the column. */
export const taskMovedChanges = (from: string, to: string): AuditChange[] =>
    changeOf(AuditField.COLUMN, auditValue.taskColumn(from), auditValue.taskColumn(to));
