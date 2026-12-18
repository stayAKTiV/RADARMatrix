import { useEffect, useRef } from 'react';
import type { ReactNode } from 'react';

interface NeuralModulePanelProps {
  title: string;
  side: 'left' | 'right';
  onClose: () => void;
  children: ReactNode;
}

/**
 * Floating glass panel that hosts an existing Matrix module inside the
 * neural console. The brain renderer stays mounted behind it. Escape and
 * the close button dismiss the panel; focus is focused on the close control
 * on mount and returned to the invoking node by the console on close.
 */
export function NeuralModulePanel({ title, side, onClose, children }: NeuralModulePanelProps) {
  const closeRef = useRef<HTMLButtonElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    closeRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onCloseRef.current();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, []);

  return (
    <section className={`neural-panel neural-panel-${side}`} role="dialog" aria-label={title}>
      <header className="neural-panel-head">
        <h2>{title}</h2>
        <button ref={closeRef} className="neural-panel-close" onClick={onClose} aria-label={`Close ${title}`}>
          ×
        </button>
      </header>
      <div className="neural-panel-body">{children}</div>
    </section>
  );
}
