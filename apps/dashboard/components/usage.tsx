import Link from 'next/link';
import type { ReactNode } from 'react';

/** P4 S7: parts the AI usage of a workspace and the AI cost of the platform share. */
export const TASK_LABEL: Record<string, string> = {
  'site-edit': 'Site edits',
  'site-copy': 'Site text',
  seo: 'Search text (SEO)',
  'design-audit': 'Design check',
  extraction: 'Reading details',
};
export const taskLabel = (task: string) => TASK_LABEL[task] ?? task;

/** en-US: the Indian and British short names are three letters, except "Sept". */
const monthLabel = (month: string) =>
  new Intl.DateTimeFormat('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' }).format(
    new Date(`${month}-01`),
  );

export const count = (n: number) => n.toLocaleString('en-IN');

/**
 * The months to choose from, newest first; the newest has no parameter, so its link never goes stale. The page keeps its
 * place: the figures are below the first screen.
 */
export function MonthNav({ months, current, path }: { months: string[]; current: string; path: string }) {
  return (
    <nav aria-label="Month" className="flex flex-wrap gap-1 text-sm">
      {months.map((m, i) => (
        <Link
          key={m}
          href={i === 0 ? path : `${path}?month=${m}`}
          scroll={false}
          aria-current={m === current ? 'page' : undefined}
          className={`rounded-md px-3 py-1.5 ${m === current ? 'bg-slate-900 text-white' : 'hover:bg-slate-100'}`}
        >
          {monthLabel(m)}
        </Link>
      ))}
    </nav>
  );
}

/** A small table: the first column is text, the others are numbers. Scrolls by itself on a narrow screen. */
export function FigureTable({
  label,
  head,
  rows,
}: {
  label: string;
  head: string[];
  rows: Array<{ key: string; cells: ReactNode[] }>;
}) {
  return (
    <div role="region" aria-label={label} tabIndex={0} className="overflow-x-auto">
      <table className="w-full text-left text-sm">
        <thead className="text-xs text-slate-600">
          <tr>
            {head.map((h, i) => (
              <th key={h} scope="col" className={`py-2 pr-4 font-medium ${i ? 'text-right' : ''}`}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {rows.map((row) => (
            <tr key={row.key}>
              {row.cells.map((cell, i) => (
                <td key={head[i]} className={`py-2 pr-4 ${i ? 'text-right whitespace-nowrap' : ''}`}>
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
