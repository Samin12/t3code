import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { atomCommandFailureMessage } from "@t3tools/client-runtime/state/runtime";
import {
  VoiceConversation,
  createNativeConversationRecorder,
  voiceConversationLabels,
  type VoiceConversationOptions,
} from "@t3tools/client-runtime/voice-input";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { MessageId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { readAloudText, splitReadAloudText } from "@t3tools/shared/read-aloud";
import { useNavigation } from "nitro-ui-navigation";
import { useId, useLayoutEffect, useMemo, useSyncExternalStore } from "react";

import { m } from "../../i18n/messages.ts";
import { currentAppState, onAppStateChange } from "../../platform/deviceSignals.ts";
import { randomUUID } from "../../platform/native.ts";
import { readEnvironmentScope } from "../../state/server.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import {
  environmentThreadDetails,
  environmentThreadShells,
  sendMessage,
} from "../../state/threads.ts";
import { getNativeVoice } from "../../state/voice.ts";
import { globalVoiceSession as session } from "../voice/voiceSession.ts";

const speak: VoiceConversationOptions["speak"] = async ({ text }, signal) => {
  const voice = getNativeVoice();
  const stop = () => voice.stopSpeaking();
  signal.addEventListener("abort", stop, { once: true });
  try {
    for (const part of splitReadAloudText(readAloudText(text, true))) {
      if (signal.aborted) break;
      await voice.speak(part);
    }
  } finally {
    signal.removeEventListener("abort", stop);
  }
};

async function sendSpokenMessage(threadRef: ScopedThreadRef, text: string) {
  const requests = appAtomRegistry.get(environmentThreadDetails.pendingRequestsAtom(threadRef));
  const shell = appAtomRegistry.get(environmentThreadShells.threadShellAtom(threadRef));
  if (
    currentAppState() === "background" ||
    !readEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope) ||
    !requests ||
    !shell ||
    shell.hasPendingApprovals ||
    shell.hasPendingUserInput ||
    shell.pendingSubagentRequest ||
    requests.approvals.length ||
    requests.userInputs.length
  )
    throw new Error(m(voiceConversationLabels.failed));
  const queuedMessageId = MessageId.make(randomUUID());
  const result = await sendMessage({ ...threadRef, queuedMessageId, text });
  if (!result) throw new Error(m(voiceConversationLabels.failed));
  if (result._tag === "Failure") throw new Error(atomCommandFailureMessage(result, m));
  return queuedMessageId;
}

export function useVoiceConversation(input: {
  threadRef: ScopedThreadRef;
  enabled: boolean;
  onError: (message: string | null) => void;
}) {
  const { threadRef, enabled, onError } = input;
  const ownerKey = `conversation:${threadRef.environmentId}:${threadRef.threadId}:${useId()}`;
  const navigation = useNavigation();
  const conversation = useMemo(
    () =>
      new VoiceConversation({
        ...createNativeConversationRecorder(
          session,
          ownerKey,
          m(voiceConversationLabels.listening),
        ),
        send: (text) => sendSpokenMessage(threadRef, text),
        speak,
        onError: (error) =>
          onError(errorDisplayMessage(error, m) ?? m(voiceConversationLabels.failed)),
      }),
    [ownerKey, threadRef, onError],
  );
  const { phase, messageId } = useSyncExternalStore(
    conversation.subscribe,
    conversation.getSnapshot,
  );
  const active = phase !== "idle";
  useLayoutEffect(() => {
    if (!enabled) return;
    return conversation.end;
  }, [enabled, conversation]);
  useLayoutEffect(() => {
    if (!active) return;
    const offBlur = navigation.addListener("blur", conversation.end);
    const offApp = onAppStateChange((state) => {
      if (state === "background") conversation.end();
    });
    const offMic = session.subscribe(() => {
      const snapshot = session.getSnapshot();
      if (snapshot.ownerKey !== ownerKey && snapshot.state.phase === "preparing")
        conversation.end();
    });
    return () => {
      offBlur();
      offApp();
      offMic();
    };
  }, [active, conversation, navigation, ownerKey]);
  useLayoutEffect(() => {
    if (phase !== "waiting" || !messageId) return;
    return appAtomRegistry.subscribe(
      environmentThreadDetails.threadAtom(threadRef),
      (thread) => {
        if (thread) conversation.update(thread.projection.runs, thread.projection.visibleTurnItems);
      },
      { immediate: true },
    );
  }, [conversation, phase, messageId, threadRef]);
  return {
    phase,
    active,
    start: () => {
      if (!enabled || !navigation.isFocused() || currentAppState() === "background") return;
      onError(null);
      conversation.start();
    },
    end: conversation.end,
    skip: conversation.skip,
    finish: conversation.finish,
  };
}
