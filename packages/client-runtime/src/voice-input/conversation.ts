import type { MessageId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2ProjectedTurnItem,
  OrchestrationV2Run,
} from "@t3tools/contracts/orchestrationV2";
import { DEFAULT_READ_ALOUD_SETTINGS, type ReadAloudSettings } from "@t3tools/contracts/readAloud";
import { msg } from "gt-i18n";

export const voiceConversationLabels = {
  start: msg("Start voice mode"),
  end: msg("End voice mode"),
  finish: msg("Send now"),
  skip: msg("Skip reply"),
  starting: msg("Starting…"),
  listening: msg("Listening…"),
  transcribing: msg("Transcribing…"),
  waiting: msg("Waiting for reply…"),
  speaking: msg("Speaking…"),
  failed: msg("Voice mode stopped"),
};

export function voiceReadAloudSettings(settings: ReadAloudSettings): ReadAloudSettings {
  return settings.provider === "off"
    ? {
        ...DEFAULT_READ_ALOUD_SETTINGS,
        provider: "system",
        speed: settings.speed,
        language: settings.language,
        skipCodeBlocks: settings.skipCodeBlocks,
      }
    : settings;
}

type Snapshot = {
  readonly phase: "idle" | "starting" | "listening" | "transcribing" | "waiting" | "speaking";
  readonly messageId: MessageId | null;
};

export type VoiceConversationOptions = {
  readonly startRecording: (capture: {
    readonly signal: AbortSignal;
    readonly level: (rms: number, frameMillis: number) => void;
    readonly interrupted: (error?: unknown) => void;
  }) => Promise<boolean>;
  readonly finishRecording: () => Promise<string | null>;
  readonly send: (text: string) => Promise<MessageId>;
  readonly speak: (
    reply: { readonly messageId: MessageId; readonly text: string },
    signal: AbortSignal,
  ) => Promise<void>;
  readonly onError: (error: unknown) => void;
};

// Use captured audio duration, not wall time: the UI can receive several frames together.
function utteranceDetector() {
  let quiet = 0;
  let voiced = 0;
  let elapsed = 0;
  let floor = 0.002;
  let low = Infinity;
  let high = 0;
  return (rms: number, ms: number) => {
    elapsed += ms;
    // A steady fan can already be above the threshold when the microphone opens.
    if (elapsed - ms < 400) {
      low = Math.min(low, rms);
      high = Math.max(high, rms);
      if (elapsed >= 400 && high < low * 1.6) {
        floor = high;
        voiced = 0;
      }
    }
    if (rms > Math.max(0.008, floor * 3)) {
      voiced += ms;
      quiet = 0;
    } else {
      floor += (rms - floor) * 0.1;
      quiet += ms;
      if (quiet >= 250 && voiced < 180) voiced = 0;
    }
    if (voiced >= 180 && quiet >= 1_100) return "finish";
    if ((voiced < 180 && elapsed >= 60_000) || elapsed >= 300_000) return "end";
    return "listen";
  };
}

const idle: Snapshot = { phase: "idle", messageId: null };

/** One foreground thread owns the microphone until the user leaves or ends the conversation. */
export class VoiceConversation {
  private snapshot = idle;
  private readonly listeners = new Set<() => void>();
  private current: AbortController | null = null;
  private readonly options: VoiceConversationOptions;

  constructor(options: VoiceConversationOptions) {
    this.options = options;
  }

  readonly getSnapshot = () => this.snapshot;
  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  private publish(phase: Snapshot["phase"], messageId: MessageId | null = null) {
    this.snapshot = phase === "idle" ? idle : { phase, messageId };
    for (const listener of this.listeners) listener();
  }

  readonly end = () => {
    if (this.current === null) return;
    const previous = this.current;
    this.current = null;
    previous.abort();
    this.publish("idle");
  };

  private fail(owner: AbortController, error: unknown) {
    if (this.current !== owner) return;
    this.end();
    this.options.onError(error);
  }

  readonly start = () => {
    if (this.current === null) void this.listen();
  };

  private async listen() {
    const previous = this.current;
    const owner = new AbortController();
    this.current = owner;
    previous?.abort();
    this.publish("starting");
    const detect = utteranceDetector();
    try {
      const started = await this.options.startRecording({
        signal: owner.signal,
        level: (rms, ms) => {
          if (this.current !== owner || this.snapshot.phase !== "listening") return;
          const action = detect(rms, ms);
          if (action === "finish") this.finish();
          if (action === "end") this.end();
        },
        interrupted: (error) => {
          if (error !== undefined) this.fail(owner, error);
          else if (this.current === owner) this.end();
        },
      });
      if (this.current !== owner) return;
      if (started) this.publish("listening");
      else this.end();
    } catch (error) {
      this.fail(owner, error);
    }
  }

  readonly finish = () => {
    if (this.current && this.snapshot.phase === "listening") void this.submit(this.current);
  };

  private async submit(owner: AbortController) {
    this.publish("transcribing");
    try {
      const text = (await this.options.finishRecording())?.trim();
      if (this.current !== owner) return;
      if (!text) return this.end();
      const waiting = new AbortController();
      this.current = waiting;
      owner.abort();
      this.publish("waiting");
      try {
        const messageId = await this.options.send(text);
        if (this.current === waiting) this.publish("waiting", messageId);
      } catch (error) {
        this.fail(waiting, error);
      }
    } catch (error) {
      this.fail(owner, error);
    }
  }

  update(runs: readonly OrchestrationV2Run[], items: readonly OrchestrationV2ProjectedTurnItem[]) {
    const { phase, messageId } = this.snapshot;
    if (phase !== "waiting" || !messageId || !this.current) return;
    const run = runs.findLast((candidate) => candidate.userMessageId === messageId);
    if (!run) return;
    if (run.status === "completed") {
      const answer = items.findLast(
        ({ item }) =>
          item.runId === run.id &&
          item.type === "assistant_message" &&
          item.delivery !== "async" &&
          (item.phase === undefined || item.phase === "final_answer") &&
          (!run.providerThreadId ||
            !item.providerThreadId ||
            item.providerThreadId === run.providerThreadId),
      )?.item;
      if (answer?.type !== "assistant_message" || !answer.text.trim()) return this.end();
      if (!answer.streaming) void this.play(this.current, answer);
    } else if (
      run.status === "failed" ||
      run.status === "interrupted" ||
      run.status === "cancelled" ||
      run.status === "rolled_back"
    ) {
      this.end();
    }
  }

  private async play(owner: AbortController, reply: { messageId: MessageId; text: string }) {
    this.publish("speaking", reply.messageId);
    try {
      await this.options.speak(reply, owner.signal);
      if (this.current === owner) void this.listen();
    } catch (error) {
      this.fail(owner, error);
    }
  }

  readonly skip = () => {
    if (this.snapshot.phase !== "speaking") return;
    void this.listen();
  };
}
