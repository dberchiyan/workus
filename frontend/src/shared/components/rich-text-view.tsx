import { EditorContent, useEditor } from '@tiptap/react';
import type { ReactElement } from 'react';

import type { RichTextDoc } from '@/shared/lib/rich-text';
import { richTextExtensions } from '@/shared/lib/rich-text-extensions';

/** Read-only rendering through the same editor schema — no innerHTML. Remount (key) to change content. */
export function RichTextView({ value }: { value: RichTextDoc }): ReactElement {
    const editor = useEditor({
        extensions: richTextExtensions(),
        content: value,
        editable: false,
        editorProps: { attributes: { class: 'app-prose max-w-none outline-none' } },
    });
    return <EditorContent editor={editor} />;
}
