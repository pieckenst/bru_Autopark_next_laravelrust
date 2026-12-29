import { useEffect, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from 'react';

type Props = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'aria-label' | 'children'> & {
    label: string;
    icon: ReactNode;
    trailing?: ReactNode;
    compactAtNarrow?: boolean;
};

export function ResponsiveButton({
    label,
    icon,
    trailing,
    compactAtNarrow = false,
    className,
    type = 'button',
    ...buttonProps
}: Props) {
    const buttonRef = useRef<HTMLButtonElement>(null);
    const labelRef = useRef<HTMLSpanElement>(null);
    const iconRef = useRef<HTMLSpanElement>(null);
    const [autoCompact, setAutoCompact] = useState(false);

    useEffect(() => {
        const button = buttonRef.current;
        const labelElement = labelRef.current;
        if (!button || !labelElement) return;

        let disposed = false;
        const probe = document.createElement('span');
        probe.className = 'responsive-button-label';
        probe.textContent = label;
        probe.style.position = 'fixed';
        probe.style.left = '-10000px';
        probe.style.top = '0';
        probe.style.display = 'inline-block';
        probe.style.width = 'max-content';
        probe.style.minWidth = 'max-content';
        probe.style.maxWidth = 'none';
        probe.style.whiteSpace = 'nowrap';
        probe.style.overflowWrap = 'normal';
        probe.style.wordBreak = 'normal';
        probe.style.visibility = 'hidden';
        document.body.append(probe);

        const measure = () => {
            if (disposed) return;
            if (compactAtNarrow && window.matchMedia('(max-width: 600px)').matches) {
                setAutoCompact(false);
                return;
            }

            const wasCompact = button.classList.contains('responsive-button--auto-compact');
            if (wasCompact) button.classList.remove('responsive-button--auto-compact');

            const buttonStyle = getComputedStyle(button);
            const labelStyle = getComputedStyle(labelElement);
            probe.style.fontFamily = labelStyle.fontFamily;
            probe.style.fontSize = labelStyle.fontSize;
            probe.style.fontWeight = labelStyle.fontWeight;
            probe.style.fontStyle = labelStyle.fontStyle;
            probe.style.fontVariant = labelStyle.fontVariant;
            probe.style.lineHeight = labelStyle.lineHeight;
            probe.style.letterSpacing = labelStyle.letterSpacing;
            probe.style.wordSpacing = labelStyle.wordSpacing;
            probe.style.textTransform = labelStyle.textTransform;

            const trailingElements = [...button.children].filter(
                (child) => child !== labelElement && child !== iconRef.current,
            );
            const trailingWidth = trailingElements.reduce((width, child) => {
                const style = getComputedStyle(child);
                return width + (style.display === 'none' ? 0 : child.getBoundingClientRect().width);
            }, 0);
            const visibleTrailingCount = trailingElements.filter(
                (child) => getComputedStyle(child).display !== 'none',
            ).length;
            const iconElement = iconRef.current;
            const iconVisible = iconElement !== null && getComputedStyle(iconElement).display !== 'none';
            const iconWidth = iconVisible ? iconElement.getBoundingClientRect().width : 0;
            const gap = Number.parseFloat(buttonStyle.columnGap) || Number.parseFloat(buttonStyle.gap) || 0;
            const availableWidth =
                button.clientWidth -
                (Number.parseFloat(buttonStyle.paddingLeft) || 0) -
                (Number.parseFloat(buttonStyle.paddingRight) || 0) -
                trailingWidth -
                iconWidth -
                gap * (visibleTrailingCount + Number(iconVisible));
            const needsIcon = probe.getBoundingClientRect().width > availableWidth + 0.5;

            if (wasCompact) button.classList.add('responsive-button--auto-compact');
            setAutoCompact(needsIcon);
        };

        const resizeTarget = button.parentElement;
        const resizeObserver =
            typeof ResizeObserver === 'undefined' || !resizeTarget ? undefined : new ResizeObserver(measure);
        if (resizeObserver && resizeTarget) resizeObserver.observe(resizeTarget);
        window.addEventListener('resize', measure);
        void document.fonts?.ready.then(measure);
        measure();

        return () => {
            disposed = true;
            resizeObserver?.disconnect();
            window.removeEventListener('resize', measure);
            probe.remove();
        };
    }, [className, compactAtNarrow, label, trailing]);

    const classes = `responsive-button${compactAtNarrow ? ' responsive-button--compact-narrow' : ''}${
        autoCompact ? ' responsive-button--auto-compact' : ''
    }${className ? ' ' + className : ''}`;

    return (
        <button {...buttonProps} ref={buttonRef} type={type} className={classes} aria-label={label} title={label}>
            <span className="responsive-button-icon" aria-hidden="true" ref={iconRef}>
                {icon}
            </span>
            <span className="responsive-button-label" ref={labelRef}>
                {label}
            </span>
            {trailing}
        </button>
    );
}
