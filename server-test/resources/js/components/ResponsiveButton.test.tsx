import { renderToStaticMarkup } from 'react-dom/server';
import { ChevronRight } from 'lucide-react';
import { describe, expect, it } from 'vite-plus/test';
import { ResponsiveButton } from './ResponsiveButton';

describe('ResponsiveButton', () => {
    it('keeps the full accessible label and provides an icon fallback', () => {
        const html = renderToStaticMarkup(
            <ResponsiveButton type="submit" label="Продолжить вход" icon={<ChevronRight />} compactAtNarrow />,
        );

        expect(html).toContain('responsive-button responsive-button--compact-narrow');
        expect(html).toContain('aria-label="Продолжить вход"');
        expect(html).toContain('title="Продолжить вход"');
        expect(html).toContain('class="responsive-button-label">Продолжить вход</span>');
        expect(html).toContain('class="responsive-button-icon" aria-hidden="true"><svg');
        expect(html.indexOf('class="responsive-button-icon"')).toBeLessThan(
            html.indexOf('class="responsive-button-label"'),
        );
        expect(html).toContain('type="submit"');
    });

    it('preserves button state and trailing status content', () => {
        const html = renderToStaticMarkup(
            <ResponsiveButton
                label="Обновить смену"
                icon={<ChevronRight />}
                disabled
                aria-busy="true"
                trailing={<i className="dot" aria-hidden="true" />}
            />,
        );

        expect(html).toContain('disabled=""');
        expect(html).toContain('aria-busy="true"');
        expect(html).toContain('<i class="dot" aria-hidden="true"></i>');
    });
});
