import { translatableError } from "../errors/translatable.ts";
import type { VoiceDraftSnapshot, VoiceInputState } from "./controller.ts";
import type { VoiceConversationOptions } from "./conversation.ts";

interface NativeVoiceSession {
  getSnapshot(): { readonly ownerKey: string | null; readonly state: VoiceInputState };
  subscribe(listener: () => void): () => void;
  setOwnerFocused(ownerKey: string, focused: boolean): void;
  start(target: {
    readonly ownerKey: string;
    readonly label: string;
    readonly recordingHandler: null;
    readonly readDraft: () => VoiceDraftSnapshot;
    readonly commitDraft: (text: string) => void;
    readonly onLevel: (rms: number, frameMillis: number) => void;
  }): Promise<void>;
  stop(): Promise<void>;
  cancel(ownerKey: string): void;
}

function captureError(state: VoiceInputState) {
  if (state.phase !== "error" || state.errorCode === "no-speech") return undefined;
  return state.i18nMessage ? translatableError(...state.i18nMessage) : new Error(state.error ?? "");
}

export function createNativeConversationRecorder(
  session: NativeVoiceSession,
  ownerKey: string,
  label: string,
): Pick<VoiceConversationOptions, "startRecording" | "finishRecording"> {
  let finish: (() => Promise<string | null>) | null = null;
  return {
    async startRecording({ signal, level, interrupted }) {
      if (signal.aborted || session.getSnapshot().state.phase !== "idle") return false;
      let transcript: string | null = null;
      let unsubscribe: (() => void) | undefined;
      let meter: typeof level | undefined = level;
      signal.addEventListener(
        "abort",
        () => {
          unsubscribe?.();
          // Native draft targets can outlive their screens until the next recording.
          meter = undefined;
          transcript = null;
          finish = null;
          session.cancel(ownerKey);
          session.setOwnerFocused(ownerKey, false);
        },
        { once: true },
      );
      session.setOwnerFocused(ownerKey, true);
      if (signal.aborted) return false;
      await session.start({
        ownerKey,
        label,
        recordingHandler: null,
        readDraft: () => ({ ownerKey, text: "", selection: { start: 0, end: 0 } }),
        commitDraft: (text) => {
          transcript = text;
        },
        onLevel: (rms, ms) => meter?.(rms, ms),
      });
      if (signal.aborted || session.getSnapshot().ownerKey !== ownerKey) return false;
      const state = session.getSnapshot().state;
      const error = captureError(state);
      if (error) throw error;
      if (state.phase !== "recording") return false;
      unsubscribe = session.subscribe(() => {
        const next = session.getSnapshot();
        if (next.ownerKey !== ownerKey || next.state.phase !== "recording")
          interrupted(captureError(next.state));
      });
      finish = async () => {
        unsubscribe?.();
        if (session.getSnapshot().ownerKey !== ownerKey || signal.aborted) return null;
        await session.stop();
        if (signal.aborted || session.getSnapshot().ownerKey !== ownerKey) return null;
        const failure = captureError(session.getSnapshot().state);
        if (failure) throw failure;
        return transcript;
      };
      return true;
    },
    finishRecording: () => finish?.() ?? Promise.resolve(null),
  };
}
