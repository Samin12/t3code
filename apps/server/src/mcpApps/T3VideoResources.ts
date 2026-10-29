import type { OrchestrationV2AppThread } from "@t3tools/contracts/orchestrationV2";
import * as HostProcess from "@t3tools/shared/HostProcess";
import type { McpAppReference } from "@t3tools/shared/mcpApp";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as RcRef from "effect/RcRef";
import * as Schema from "effect/Schema";
import * as McpClient from "effect/ai/McpClient";
import * as McpProtocol from "effect/ai/McpProtocol";
import * as McpSchema from "effect/ai/McpSchema";
import * as ChildProcess from "effect/process/ChildProcess";

import { resolveAgentTools } from "../mcp/resolveAgentTools.ts";
import * as ServerSettings from "../serverSettings.ts";

const resource =
  /^t3video:\/\/cut\/([\w-]{1,80})\/([\w-]{1,80})\/([a-f0-9]{32})\/(?:notes|preview|models|studio|(?:whole|part|stream)\/\d{1,8}\/\d{1,3})$/;
const decodeText = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));
const encodeResource = Schema.encodeEffect(McpSchema.ReadResourceResult);

/** A saved player can outlive the provider session. Only its original result authorizes the cut. */
export function matches(app: McpAppReference, output: unknown, uri: string) {
  if (
    app.server !== "t3_videos" ||
    app.tool !== "open_player" ||
    !/^ui:\/\/t3-videos\/review(?:-v1\.\d+)?\.html$/.test(app.resourceUri)
  )
    return false;
  const match = resource.exec(uri);
  const result = Predicate.isObject(output) ? output.result : undefined;
  if (!match || !Predicate.isObject(result) || result.isError === true) return false;
  let data = result.structuredContent;
  // Some adapters retain only the tool's JSON text block.
  if (data == null && Array.isArray(result.content)) {
    const block: unknown = result.content[0];
    if (
      !Predicate.isObject(block) ||
      block.type !== "text" ||
      typeof block.text !== "string" ||
      block.text.length > 16384
    )
      return false;
    data = Option.getOrUndefined(decodeText(block.text));
  }
  const video = Predicate.isObject(data) ? data.video : undefined;
  return (
    Predicate.isObject(video) &&
    video.film === match[1] &&
    video.cut === match[2] &&
    video.stamp === match[3]
  );
}

export const make = Effect.gen(function* () {
  const settings = yield* ServerSettings.ServerSettingsService;
  const home = yield* HostProcess.HomeDirectory;
  const script = home + "/SaminOS/Projects/v2-local/inline_mcp.py";
  const python = "/opt/homebrew/bin/python3";
  // Keep the transcoder's cache across blocks without starting an agent or a network listener.
  const client = yield* RcRef.make({
    idleTimeToLive: "60 seconds",
    acquire: McpClient.make({ name: "t3-code", version: "1.0.0", timeout: "5 seconds" }).pipe(
      Effect.provideServiceEffect(
        McpClient.Transport,
        McpClient.stdio({
          command: ChildProcess.make(python, ["-I", script], { cwd: home, env: { HOME: home } }),
          protocol: McpProtocol.v2025_11_25,
          maxMessageBytes: 2 * 1024 * 1024,
        }),
      ),
    ),
  });
  return Effect.fn("T3VideoResources.read")(
    function* (thread: OrchestrationV2AppThread, uri: string) {
      // Recheck switches on every read, including while the process is warm. Never run a command
      // or pass environment variables supplied by a card, a thread or a replacement server.
      const current = yield* settings.getSettings;
      const transport = resolveAgentTools(
        current,
        thread.projectId,
        thread.toolOverrides,
      ).servers.find((server) => server.name === "t3_videos")?.transport;
      if (
        transport?.type !== "stdio" ||
        transport.command !== python ||
        transport.env.length !== 0 ||
        transport.args.length !== 2 ||
        transport.args[0] !== "-I" ||
        transport.args[1] !== script
      )
        return undefined;
      const reader = yield* RcRef.get(client);
      const result = yield* reader
        .readResource({ uri }, { timeout: "20 seconds" })
        .pipe(
          Effect.tapError((error) =>
            error.reason._tag === "ProtocolError" ? Effect.void : RcRef.invalidate(client),
          ),
        );
      if (result.contents.length !== 1 || result.contents[0]?.uri !== uri) return undefined;
      return yield* encodeResource(result);
    },
    Effect.scoped,
    Effect.orElseSucceed(() => undefined),
  );
});
