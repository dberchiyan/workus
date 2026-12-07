import { z } from 'zod';

export const RICH_TEXT_MAX_LENGTH = 2000;
const MAX_DEPTH = 6;
const MAX_NODES = 1000;

const MAX_LIST_ITEMS = 200;
const MAX_LIST_START = 10_000;
const MAX_LIST_TYPE_LENGTH = 8;
const MAX_BLOCKS_PER_ITEM = 50;

const MarkSchema = z.strictObject({ type: z.enum(['bold', 'italic']) });

const TextSchema = z.strictObject({
    type: z.literal('text'),
    text: z.string().min(1).max(RICH_TEXT_MAX_LENGTH),
    marks: z.array(MarkSchema).max(2).optional(),
});
const HardBreakSchema = z.strictObject({ type: z.literal('hardBreak') });
const InlineSchema = z.discriminatedUnion('type', [TextSchema, HardBreakSchema]);

export interface RichBlock {
    type: 'paragraph' | 'bulletList' | 'orderedList' | 'listItem';
    attrs?: { start?: number; type?: string | null } | undefined;
    content?: (RichBlock | z.infer<typeof InlineSchema>)[] | undefined;
}

const ParagraphSchema = z.strictObject({
    type: z.literal('paragraph'),
    content: z.array(InlineSchema).max(MAX_NODES).optional(),
});

const BlockSchema: z.ZodType<RichBlock> = z.lazy(() =>
    z.union([
        ParagraphSchema,
        z.strictObject({
            type: z.literal('bulletList'),
            content: z.array(ListItemSchema).min(1).max(MAX_LIST_ITEMS),
        }),
        z.strictObject({
            type: z.literal('orderedList'),
            attrs: z
                .strictObject({
                    start: z.number().int().min(1).max(MAX_LIST_START).optional(),
                    type: z.string().max(MAX_LIST_TYPE_LENGTH).nullable().optional(),
                })
                .optional(),
            content: z.array(ListItemSchema).min(1).max(MAX_LIST_ITEMS),
        }),
    ]),
);

const ListItemSchema: z.ZodType<RichBlock> = z.lazy(() =>
    z.strictObject({ type: z.literal('listItem'), content: z.array(BlockSchema).min(1).max(MAX_BLOCKS_PER_ITEM) }),
);

export interface RichTextDoc {
    type: 'doc';
    content: RichBlock[];
}

/** Characters of text in the document (what the 2 000 limit counts). */
export const richTextLength = (node: unknown): number => {
    if (typeof node !== 'object' || node === null) {
        return 0;
    }
    const text = 'text' in node && typeof node.text === 'string' ? node.text.length : 0;
    const children = 'content' in node && Array.isArray(node.content) ? node.content : [];
    return text + children.reduce((sum: number, child: unknown) => sum + richTextLength(child), 0);
};

const depthOf = (node: unknown): number => {
    const children =
        typeof node === 'object' && node !== null && 'content' in node && Array.isArray(node.content)
            ? node.content
            : [];
    return 1 + children.reduce((max: number, child: unknown) => Math.max(max, depthOf(child)), 0);
};

/**
 * API-14: a TipTap document from the whitelist (paragraphs, lists, bold, italic) with at most
 * RICH_TEXT_MAX_LENGTH characters of text; the message names the field that holds it.
 */
export const richTextDocSchema = (tooLongMessage: string): z.ZodType<RichTextDoc> =>
    z
        .strictObject({ type: z.literal('doc'), content: z.array(BlockSchema).min(1).max(MAX_NODES) })
        .refine((doc) => richTextLength(doc) <= RICH_TEXT_MAX_LENGTH, tooLongMessage)
        .refine((doc) => depthOf(doc) <= MAX_DEPTH * 2, 'validation.invalid');

const StoredRichTextSchema = richTextDocSchema('validation.invalid');

/** A document with no text counts as none. */
export const isEmptyRichText = (doc: RichTextDoc): boolean => richTextLength(doc) === 0;

/** Parses a stored value (jsonb) — anything not a valid document reads as no text. */
export const readRichText = (value: unknown): RichTextDoc | null => {
    const parsed = StoredRichTextSchema.safeParse(value);
    return parsed.success ? parsed.data : null;
};
