import { MessageId, NodeId, ProviderThreadId, RunId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2ProjectedTurnItem,
  OrchestrationV2Run,
} from "@t3tools/contracts/orchestrationV2";
import { expect, it, vi } from "vite-plus/test";
import { v2MessageRow, v2Now, v2Projection } from "../state/orchestrationV2TestFixtures.ts";
import { VoiceConversation, type VoiceConversationOptions } from "./conversation.ts";

const run: OrchestrationV2Run = {
  id: RunId.make("spoken-run"),
  threadId: v2Projection.thread.id,
  ordinal: 1,
  providerInstanceId: v2Projection.thread.providerInstanceId,
  modelSelection: v2Projection.thread.modelSelection,
  providerThreadId: ProviderThreadId.make("main"),
  userMessageId: MessageId.make("spoken"),
  rootNodeId: NodeId.make("root"),
  activeAttemptId: null,
  status: "completed",
  requestedAt: v2Now,
  startedAt: v2Now,
  completedAt: v2Now,
  checkpointId: null,
  contextHandoffId: null,
};

function answer(
  text: string,
  overrides: Partial<
    Extract<OrchestrationV2ProjectedTurnItem["item"], { type: "assistant_message" }>
  > = {},
): OrchestrationV2ProjectedTurnItem {
  const row = v2MessageRow(text, 2);
  if (row.item.type !== "user_message") throw new Error("Expected message fixture");
  return {
    ...row,
    item: {
      ...row.item,
      type: "assistant_message",
      text,
      streaming: false,
      messageId: MessageId.make(text),
      nodeId: NodeId.make("provider-item"),
      providerThreadId: run.providerThreadId,
      runId: run.id,
      ...overrides,
    },
  };
}

function setup() {
  const startRecording = vi
    .fn<VoiceConversationOptions["startRecording"]>()
    .mockResolvedValue(true);
  const finishRecording = vi
    .fn<VoiceConversationOptions["finishRecording"]>()
    .mockResolvedValue("  Check my tests.  ");
  const send = vi.fn<VoiceConversationOptions["send"]>().mockResolvedValue(run.userMessageId);
  const playback = Promise.withResolvers<void>();
  const speak = vi.fn<VoiceConversationOptions["speak"]>().mockReturnValue(playback.promise);
  const onError = vi.fn();
  const conversation = new VoiceConversation({
    startRecording,
    finishRecording,
    send,
    speak,
    onError,
  });
  const next = (phase: ReturnType<VoiceConversation["getSnapshot"]>["phase"]) =>
    new Promise<void>((resolve) => {
      const off = conversation.subscribe(() => {
        const current = conversation.getSnapshot();
        if (current.phase !== phase || (phase === "waiting" && !current.messageId)) return;
        off();
        resolve();
      });
    });
  const listen = async () => {
    const ready = next("listening");
    conversation.start();
    await ready;
    return startRecording.mock.lastCall![0];
  };
  return {
    conversation,
    listen,
    next,
    startRecording,
    finishRecording,
    send,
    speak,
    onError,
    playback,
  };
}

it("sends once after speech and a pause, then listens again only after its own completed reply", async () => {
  const { conversation, listen, next, startRecording, finishRecording, send, speak, playback } =
    setup();
  const mic = await listen();
  const frames = (count: number, level: number) => {
    for (let index = 0; index < count; index++) mic.level(level, 100);
  };
  frames(25, 0.002);
  frames(1, 0.5);
  frames(15, 0);
  frames(5, 0.05);
  frames(8, 0.001);
  expect(finishRecording).not.toHaveBeenCalled();
  const sent = next("waiting");
  frames(6, 0.035);
  frames(18, 0);
  conversation.finish();
  await sent;
  expect(mic.signal.aborted).toBe(true);
  expect(send).toHaveBeenCalledExactlyOnceWith("Check my tests.");
  conversation.update([{ ...run, status: "running" }], [answer("working")]);
  conversation.update([run], [answer("stream", { streaming: true })]);
  expect(speak).not.toHaveBeenCalled();
  const items = [
    answer("Ready."),
    answer("Background", { delivery: "async" }),
    answer("Progress", { phase: "commentary" }),
    answer("Child", { providerThreadId: ProviderThreadId.make("child") }),
    answer("Unrelated", { runId: RunId.make("other") }),
  ];
  conversation.update([run], items);
  conversation.update([run], items);
  expect(speak).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ text: "Ready." }),
    expect.any(AbortSignal),
  );
  expect(startRecording).toHaveBeenCalledTimes(1);
  const resumed = next("listening");
  playback.resolve();
  await resumed;
  expect(startRecording).toHaveBeenCalledTimes(2);
  conversation.end();
});

it("drops late transcripts and replies when the thread changes or the user ends voice mode", async () => {
  const { conversation, listen, finishRecording, next, send, speak, playback, startRecording } =
    setup();
  const stale = Promise.withResolvers<string>();
  finishRecording.mockReturnValueOnce(stale.promise);
  const old = await listen();
  conversation.finish();
  conversation.end();
  expect(old.signal.aborted).toBe(true);
  const active = await listen();
  stale.resolve("never send");
  old.interrupted();
  const sent = next("waiting");
  conversation.finish();
  await sent;
  expect(active.signal.aborted).toBe(true);
  expect(send).toHaveBeenCalledExactlyOnceWith("Check my tests.");
  conversation.update([run], [answer("Done")]);
  conversation.end();
  expect(speak.mock.lastCall?.[1].aborted).toBe(true);
  playback.resolve();
  await playback.promise;
  expect(startRecording).toHaveBeenCalledTimes(2);
  expect(conversation.getSnapshot().phase).toBe("idle");
});

it("times out silently without a transcript, and releases the microphone on interruption", async () => {
  const { listen, send, finishRecording, onError } = setup();
  const mic = await listen();
  for (let i = 0; i < 600; i++) mic.level(0.001, 100);
  expect(mic.signal.aborted).toBe(true);
  expect(finishRecording).not.toHaveBeenCalled();
  const fan = await listen();
  for (let i = 0; i < 600; i++) fan.level(i % 2 ? 0.015 : 0.017, 100);
  expect(fan.signal.aborted).toBe(true);
  expect(finishRecording).not.toHaveBeenCalled();
  const nextMic = await listen();
  nextMic.interrupted(new Error("Microphone unplugged"));
  expect(onError).toHaveBeenCalledOnce();
  expect(nextMic.signal.aborted).toBe(true);
  expect(send).not.toHaveBeenCalled();
});

it("skips the rest of a spoken answer without letting a late playback completion restart the mic", async () => {
  const { conversation, listen, next, startRecording, speak, playback } = setup();
  await listen();
  const sent = next("waiting");
  conversation.finish();
  await sent;
  conversation.update([run], [answer("Long reply")]);
  const again = next("listening");
  conversation.skip();
  await again;
  expect(speak.mock.lastCall?.[1].aborted).toBe(true);
  playback.resolve();
  await playback.promise;
  expect(startRecording).toHaveBeenCalledTimes(2);
  conversation.end();
});
