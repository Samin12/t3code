import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  VoiceConversation,
  voiceConversationLabels as labels,
  voiceReadAloudSettings,
  type VoiceConversationOptions,
} from "@t3tools/client-runtime/voice-input";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ProviderInteractionMode, RuntimeMode } from "@t3tools/contracts/providerPolicy";
import { useGT, useMessages } from "gt-react";
import { AudioLinesIcon, PhoneOffIcon, SendIcon, SkipForwardIcon } from "lucide-react";
import { useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";

import { getClientSettings } from "../../hooks/useSettings";
import { useStableCallback } from "../../hooks/useStableCallback";
import { useOwnerWindow } from "../../lib/ownerWindow";
import { cn, newMessageId } from "../../lib/utils";
import { readAloudController, VOICE_MODE_PLAYBACK_PREFIX } from "../../speech/readAloud";
import type { useEnvironmentSpeechInput } from "../../speech/useEnvironmentSpeechInput";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { environmentThreadDetails, startComposerTurn } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { toastManager } from "../ui/toast";
import { ComposerDictationLevel } from "./ComposerSpeechButton";
import { getComposerPromptLengthValidationMessage } from "./composerSubmission";
import { threadLinkOrigins } from "./MarkdownThreadLink";
import { VOICE_LEVEL_PILL_SURFACE } from "./VoiceInputPill";

type Props = {
  thread: ScopedThreadRef;
  runtimeMode: RuntimeMode;
  interactionMode: ProviderInteractionMode;
  selection: ModelSelection;
  speech: ReturnType<typeof useEnvironmentSpeechInput>;
  scrollToEndShown: boolean;
};

export function ComposerVoiceMode({
  thread,
  runtimeMode,
  interactionMode,
  selection,
  speech,
  scrollToEndShown,
}: Props) {
  const m = useMessages();
  const gt = useGT();
  const view = useOwnerWindow();
  const ownerKey = VOICE_MODE_PLAYBACK_PREFIX + scopedThreadKey(thread);
  const dispatch = useOrchestrationCommand(startComposerTurn, { reportFailure: false });
  const [host, setHost] = useState<HTMLElement | null>(null);
  const finish = useRef<VoiceConversationOptions["finishRecording"] | null>(null);
  const startRecording: VoiceConversationOptions["startRecording"] = useStableCallback(
    async (capture) => {
      if (view.document.hidden || !speech.available || speech.blocksSubmission) return false;
      const stop = await speech.startVoiceTurn(ownerKey, capture);
      if (capture.signal.aborted) return false;
      finish.current = stop;
      return stop !== null;
    },
  );
  const send = useStableCallback(async (text: string) => {
    const pending = appAtomRegistry.get(environmentThreadDetails.pendingRequestsAtom(thread));
    if (view.document.hidden || !pending || pending.approvals.length || pending.userInputs.length)
      throw new Error(m(labels.failed));
    const error = getComposerPromptLengthValidationMessage(text, m);
    if (error) throw new Error(error);
    const messageId = newMessageId();
    const result = await dispatch({
      environmentId: thread.environmentId,
      input: {
        threadId: thread.threadId,
        message: { messageId, role: "user", text, attachments: [] },
        runtimeMode,
        interactionMode,
        modelSelection: selection,
        dispatchMode: "queue",
      },
    });
    if (result._tag === "Failure") throw squashAtomCommandFailure(result);
    return messageId;
  });
  const speak = useStableCallback(
    async (reply: { messageId: string; text: string }, signal: AbortSignal) => {
      const id = ownerKey + ":" + reply.messageId;
      signal.addEventListener(
        "abort",
        () => readAloudController.stopMatching((key) => key === id),
        { once: true },
      );
      await readAloudController.start(
        id,
        reply.text,
        voiceReadAloudSettings(getClientSettings().readAloud),
        undefined,
        false,
        undefined,
        {
          appOrigins: threadLinkOrigins(thread.environmentId),
        },
      );
      const playback = readAloudController.getSnapshot();
      if (playback.status === "error") throw new Error(playback.error);
      if (playback.status !== "idle" && !signal.aborted)
        throw new Error(gt`Another reading is active.`);
    },
  );
  const onError = useStableCallback((error: unknown) => {
    toastManager.add({
      type: "error",
      title: m(labels.failed),
      description: error instanceof Error ? error.message : String(error),
    });
  });
  const finishRecording = useStableCallback(() => {
    const stop = finish.current;
    finish.current = null;
    return stop?.() ?? Promise.resolve(null);
  });
  const [conversation] = useState(
    () =>
      new VoiceConversation({
        startRecording,
        finishRecording,
        send,
        speak,
        onError,
      }),
  );
  const { phase, messageId } = useSyncExternalStore(
    conversation.subscribe,
    conversation.getSnapshot,
  );
  const active = phase !== "idle";

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a hidden or unmounted thread must relinquish capture, even during a permission request
  useLayoutEffect(() => {
    if (!active) return;
    if (speech.blocksSubmission) return conversation.end();
    const onVisibility = () => {
      if (view.document.hidden) conversation.end();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing || event.defaultPrevented) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      conversation.end();
    };
    const unwatch = readAloudController.subscribe(() => {
      const { status, id } = readAloudController.getSnapshot();
      const now = conversation.getSnapshot();
      if (
        status !== "idle" &&
        status !== "error" &&
        (now.phase !== "speaking" || id !== ownerKey + ":" + now.messageId)
      )
        conversation.end();
    });
    view.document.addEventListener("visibilitychange", onVisibility);
    view.addEventListener("pagehide", conversation.end);
    view.addEventListener("keydown", onKey, true);
    return () => {
      unwatch();
      view.document.removeEventListener("visibilitychange", onVisibility);
      view.removeEventListener("pagehide", conversation.end);
      view.removeEventListener("keydown", onKey, true);
      conversation.end();
    };
  }, [active, conversation, view, ownerKey, speech.blocksSubmission]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the reply may already have landed when the host acknowledges the spoken message
  useLayoutEffect(() => {
    if (phase !== "waiting" || !messageId) return;
    return appAtomRegistry.subscribe(
      environmentThreadDetails.threadAtom(thread),
      (detail) => {
        if (detail) conversation.update(detail.projection.runs, detail.projection.visibleTurnItems);
      },
      { immediate: true },
    );
  }, [conversation, phase, messageId, thread]);

  if (!active && (!speech.canTranscribe || !speech.available || speech.download)) return null;

  const label = m(active ? labels.end : labels.start);
  return (
    <>
      <SharedTooltipTrigger
        label={
          active ? (
            label
          ) : (
            <>
              <div>{label}</div>
              <div>{gt`Pause to send here. Replies play aloud.`}</div>
            </>
          )
        }
        render={
          <Button
            type="button"
            size="icon-pill"
            variant={active ? "destructive" : "ghost"}
            aria-label={label}
            aria-pressed={active}
            disabled={
              !active &&
              (!speech.available || speech.blocksSubmission || speech.state.phase === "error")
            }
            onPointerDown={(event) => event.preventDefault()}
            onClick={(event) => {
              if (active) return conversation.end();
              setHost(
                event.currentTarget.closest<HTMLElement>('[data-chat-composer-stack="true"]'),
              );
              readAloudController.stop();
              conversation.start();
            }}
          />
        }
      >
        {active ? <PhoneOffIcon /> : <AudioLinesIcon />}
      </SharedTooltipTrigger>
      {active && host
        ? createPortal(
            <div
              className={cn(
                "pointer-events-none absolute inset-x-0 bottom-full z-20 flex justify-center",
                scrollToEndShown ? "mb-12" : "mb-2",
              )}
            >
              <div
                className={cn(
                  VOICE_LEVEL_PILL_SURFACE,
                  "pointer-events-auto flex h-9 max-w-full items-center gap-2 rounded-full px-3",
                )}
              >
                <AudioLinesIcon className="size-4 shrink-0" />
                <span role="status" className="truncate text-sm font-medium">
                  {m(labels[phase])}
                </span>
                {phase === "listening" ? (
                  <div className="flex w-20 min-w-0">
                    <ComposerDictationLevel ownerKey={ownerKey} live size="compact" />
                  </div>
                ) : null}
                {phase === "listening" || phase === "speaking" ? (
                  <Button
                    type="button"
                    variant="secondary"
                    size="xs-pill"
                    onClick={phase === "listening" ? conversation.finish : conversation.skip}
                  >
                    {phase === "listening" ? <SendIcon /> : <SkipForwardIcon />}
                    {m(phase === "listening" ? labels.finish : labels.skip)}
                  </Button>
                ) : null}
              </div>
            </div>,
            host,
          )
        : null}
    </>
  );
}
