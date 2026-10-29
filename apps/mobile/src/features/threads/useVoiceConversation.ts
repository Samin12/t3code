import { useIsFocused, useNavigation } from "@react-navigation/native";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  createNativeConversationRecorder,
  VoiceConversation,
  voiceConversationLabels,
  voiceReadAloudSettings,
  type VoiceConversationOptions,
} from "@t3tools/client-runtime/voice-input";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { MessageId } from "@t3tools/contracts/baseSchemas";
import { useMessages } from "gt-react-native";
import { useId, useLayoutEffect, useMemo, useSyncExternalStore } from "react";
import { AppState } from "react-native";
import * as Dialog from "../../components/ui/Dialog";
import { isAppActive } from "../../lib/appState";
import { scopedThreadKey } from "../../lib/scopedEntities";
import { useStableCallback } from "../../lib/useStableCallback";
import { uuidv4 } from "../../lib/uuid";
import { appAtomRegistry } from "../../state/atom-registry";
import { readEnvironmentScope } from "../../state/session";
import { environmentThreadDetails, threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { readAloudController } from "../read-aloud/playback";
import { useReadAloudSettings } from "../read-aloud/useReadAloudSettings";
import { useGlobalVoiceInput } from "../voice-input/VoiceInputProvider";

export function useVoiceConversation(thread: EnvironmentThreadShell, enabled: boolean) {
  const m = useMessages();
  const navigation = useNavigation();
  const focused = useIsFocused();
  const voice = useGlobalVoiceInput();
  const settings = useReadAloudSettings();
  const key = scopedThreadKey(thread.environmentId, thread.id);
  const ownerKey = `conversation:${key}:${useId()}`;
  const ref = scopeThreadRef(thread.environmentId, thread.id);
  const available =
    enabled &&
    focused &&
    voice.isAvailable &&
    (!voice.isBusy || voice.ownerKey === ownerKey) &&
    !thread.hasPendingUserInput &&
    !thread.hasPendingApprovals &&
    !thread.pendingSubagentRequest;
  const startTurn = useAtomCommand(threadEnvironment.startTurn, { reportFailure: false });
  const send = useStableCallback(async (text: string) => {
    const requests = appAtomRegistry.get(environmentThreadDetails.pendingRequestsAtom(ref));
    if (
      !available ||
      !navigation.isFocused() ||
      !isAppActive() ||
      !readEnvironmentScope(ref.environmentId, AuthOrchestrationOperateScope) ||
      !requests ||
      requests.approvals.length ||
      requests.userInputs.length
    )
      throw new Error(m(voiceConversationLabels.failed));
    const messageId = MessageId.make(uuidv4());
    const result = await startTurn({
      environmentId: ref.environmentId,
      input: {
        threadId: ref.threadId,
        creationSource: "mobile",
        message: { messageId, role: "user", text, attachments: [] },
        modelSelection: thread.modelSelection,
        runtimeMode: thread.runtimeMode,
        interactionMode: thread.interactionMode,
        dispatchMode: "queue",
      },
    });
    if (result._tag === "Failure") throw squashAtomCommandFailure(result);
    return messageId;
  });
  const speak: VoiceConversationOptions["speak"] = useStableCallback(
    async ({ messageId, text }, signal) => {
      const id = `${key}:${messageId}`;
      const stop = () => readAloudController.stopMatching((current) => current === id);
      signal.addEventListener("abort", stop, { once: true });
      await readAloudController
        .start(id, text, voiceReadAloudSettings(settings))
        .finally(() => signal.removeEventListener("abort", stop));
      const result = readAloudController.getSnapshot();
      if (result.id === id && result.status === "error") throw new Error(result.error);
    },
  );
  const onError = useStableCallback((error: unknown) => {
    const title = m(voiceConversationLabels.failed);
    const detail = errorDisplayMessage(error, m);
    Dialog.alert(title, detail === title ? undefined : (detail ?? undefined));
  });
  const { session } = voice;
  const label = m(voiceConversationLabels.listening);
  const conversation = useMemo(() => {
    const recorder = createNativeConversationRecorder(session, ownerKey, label);
    return new VoiceConversation({
      ...recorder,
      startRecording: (capture) => {
        const { status } = readAloudController.getSnapshot();
        if (!isAppActive() || (status !== "idle" && status !== "error"))
          return Promise.resolve(false);
        return recorder.startRecording(capture);
      },
      send,
      speak,
      onError,
    });
  }, [session, ownerKey, label, send, speak, onError]);
  const { phase, messageId } = useSyncExternalStore(
    conversation.subscribe,
    conversation.getSnapshot,
  );
  const active = phase !== "idle";
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- revoke the recording and playback as soon as this thread leaves the foreground
  useLayoutEffect(() => {
    if (!available) return;
    return conversation.end;
  }, [available, conversation]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Android's permission prompt can background the app during recorder setup
  useLayoutEffect(() => {
    if (!active) return;
    const watch = AppState.addEventListener("change", (state) => {
      if (state === "background" && conversation.getSnapshot().phase !== "starting")
        conversation.end();
    });
    const unwatch = readAloudController.subscribe(() => {
      const { status, id } = readAloudController.getSnapshot();
      const now = conversation.getSnapshot();
      if (
        status !== "idle" &&
        status !== "error" &&
        (now.phase !== "speaking" || id !== `${key}:${now.messageId}`)
      )
        conversation.end();
    });
    return () => {
      watch.remove();
      unwatch();
    };
  }, [active, conversation, key]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follow the exact spoken turn without rendering the composer on every token
  useLayoutEffect(() => {
    if (phase !== "waiting" || !messageId) return;
    return appAtomRegistry.subscribe(
      environmentThreadDetails.threadAtom(ref),
      (detail) => {
        if (detail) conversation.update(detail.projection.runs, detail.projection.visibleTurnItems);
      },
      { immediate: true },
    );
  }, [conversation, phase, messageId, ref]);
  return {
    available: available && (active || voice.state.phase === "idle"),
    phase,
    active,
    start: () => {
      if (!available || !navigation.isFocused() || !isAppActive()) return;
      readAloudController.stop();
      conversation.start();
    },
    end: conversation.end,
    skip: conversation.skip,
    finish: conversation.finish,
  };
}
