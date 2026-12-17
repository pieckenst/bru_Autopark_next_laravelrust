import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vite-plus/test';
import { Planning } from './Dispatch';
import type { Board } from './model';

const proposal = { rows: [], score: { missed: 0, meters: 0, changes: 0, reserves: 0 } };
const calculation = {
    id: 3,
    revision: 8,
    alternatives: {
        active_trips: 3,
        allow_reserve: false,
        requested: null,
        baseline: proposal,
        greedy: proposal,
        best: proposal,
        visited: 1,
        limited: false,
    },
} satisfies NonNullable<Board['calculation']>;
const plan = {
    version: 3,
    calculation_id: calculation.id,
    method: 'best',
    reason: 'Согласованное назначение',
    created_at: '2026-12-17T12:27:00Z',
    rows: [],
} satisfies Board['plans'][number];

function render(
    revision: number,
    plans: Board['plans'] = [],
    calc: Board['calculation'] = calculation,
    permissions: string[] = ['dispatcher'],
) {
    const b = {
        role: 'viewer',
        office: { permissions },
        revision,
        plans,
        calculation: calc,
        crews: [],
        trips: [],
    };
    return renderToStaticMarkup(<Planning b={b} open={() => undefined} />);
}

function approvalButtons(html: string) {
    return [...html.matchAll(/<button([^>]*)>Утвердить<\/button>/g)].map((match) => match[1]);
}

describe('Planning calculation status', () => {
    it('allows approval of a fresh proposal', () => {
        const html = render(calculation.revision);
        expect(html).not.toContain('Данные парка изменились после расчёта');
        const buttons = approvalButtons(html);
        expect(buttons).toHaveLength(2);
        expect(buttons.every((attributes) => !attributes.includes('disabled'))).toBe(true);
    });

    it('identifies the comparison-only baseline during a replacement check', () => {
        const requested = {
            ...calculation,
            alternatives: { ...calculation.alternatives, requested: { trip: 1, crew: 2 } },
        };
        expect(render(calculation.revision, [], requested)).toContain(
            'исходный вариант сравнения без обязательной замены',
        );
    });

    it('does not expose approval controls without the dispatcher permission', () => {
        expect(approvalButtons(render(calculation.revision, [], calculation, []))).toHaveLength(0);
    });

    it('shows the confirmed active version after approval advances the revision', () => {
        for (const revision of [9, 12]) {
            const html = render(revision, [plan]);
            expect(html).toContain('Расчёт утверждён · версия 3');
            expect(html).toContain('Действующая версия плана');
            expect(html).toContain('Выбран при утверждении');
            expect(html).toContain('Проверка прежнего плана');
            expect(html).not.toContain('Данные парка изменились после расчёта');
            expect(approvalButtons(html)).toHaveLength(0);
        }
    });

    it('identifies an approved historical calculation when a newer plan is active', () => {
        const html = render(10, [{ ...plan, version: 4, calculation_id: 4 }, plan]);
        expect(html).toContain('Расчёт утверждён · версия 3');
        expect(html).toContain('Сейчас действует версия 4');
        expect(html).not.toContain('Данные парка изменились после расчёта');
        expect(approvalButtons(html)).toHaveLength(0);
    });

    it('keeps approval disabled for a stale unapproved calculation even with identical assignments', () => {
        const html = render(9, [{ ...plan, calculation_id: 4 }]);
        expect(html).not.toContain('Расчёт утверждён · версия');
        expect(html).toContain('Данные парка изменились после расчёта');
        const buttons = approvalButtons(html);
        expect(buttons).toHaveLength(2);
        expect(buttons.every((attributes) => attributes.includes('disabled'))).toBe(true);
    });

    it('does not show a stale warning when no calculation exists', () => {
        const html = render(8, [], null);
        expect(html).not.toContain('Данные парка изменились после расчёта');
        expect(approvalButtons(html)).toHaveLength(0);
    });
});
