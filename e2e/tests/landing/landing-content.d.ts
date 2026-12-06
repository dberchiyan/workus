/**
 * The landing's content files type their icons with the landing's own `@/` alias, which only its tsconfig knows. The
 * tests read the copy, never the icons, so the alias resolves to a plain name here.
 */
declare module '@/components/ui/icons' {
    export type IconName = string;
}
