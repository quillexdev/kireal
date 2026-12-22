/** One upright line, the face of a coin, and one scratch that breaks at its end. */
export function Mark({ className = "size-7" }: { readonly className?: string }) {
  return (
    <svg viewBox="0 0 32 32" className={className} aria-hidden="true" focusable="false">
      <path className="fill-ink" d="M4 3h4.5v26H4z" />
      <path
        className="fill-streak"
        d="M22.2 3h6.3L16.8 16l2.4 2.7-3.3 3.4L10.5 16zM20.8 20.4l2.5 2.8-3.4 3.4-2.4-2.8zM24.9 25l3.6 4h-6.3l-.7-.7z"
      />
    </svg>
  );
}
