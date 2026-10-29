import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  EventId,
  NodeId,
  ProjectId,
  ProviderSessionId,
  ProviderThreadId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import type { McpAppRequestError } from "@t3tools/contracts/mcpApps";
import type { OrchestrationV2AppThread } from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { assert, describe, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import {
  makeProviderSession,
  makeProviderThread,
  makeThread,
  makeTurnItem,
  providerThreadUpdatedEvent,
  threadCreatedEvent,
  turnItemUpdatedEvent,
} from "../../testkit/PersistenceFixtures.ts";
import { CodexProviderCapabilities } from "../orchestration-v2/Adapters/CodexAdapterSupport.ts";
import * as CommandReceiptStore from "../orchestration-v2/CommandReceiptStore.ts";
import * as LegacyV1ThreadImporter from "../orchestration-v2/legacy/LegacyV1ThreadImporter.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ProviderSessionManager from "../orchestration-v2/ProviderSessionManager.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as McpAppModelContext from "./McpAppModelContext.ts";
import * as McpAppRequests from "./McpAppRequests.ts";

const now = DateTime.makeUnsafe(0);
const projectId = ProjectId.make("project-app");
const instanceId = ProviderInstanceId.make("codex");
const driver = ProviderDriverKind.make("codex");
const modelSelection = { instanceId, model: "gpt-5.4" };
const threadId = ThreadId.make("thread-app");
const itemId = TurnItemId.make("item-app");
const providerThreadId = ProviderThreadId.make("provider-thread-app");
const providerSessionId = ProviderSessionId.make("provider-session-app");
const forkId = ThreadId.make("thread-fork");
const unrelatedId = ThreadId.make("thread-unrelated");
const deepForkId = (depth: number) => ThreadId.make(`thread-deep-${depth}`);

const makeAppThread = (id: ThreadId, overrides: Partial<OrchestrationV2AppThread> = {}) =>
  makeThread(id, now, { projectId, title: id, ...overrides });

const appProviderThread = makeProviderThread(threadId, providerThreadId, now, {
  providerSessionId,
  nativeThreadRef: { driver, nativeId: "native-thread-app", strength: "strong" },
});

const app = {
  attachmentId: "thread-app-00000000-0000-0000-0000-000000000000-html",
  server: "weather",
  tool: "get_weather",
  resourceUri: "ui://weather/dashboard",
};

const appItem = makeTurnItem(threadId, itemId, now, {
  type: "dynamic_tool",
  providerThreadId,
  ordinal: 0,
  startedAt: null,
  completedAt: null,
  toolName: "weather.get_weather",
  input: {},
  output: { t3McpApp: app },
});

const makeAdapter = (
  mcpApps?: ProviderAdapter.ProviderAdapterMcpApps,
): ProviderAdapter.ProviderAdapter["Service"] => ({
  instanceId,
  driver,
  getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
  openSession: (input) => {
    const unsupported = () => Effect.die("unused in McpAppRequests.test");
    const runtime: ProviderAdapter.ProviderAdapterSessionRuntime = {
      instanceId,
      driver,
      providerSessionId: input.providerSessionId,
      providerSession: makeProviderSession(input.providerSessionId, now, {
        cwd: input.runtimePolicy.cwd ?? process.cwd(),
        model: input.modelSelection.model,
      }),
      events: Stream.never,
      ensureThread: unsupported,
      resumeThread: unsupported,
      startTurn: unsupported,
      steerTurn: unsupported,
      interruptTurn: unsupported,
      respondToRuntimeRequest: unsupported,
      readThreadSnapshot: unsupported,
      rollbackThread: unsupported,
      forkThread: unsupported,
      ...(mcpApps === undefined ? {} : { mcpApps }),
    };
    return Effect.succeed(runtime);
  },
});

const makeLayer = (options?: {
  readonly mcpApps?: ProviderAdapter.ProviderAdapterMcpApps;
  readonly settings?: Parameters<typeof ServerSettings.layerTest>[0];
  readonly onSpawn?: () => void;
}) => {
  const layerDb = SqlitePersistence.layerMemory;
  const layerSettings = ServerSettings.layerTest(options?.settings);
  const layerProjection = ProjectionStore.layer.pipe(
    Layer.provide(NodeCrypto.layerDigest),
    Layer.provide(layerDb),
  );
  const layerCore = ProviderReplayHarness.layerWithRegistry(
    { name: "mcp-app-requests" },
    ProviderAdapterRegistry.layerFromAdapters([makeAdapter(options?.mcpApps)]),
    { databaseLayer: layerDb, runEffectWorker: false },
  );
  const layerThreads = ThreadManagementService.layer.pipe(
    Layer.provideMerge(layerCore),
    Layer.provide(
      LegacyV1ThreadImporter.layer.pipe(Layer.provide(layerCore), Layer.provide(layerDb)),
    ),
    Layer.provide(CommandReceiptStore.layer.pipe(Layer.provide(layerDb))),
    Layer.provideMerge(layerSettings),
  );
  const layerModelContext = McpAppModelContext.layer.pipe(Layer.provide(layerDb));
  const layerRequests = Layer.fresh(McpAppRequests.layer).pipe(
    Layer.provide(Layer.mergeAll(layerCore, layerThreads, layerModelContext)),
    Layer.provide(videoSpawner(options?.onSpawn)),
  );
  return Layer.mergeAll(
    layerDb,
    layerCore,
    layerProjection,
    layerThreads,
    layerModelContext,
    layerRequests,
  );
};

const seedAppThread = Effect.fn("seedAppThread")(function* (
  options: {
    readonly live?: boolean;
    readonly seedLineage?: boolean;
    readonly item?: typeof appItem;
    readonly disableVideo?: boolean;
  } = {},
) {
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const providerSessions = yield* ProviderSessionManager.ProviderSessionManagerV2;
  const putThread = (thread: OrchestrationV2AppThread) =>
    projections.apply(threadCreatedEvent(`event:thread:${thread.id}`, thread));
  yield* putThread(
    makeAppThread(threadId, {
      activeProviderThreadId: providerThreadId,
      ...(options.disableVideo
        ? { toolOverrides: { mcpServers: { t3_videos: false }, skills: {} } }
        : {}),
    }),
  );
  yield* projections.apply(providerThreadUpdatedEvent("event:provider-thread", appProviderThread));
  yield* projections.apply(turnItemUpdatedEvent("event:turn-item", options.item ?? appItem));
  if (options.live !== false) {
    yield* providerSessions.open({
      threadId,
      providerSessionId,
      modelSelection,
      runtimePolicy: {
        cwd: process.cwd(),
        runtimeMode: "full-access",
        interactionMode: "default",
      },
    });
  }
  if (options.seedLineage) {
    yield* putThread(
      makeAppThread(forkId, {
        lineage: {
          parentThreadId: threadId,
          relationshipToParent: "fork",
          rootThreadId: threadId,
        },
      }),
    );
    yield* putThread(makeAppThread(unrelatedId));
    for (let depth = 1; depth <= 70; depth += 1) {
      yield* putThread(
        makeAppThread(deepForkId(depth), {
          lineage: {
            parentThreadId: depth === 1 ? threadId : deepForkId(depth - 1),
            relationshipToParent: "fork",
            rootThreadId: threadId,
          },
        }),
      );
    }
  }
});

/** A finished subagent of `threadId` whose provider thread can't be decoded. */
const seedUnreadableSubagent = Effect.fn("seedUnreadableSubagent")(function* () {
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const sql = yield* SqlClient.SqlClient;
  const childThreadId = ThreadId.make("thread-subagent");
  const childProviderThreadId = ProviderThreadId.make("provider-thread-subagent");
  yield* projections.apply(
    providerThreadUpdatedEvent(
      "seed:provider-thread:subagent",
      makeProviderThread(childThreadId, childProviderThreadId, now),
    ),
  );
  yield* projections.apply({
    id: EventId.make("seed:subagent"),
    type: "subagent.updated",
    threadId,
    occurredAt: now,
    payload: {
      id: NodeId.make("node:subagent"),
      threadId,
      runId: null,
      parentNodeId: NodeId.make("node:parent"),
      origin: "provider_native",
      createdBy: "agent",
      driver,
      providerInstanceId: instanceId,
      providerThreadId: childProviderThreadId,
      childThreadId,
      nativeTaskRef: null,
      prompt: "Child work",
      title: null,
      model: null,
      status: "completed",
      result: "Done",
      startedAt: now,
      completedAt: now,
      updatedAt: now,
    },
  });
  yield* sql`UPDATE orchestration_v2_projection_provider_threads
    SET payload_json = '{"pendingBackgroundTasks":[{}]}' WHERE provider_thread_id = ${childProviderThreadId}`;
  // The thread does see it: reading all of its provider threads fails.
  yield* Effect.flip(projections.getThreadRecords(threadId, ["providerThreads"]));
});

const storedTextFor = (targetThreadId: ThreadId, targetItemId: TurnItemId) =>
  Effect.gen(function* () {
    const modelContext = yield* McpAppModelContext.McpAppModelContext;
    const entries = yield* modelContext.forThread(targetThreadId);
    return entries.find((entry) => entry.itemId === targetItemId)?.text;
  });

const reason = <A, R>(effect: Effect.Effect<A, McpAppRequestError, R>) =>
  effect.pipe(
    Effect.flip,
    Effect.map((error) => error.reason),
  );

const video = { film: "film-1", cut: "cut-1", stamp: "01".repeat(16) };
const videoBase = `t3video://cut/${video.film}/${video.cut}/${video.stamp}/`;
const videoSettings = (script = "/studio/SaminOS/Projects/v2-local/inline_mcp.py") => ({
  projectSettingsOverrides: {
    [projectId]: {
      mcpServers: {
        t3_videos: {
          enabled: true,
          transport: {
            type: "stdio" as const,
            command: "/opt/homebrew/bin/python3",
            args: ["-I", script],
            env: [],
          },
        },
      },
    },
  },
});
const videoItem = {
  ...appItem,
  toolName: "t3_videos.open_player",
  input: { film: video.film, cut: video.cut },
  output: {
    t3McpApp: {
      ...app,
      server: "t3_videos",
      tool: "open_player",
      resourceUri: "ui://t3-videos/review-v1.6.html",
    },
    result: { content: [], structuredContent: { video } },
  },
};

// Exercise the actual MCP handshake, frame limits and binary wire conversion.
const videoSpawner = (onSpawn?: () => void) =>
  Layer.effect(
    ChildProcessSpawner.ChildProcessSpawner,
    Effect.map(ChildProcessSpawner.ChildProcessSpawner, (spawner) =>
      ChildProcessSpawner.make((command) => {
        if (!ChildProcess.isStandardCommand(command)) return Effect.die("unexpected pipeline");
        assert.equal(command.command, "/opt/homebrew/bin/python3");
        assert.deepEqual(command.args, ["-I", "/studio/SaminOS/Projects/v2-local/inline_mcp.py"]);
        onSpawn?.();
        return spawner.spawn(
          ChildProcess.make(process.execPath, [
            "-e",
            `
        require("node:readline").createInterface({input:process.stdin}).on("line", line => {
          const { id, method, params } = JSON.parse(line);
          if (id === undefined) return;
          const result = method === "initialize"
            ? { protocolVersion: params.protocolVersion, capabilities: {resources:{}}, serverInfo: {name:"t3_videos",version:"1.6"} }
            : { contents: [{ uri:params.uri, blob:params.uri.endsWith("preview") ? "A".repeat(2200000) : "AQI=", _meta:{last:true} }] };
          console.log(JSON.stringify({ jsonrpc:"2.0", id, result }));
        });
      `,
          ]),
        );
      }),
    ),
  ).pipe(Layer.provide(NodeServices.layer));

describe("McpAppRequests", () => {
  it.effect(
    "reads a saved player's text-only result even when its live provider lost the server",
    () =>
      Effect.gen(function* () {
        yield* seedAppThread({
          item: {
            ...videoItem,
            toolName: "mcp__t3_videos__open_player",
            output: {
              ...videoItem.output,
              result: { content: [{ type: "text", text: JSON.stringify({ video }) }] },
            },
          },
        });
        const requests = yield* McpAppRequests.McpAppRequests;
        const uri = videoBase + "stream/0/0";
        assert.deepEqual(yield* requests.readResource({ threadId, itemId, uri }), {
          contents: [{ uri, blob: "AQI=", _meta: { last: true } }],
        });
      }).pipe(
        Effect.provide(
          makeLayer({
            settings: videoSettings(),
            mcpApps: {
              ...makeMcpApps().mcpApps,
              readResource: () => Effect.die("unknown MCP server"),
            },
          }),
        ),
        Effect.provideService(HostProcess.HomeDirectory, "/studio"),
      ),
  );
  it.effect(
    "reads only the saved cut after its provider has stopped, reusing a bounded Studio process",
    () => {
      let spawns = 0;
      return Effect.gen(function* () {
        yield* seedAppThread({ live: false, item: videoItem });
        const requests = yield* McpAppRequests.McpAppRequests;
        const read = (uri: string) => requests.readResource({ threadId, itemId, uri });
        for (const uri of [
          videoBase.replace("cut-1", "cut-2") + "notes",
          videoBase.replace(video.stamp, "00".repeat(16)) + "notes",
          videoBase + "stream/0/1?url=https://other.invalid",
          videoBase + "tools/call",
          "https://other.invalid",
        ]) {
          assert.equal(yield* reason(read(uri)), "session-stopped");
        }
        assert.equal(spawns, 0);
        for (const operation of ["part/0/0", "stream/1/0", "whole/0/0"]) {
          const uri = videoBase + operation;
          assert.deepEqual(yield* read(uri), {
            contents: [{ uri, blob: "AQI=", _meta: { last: true } }],
          });
        }
        assert.equal(spawns, 1);
        assert.equal(
          yield* reason(
            requests.callTool({ threadId, itemId, name: "save_comments", arguments: {} }),
          ),
          "session-stopped",
        );
        assert.equal(yield* reason(read(videoBase + "preview")), "session-stopped");
        yield* read(videoBase + "part/0/0");
        assert.equal(spawns, 2);
      }).pipe(
        Effect.provide(makeLayer({ settings: videoSettings(), onSpawn: () => spawns++ })),
        Effect.provideService(HostProcess.HomeDirectory, "/studio"),
      );
    },
  );

  it.effect("does not start a disabled, replaced or untrusted video server", () =>
    Effect.forEach(
      [
        { settings: videoSettings(), disableVideo: true, item: videoItem },
        { settings: videoSettings("/somewhere-else.py"), disableVideo: false, item: videoItem },
        {
          settings: videoSettings(),
          disableVideo: false,
          item: {
            ...videoItem,
            output: { ...videoItem.output, result: { ...videoItem.output.result, isError: true } },
          },
        },
      ],
      ({ settings, disableVideo, item }) =>
        Effect.gen(function* () {
          yield* seedAppThread({ live: false, item, disableVideo });
          const requests = yield* McpAppRequests.McpAppRequests;
          assert.equal(
            yield* reason(requests.readResource({ threadId, itemId, uri: videoBase + "notes" })),
            "session-stopped",
          );
        }).pipe(
          Effect.provide(makeLayer({ settings, onSpawn: () => assert.fail("unexpected spawn") })),
          Effect.provideService(HostProcess.HomeDirectory, "/studio"),
        ),
      { discard: true },
    ),
  );

  const makeMcpApps = () => {
    const calls: Array<{ server: string; tool: string }> = [];
    const mcpApps: ProviderAdapter.ProviderAdapterMcpApps = {
      listTools: () =>
        Effect.succeed([
          { name: "refresh", inputSchema: { type: "object" }, annotations: { readOnlyHint: true } },
          {
            name: "model_only",
            inputSchema: { type: "object" },
            _meta: { ui: { visibility: ["model"] } },
          },
        ]),
      callTool: (input) =>
        Effect.sync(() => {
          calls.push({ server: input.server, tool: input.tool });
          return { content: [{ type: "text", text: "ok" }] };
        }),
      readResource: () => Effect.succeed({ contents: [] }),
    };
    return { calls, mcpApps };
  };

  it.effect("calls tools on the app's own server and reports their read-only hint", () => {
    const { calls, mcpApps } = makeMcpApps();
    return Effect.gen(function* () {
      yield* seedAppThread();
      const requests = yield* McpAppRequests.McpAppRequests;
      const result = yield* requests.callTool({
        threadId,
        itemId,
        name: "refresh",
        arguments: {},
      });
      assert.deepEqual(result, { content: [{ type: "text", text: "ok" }] });
      assert.deepEqual(calls.at(-1), { server: "weather", tool: "refresh" });
      assert.deepEqual(yield* requests.toolInfo({ threadId, itemId, name: "refresh" }), {
        callable: true,
        readOnly: true,
        tool: {
          name: "refresh",
          inputSchema: { type: "object" },
          annotations: { readOnlyHint: true },
        },
      });
    }).pipe(Effect.provide(makeLayer({ mcpApps })));
  });

  it.effect("reads only the app's provider thread, not those of the thread's subagents", () => {
    const { mcpApps } = makeMcpApps();
    return Effect.gen(function* () {
      yield* seedAppThread();
      yield* seedUnreadableSubagent();
      const requests = yield* McpAppRequests.McpAppRequests;
      const info = yield* requests.toolInfo({ threadId, itemId, name: "refresh" });
      assert.isTrue(info.callable);
      assert.deepEqual(
        yield* requests.callTool({ threadId, itemId, name: "refresh", arguments: {} }),
        { content: [{ type: "text", text: "ok" }] },
      );
      assert.deepEqual(
        yield* requests.readResource({ threadId, itemId, uri: "ui://weather/dashboard" }),
        { contents: [] },
      );
    }).pipe(Effect.provide(makeLayer({ mcpApps })));
  });

  it.effect("refuses tools hidden from apps or missing from the server", () => {
    const { calls, mcpApps } = makeMcpApps();
    return Effect.gen(function* () {
      yield* seedAppThread();
      const requests = yield* McpAppRequests.McpAppRequests;
      const before = calls.length;
      for (const name of ["model_only", "unknown"]) {
        assert.equal(
          yield* reason(requests.callTool({ threadId, itemId, name, arguments: {} })),
          "tool-not-callable",
        );
      }
      assert.equal(calls.length, before);
    }).pipe(Effect.provide(makeLayer({ mcpApps })));
  });

  it.effect("keeps each app's latest model context, without a live session", () =>
    Effect.gen(function* () {
      yield* seedAppThread({ live: false });
      const requests = yield* McpAppRequests.McpAppRequests;
      const own = { threadId, itemId, conversationThreadId: threadId };
      yield* requests.updateModelContext({
        ...own,
        content: [{ type: "text", text: "  indented value  " }],
      });
      assert.equal(yield* storedTextFor(threadId, itemId), "  indented value  ");
      yield* requests.updateModelContext({
        ...own,
        content: [{ type: "text", text: "Filtered to overdue" }],
        structuredContent: { filter: "overdue" },
      });
      assert.equal(
        yield* storedTextFor(threadId, itemId),
        'Filtered to overdue\n{"filter":"overdue"}',
      );
      assert.equal(
        yield* reason(
          requests.updateModelContext({ ...own, content: [{ type: "image", data: "x" }] }),
        ),
        "unsupported-content",
      );
      assert.equal(
        yield* reason(
          requests.updateModelContext({
            ...own,
            content: [{ type: "text", text: "表".repeat(6000) }],
          }),
        ),
        "request-failed",
      );
      yield* requests.updateModelContext(own);
      assert.isUndefined(yield* storedTextFor(threadId, itemId));
    }).pipe(Effect.provide(makeLayer())),
  );

  it.effect("stores a fork's model context under the fork, and refuses unrelated threads", () =>
    Effect.gen(function* () {
      yield* seedAppThread({ live: false, seedLineage: true });
      const requests = yield* McpAppRequests.McpAppRequests;
      const content = [{ type: "text", text: "Seen from the fork" }];
      yield* requests.updateModelContext({
        threadId,
        itemId,
        conversationThreadId: forkId,
        content,
      });
      assert.equal(yield* storedTextFor(forkId, itemId), "Seen from the fork");
      assert.isUndefined(yield* storedTextFor(threadId, itemId));
      assert.equal(
        yield* reason(
          requests.updateModelContext({
            threadId,
            itemId,
            conversationThreadId: unrelatedId,
            content,
          }),
        ),
        "not-an-app",
      );
      yield* requests.updateModelContext({
        threadId,
        itemId,
        conversationThreadId: deepForkId(70),
        content,
      });
      assert.equal(yield* storedTextFor(deepForkId(70), itemId), "Seen from the fork");
    }).pipe(Effect.provide(makeLayer())),
  );
});
