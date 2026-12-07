import type { Schemas } from '@/shared/types';

export type RichTextDoc = NonNullable<Schemas['Review_Output']['feedback']['hr']>;

/** The server's limit for one rich-text document (review feedback, a task description): characters of text. */
export const RICH_TEXT_MAX_LENGTH = 2000;

/** Characters of text in a document (what the limit counts). */
export const richTextLength = (node: unknown): number => {
    if (typeof node !== 'object' || node === null) {
        return 0;
    }
    const text = 'text' in node && typeof node.text === 'string' ? node.text.length : 0;
    const children = 'content' in node && Array.isArray(node.content) ? node.content : [];
    return text + children.reduce((sum: number, child: unknown) => sum + richTextLength(child), 0);
};

/** The editor only produces documents of our whitelisted shape; the server re-validates. */
export const isRichTextDoc = (value: unknown): value is RichTextDoc =>
    typeof value === 'object' &&
    value !== null &&
    'type' in value &&
    value.type === 'doc' &&
    'content' in value &&
    Array.isArray(value.content);
