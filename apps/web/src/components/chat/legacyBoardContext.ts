/** Earlier desktop builds appended linked boards to the stored message text. */
export function splitLegacyBoardContext(text: string): { text: string; context: string | null } {
  const opening = "\n\n<heptabase_session_context>\n";
  const closing = "\n</heptabase_session_context>";
  if (!text.endsWith(closing)) return { text, context: null };
  const start = text.lastIndexOf(opening + "This session is linked to Heptabase whiteboard ");
  if (start < 0) return { text, context: null };
  return {
    text: text.slice(0, start),
    context: text.slice(start + opening.length, -closing.length),
  };
}
