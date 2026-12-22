import { CopyButton } from "./copy";

/** Text to copy into a terminal or an editor. */
export function CodeBlock({ children, what = "code" }: { readonly children: string; readonly what?: string }) {
  const text = children.trim();
  return (
    <div className="relative border border-line bg-surface">
      {/* biome-ignore lint/a11y/noNoninteractiveTabindex: long lines scroll, and the keyboard has to reach them */}
      <pre tabIndex={0} className="overflow-x-auto p-4 pr-14 font-mono text-13 leading-relaxed">
        <code>{text}</code>
      </pre>
      <span className="absolute top-4 right-1">
        <CopyButton text={text} what={what} />
      </span>
    </div>
  );
}
