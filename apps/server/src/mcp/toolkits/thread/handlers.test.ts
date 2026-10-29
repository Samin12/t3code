import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { expect, it } from "@effect/vitest";
import { EnvironmentId, MessageId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2ServerCommand,
  OrchestrationV2ThreadProjection,
} from "@t3tools/contracts/orchestrationV2";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ThreadSearch from "../../../orchestration-v2/ThreadSearch.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { idleThreadProjection, liveThreadShell } from "../../McpToolAccess.testkit.ts";
import * as Handlers from "./handlers.ts";
import { ThreadToolkit } from "./tools.ts";

it.effect("resolves call names before dispatch and ranks exact names ahead of title matches", () =>
  Effect.gen(function* () {
    const mike = { ...liveThreadShell(ThreadId.make("named-thread")), callName: "Mike" };
    const titleMatch = {
      ...liveThreadShell(ThreadId.make("title-match")),
      title: "Mike tests",
      callName: "Sky",
    };
    const commands: OrchestrationV2ServerCommand[] = [];
    const dependencies = Layer.mergeAll(
      NodeCrypto.layer,
      Layer.succeed(McpInvocationContext.McpInvocationContext, {
        environmentId: EnvironmentId.make("environment"),
        requestNamespace: "test",
        thread: undefined,
        client: { sessionId: "test", label: "Voice", access: "full-access" },
        issuedAt: 0,
        capabilities: new Set(["orchestration"] as const),
      }),
      // oxlint-disable-next-line t3code/no-mock-soup-in-tests -- The handler test supplies a fixed shell snapshot for reference lookup.
      Layer.mock(ThreadManagement.ThreadManagementService)({
        getThreadShell: (id) =>
          Effect.succeed([mike, titleMatch].find((thread) => thread.id === id) ?? null),
        getShellSnapshot: () =>
          Effect.succeed({
            schemaVersion: 2,
            snapshotSequence: 0,
            threads: [titleMatch, mike],
            archivedThreads: [],
          }),
        getProjectThreadRecords: () => Effect.succeed(idleThreadProjection(mike)),
        listActiveShellIndex: () => Effect.succeed([]),
        dispatch: (command) =>
          Effect.sync(() => {
            commands.push(command);
            return { sequence: 1, storedEvents: [] };
          }),
      }),
      // oxlint-disable-next-line t3code/no-mock-soup-in-tests -- The handler test isolates thread search behavior.
      Layer.mock(ThreadSearch.ThreadSearch)({
        searchThreads: () =>
          Effect.succeed({
            matches: [
              {
                threadId: titleMatch.id,
                projectId: titleMatch.projectId,
                title: titleMatch.title,
                source: "title",
              },
            ],
          }),
      }),
    );
    const toolkit = yield* ThreadToolkit.pipe(
      Effect.provide(
        McpToolAccess.HandlersLayer.layer(Handlers.layer).pipe(Layer.provide(dependencies)),
      ),
    );
    yield* toolkit
      .handle("t3_thread_organize", { threadId: ThreadId.make("mIkE"), action: "pin" })
      .pipe(Stream.unwrap, Stream.runCollect, Effect.provide(dependencies));
    expect(commands).toMatchObject([{ type: "thread.pin", threadId: mike.id }]);
    const result = yield* toolkit
      .handle("t3_thread_search", { query: "MIKE", limit: 1 })
      .pipe(Stream.unwrap, Stream.runCollect, Effect.provide(dependencies));
    expect(result.at(-1)?.result).toMatchObject({
      matches: [{ threadId: mike.id, callName: "Mike", title: mike.title }],
    });
    const all = yield* toolkit
      .handle("t3_thread_search", { query: "mike" })
      .pipe(Stream.unwrap, Stream.runCollect, Effect.provide(dependencies));
    expect(all.at(-1)?.result).toMatchObject({
      matches: [{ callName: "Mike" }, { callName: "Sky" }],
    });
  }),
);

it("queueEntry cuts queued text at a whole grapheme", () => {
  const runId = RunId.make("run-1");
  const entry = (text: string) =>
    Handlers.queueEntry(
      {
        runs: [{ id: runId, status: "queued", userMessageId: MessageId.make("message-1") }],
        messages: [{ id: MessageId.make("message-1"), text }],
      } as unknown as Pick<OrchestrationV2ThreadProjection, "runs" | "messages">,
      runId,
      1000,
    );

  expect(entry(`${"a".repeat(999)}🇺🇸`)).toMatchObject({ text: "a".repeat(999), truncated: true });
  expect(entry(`${"a".repeat(999)}ကါ`)).toMatchObject({ text: "a".repeat(999), truncated: true });
  expect(entry("a".repeat(1000))).toMatchObject({ text: "a".repeat(1000), truncated: false });
});

it("normalizeAnswerKeys unwraps a quoted key only when it uniquely matches a question id", () => {
  expect(Handlers.normalizeAnswerKeys({ '"0"': "Allow" }, new Set(["0"]))).toEqual({
    "0": "Allow",
  });

  const withQuotes = 'Should I update "fs_backend.py"?';
  expect(
    Handlers.normalizeAnswerKeys({ [JSON.stringify(withQuotes)]: "Yes" }, new Set([withQuotes])),
  ).toEqual({ [withQuotes]: "Yes" });
  expect(
    Handlers.normalizeAnswerKeys({ [`"${withQuotes}"`]: "Yes" }, new Set([withQuotes])),
  ).toEqual({
    [withQuotes]: "Yes",
  });

  for (const [answers, ids] of [
    [{ '"0"': "Literal" }, ['"0"']],
    [{ "0": "Direct", '"0"': "Quoted" }, ["0"]],
    [{ '"a\\"b"': "First", '"a"b"': "Second" }, ['a"b']],
    [{ '"99"': "Unknown" }, ["0"]],
  ] as const) {
    expect(Handlers.normalizeAnswerKeys(answers, new Set(ids))).toBe(answers);
  }
});
