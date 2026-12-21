import type { HTMLAttributes } from 'react';

export type CodiconName =
  | 'files' | 'search' | 'terminal' | 'extensions' | 'plug' | 'power'
  | 'refresh' | 'shield' | 'folder' | 'folder-opened' | 'file' | 'file-code'
  | 'json' | 'markdown' | 'file-css' | 'file-html' | 'chevron-right';

export function Codicon({ name, className, ...props }: HTMLAttributes<HTMLSpanElement> & { name: CodiconName }) {
  return <span aria-hidden="true" className={['codicon', `codicon-${name}`, className].filter(Boolean).join(' ')} {...props} />;
}
