export function CommandPromptMark({ size = 24 }: { size?: number }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true" focusable="false">
      <rect x="1" y="1" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.2" />
      <path d="M5 7l4 5-4 5M11 17h8" fill="none" stroke="var(--neural-green, #3dff8a)" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
