import { useEffect, useState } from 'react';

export function useAutoHideControls() {
    const [hidden, setHidden] = useState(false);

    useEffect(() => {
        const getScrollY = () => document.scrollingElement?.scrollTop ?? window.scrollY;
        let previousY = getScrollY();
        let direction = 0;
        let distance = 0;
        const hiddenControls = '.shell header, .shell .identity';
        const updateControls = () => {
            const nextY = getScrollY();
            const delta = nextY - previousY;
            previousY = nextY;
            if (nextY < 24) {
                direction = 0;
                distance = 0;
                setHidden(false);
                return;
            }
            if (delta === 0) return;

            const nextDirection = delta > 0 ? 1 : -1;
            if (nextDirection !== direction) {
                direction = nextDirection;
                distance = 0;
            }
            distance += Math.abs(delta);

            const focusInControls =
                document.activeElement instanceof Element && document.activeElement.closest(hiddenControls) !== null;
            if (focusInControls || (direction < 0 && distance >= 8)) setHidden(false);
            else if (direction > 0 && distance >= 12) setHidden(true);
        };
        const showFocusedControls = (event: FocusEvent) => {
            if (event.target instanceof Element && event.target.closest(hiddenControls)) setHidden(false);
        };
        document.addEventListener('scroll', updateControls, { capture: true, passive: true });
        window.addEventListener('scroll', updateControls, { passive: true });
        window.addEventListener('resize', updateControls);
        document.addEventListener('focusin', showFocusedControls);
        return () => {
            document.removeEventListener('scroll', updateControls, true);
            window.removeEventListener('scroll', updateControls);
            window.removeEventListener('resize', updateControls);
            document.removeEventListener('focusin', showFocusedControls);
        };
    }, []);

    return { hidden, reveal: () => setHidden(false) };
}
