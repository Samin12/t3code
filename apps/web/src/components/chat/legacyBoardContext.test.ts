import { describe, expect, it } from "vite-plus/test";
import { splitLegacyBoardContext } from "./legacyBoardContext";

describe("legacy board context", () => {
  it("keeps archived board context separately readable", () => {
    const text = "What is on this board?";
    const context =
      'This session is linked to Heptabase whiteboard "Our board" (id).\ncard: new note';
    const suffix = `\n\n<heptabase_session_context>\n${context}\n</heptabase_session_context>`;
    expect(splitLegacyBoardContext(text + suffix)).toEqual({ text, context });
  });

  it("keeps a user's own mention of context tags visible", () => {
    const text = "Explain\n\n<heptabase_session_context>\nexample\n</heptabase_session_context>";
    expect(splitLegacyBoardContext(text)).toEqual({ text, context: null });
  });
});
