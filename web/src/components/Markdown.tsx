import { useMemo } from "react";
import { renderMarkdown } from "../lib/markdown";

/** renderMarkdown escapes every character of source text and emits only a fixed tag set. */
export default function Markdown({ text }: { text: string }) {
  const html = useMemo(() => renderMarkdown(text), [text]);
  return <div className="md" dangerouslySetInnerHTML={{ __html: html }} />;
}
