import { appendFileSync, readFileSync } from 'node:fs';
import { stripVTControlCharacters } from 'node:util';

import { type JSONReport, type JSONReportSuite, type JSONReportTest } from '@playwright/test/reporter';

interface Row {
    area: string;
    title: string;
    location: string;
    project: string;
    status: JSONReportTest['status'];
    duration: number;
    error: string;
}

interface Totals {
    passed: number;
    failed: number;
    flaky: number;
    skipped: number;
    duration: number;
}

const AREAS = ['api', 'ui', 'landing', 'flows'] as const;
const MS_IN_SECOND = 1000;
const SECONDS_IN_MINUTE = 60;
const ERROR_PREVIEW_LINES = 3;
const ERROR_PREVIEW_LENGTH = 200;

/** Root-level specs are the older end-to-end flows; everything else is named after its folder. */
function areaOf(file: string): string {
    const folder = file.split('/').at(-2);
    return folder && folder !== 'tests' ? folder : 'flows';
}

/** Flattens the nested suites into one row per test and project. */
function rowsOf(suites: JSONReportSuite[], titles: string[] = []): Row[] {
    return suites.flatMap((suite) => {
        const path = suite.title.endsWith('.ts') ? titles : [...titles, suite.title];
        const own = suite.specs.flatMap((spec) =>
            spec.tests.map((test) => ({
                area: areaOf(`tests/${spec.file}`),
                title: [...path, spec.title].join(' › '),
                location: `${spec.file}:${spec.line}`,
                project: test.projectName,
                status: test.status,
                duration: test.results.reduce((sum, result) => sum + result.duration, 0),
                error: stripVTControlCharacters(test.results.find((result) => result.error)?.error?.message ?? '')
                    .split('\n')
                    .filter((line) => line.trim())
                    .slice(0, ERROR_PREVIEW_LINES)
                    .join(' · ')
                    .slice(0, ERROR_PREVIEW_LENGTH),
            })),
        );
        return [...own, ...rowsOf(suite.suites ?? [], path)];
    });
}

/** Counts the rows by outcome. */
function totalsOf(rows: Row[]): Totals {
    return {
        passed: rows.filter((row) => row.status === 'expected').length,
        failed: rows.filter((row) => row.status === 'unexpected').length,
        flaky: rows.filter((row) => row.status === 'flaky').length,
        skipped: rows.filter((row) => row.status === 'skipped').length,
        duration: rows.reduce((sum, row) => sum + row.duration, 0),
    };
}

/** Formats milliseconds as `1m 05s` or `12.3s`. */
function formatDuration(ms: number): string {
    const seconds = ms / MS_IN_SECOND;
    if (seconds < SECONDS_IN_MINUTE) {
        return `${seconds.toFixed(1)}s`;
    }
    const minutes = Math.floor(seconds / SECONDS_IN_MINUTE);
    return `${minutes}m ${String(Math.round(seconds % SECONDS_IN_MINUTE)).padStart(2, '0')}s`;
}

/** One table row of counts; zero failures and flakes are left blank so the eye finds the real ones. */
function countCells(totals: Totals): string[] {
    return [
        String(totals.passed),
        totals.failed ? `**${totals.failed}**` : '',
        totals.flaky ? String(totals.flaky) : '',
        totals.skipped ? String(totals.skipped) : '',
        formatDuration(totals.duration),
    ];
}

/** A markdown table from a header and rows. */
function table(header: string[], rows: string[][]): string {
    const line = (cells: string[]): string => `| ${cells.join(' | ')} |`;
    return [line(header), line(header.map(() => '---')), ...rows.map(line)].join('\n');
}

/** A list of tests under a heading, or nothing when there are none. */
function section(heading: string, rows: Row[], withError: boolean): string {
    if (rows.length === 0) {
        return '';
    }
    const items = rows.map(
        (row) =>
            `- \`${row.project}\` ${row.title} (\`${row.location}\`)${withError && row.error ? `\n  > ${row.error}` : ''}`,
    );
    return `\n### ${heading}\n\n${items.join('\n')}\n`;
}

/** Builds the markdown summary of a merged run. */
function summaryOf(report: JSONReport): string {
    const rows = rowsOf(report.suites);
    const totals = totalsOf(rows);
    const verdict = totals.failed ? `❌ ${totals.failed} failed` : '✅ All tests passed';
    const areas = AREAS.filter((area) => rows.some((row) => row.area === area)).map((area) => [
        `**${area}**`,
        ...countCells(totalsOf(rows.filter((row) => row.area === area))),
    ]);
    return [
        `## E2E: ${verdict}`,
        '',
        `${rows.length} tests · ${formatDuration(report.stats.duration)} in total`,
        '',
        table(
            ['Area', 'Passed', 'Failed', 'Flaky', 'Skipped', 'Test time'],
            [...areas, ['**Total**', ...countCells(totals)]],
        ),
        section(
            'Failed',
            rows.filter((row) => row.status === 'unexpected'),
            true,
        ),
        section(
            'Flaky (passed on retry)',
            rows.filter((row) => row.status === 'flaky'),
            true,
        ),
        section(
            'Skipped',
            rows.filter((row) => row.status === 'skipped'),
            false,
        ),
    ].join('\n');
}

/** Prints the summary to the log and, on GitHub Actions, to the job summary page. */
function main(): void {
    const reportPath = process.argv[2];
    if (!reportPath) {
        throw new Error('usage: node scripts/ci-report.ts <report.json>');
    }
    const summary = summaryOf(JSON.parse(readFileSync(reportPath, 'utf8')) as JSONReport);
    process.stdout.write(`${summary}\n`);
    const summaryFile = process.env.GITHUB_STEP_SUMMARY;
    if (summaryFile) {
        appendFileSync(summaryFile, `${summary}\n`);
    }
}

main();
