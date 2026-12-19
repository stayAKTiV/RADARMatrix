export function CommandPromptMark({ size = 24 }: { size?: number }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true" focusable="false">
      <rect x="1" y="1" width="22" height="22" fill="#050505" stroke="#31d158" strokeWidth="1.5" />
      <path d="M5 7l4 5-4 5M11 17h8" fill="none" stroke="#31d158" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
