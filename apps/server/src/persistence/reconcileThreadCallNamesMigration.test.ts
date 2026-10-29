import { assert, describe, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Migrator from "effect/sql/Migrator";
import * as SqlClient from "effect/sql/SqlClient";

import { checkMigrations, migrationManifest, runMigrations } from "./Migrations.ts";
import ThreadCallNames from "./Migrations/150_ThreadCallNames.ts";

const history = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly migration_id: number; readonly name: string }>`
    SELECT migration_id, name FROM effect_sql_migrations ORDER BY migration_id
  `;
  return rows.map((row) => [row.migration_id, row.name] as const);
});

describe("ThreadCallNames id move", () => {
  it.effect("upgrades a database that recorded the migration at an older id", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 121 });
      yield* Migrator.make({})({
        loader: Migrator.fromRecord({ "122_ThreadCallNames": ThreadCallNames }),
      });
      yield* sql`INSERT INTO thread_call_names (thread_id, call_name) VALUES ('thread-1', 'Mike')`;

      assert.deepStrictEqual(yield* runMigrations(), [
        [122, "WorkflowOpenedRunReceipts"],
        [123, "WorkflowRunTagIndex"],
        [124, "PullRequestThreadIndex"],
        [125, "WorkflowRunReferenceLookup"],
        [126, "ScheduledTaskPendingOutcome"],
        [127, "ScheduledRunPromptIndex"],
        [128, "RunRestartContinuationIndex"],
        [129, "PendingSettleScripts"],
        [130, "CleanMessageSearchIndex"],
        [131, "WorkflowRunResultPreviews"],
        [132, "DropCommandReceiptSequenceIndex"],
        [133, "StripStoredToolOutputImageBytes"],
        [134, "RefreshLinkLabelSearchText"],
        [135, "ScheduledTaskGateScript"],
        [136, "DropUnusedNodeAndTurnItemIndexes"],
        [137, "EffectClaimIndex"],
        [138, "ActiveShellIndexDelegatedFrom"],
        [139, "TurnItemFoldPlanningIndexes"],
        [140, "LimitRecoveryWakeIndex"],
        [141, "PendingHandoffIndex"],
        [142, "ThreadWorktreeLookupIndex"],
        [143, "IssueThreadIndex"],
        [144, "ScheduledTaskSendMode"],
        [145, "SubagentResultTransferIndex"],
        [146, "EffectOutboxPruneIndex"],
        [147, "WorkflowStepThreadIndex"],
        [148, "HomeWidgets"],
        [149, "HomeWidgetInlineWorkOutput"],
        [150, "ThreadCallNames"],
      ]);

      assert.deepStrictEqual(yield* history, migrationManifest);
      assert.deepStrictEqual(yield* sql`SELECT thread_id, call_name FROM thread_call_names`, [
        { thread_id: "thread-1", call_name: "Mike" },
      ]);
      assert.deepStrictEqual(yield* runMigrations(), []);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("keeps call names when upstream claims the previous custom id", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 125 });
      yield* Migrator.make({})({
        loader: Migrator.fromRecord({ "126_ThreadCallNames": ThreadCallNames }),
      });
      yield* sql`INSERT INTO thread_call_names (thread_id, call_name) VALUES ('thread-1', 'Mike')`;

      assert.deepStrictEqual(yield* runMigrations(), [
        [126, "ScheduledTaskPendingOutcome"],
        [127, "ScheduledRunPromptIndex"],
        [128, "RunRestartContinuationIndex"],
        [129, "PendingSettleScripts"],
        [130, "CleanMessageSearchIndex"],
        [131, "WorkflowRunResultPreviews"],
        [132, "DropCommandReceiptSequenceIndex"],
        [133, "StripStoredToolOutputImageBytes"],
        [134, "RefreshLinkLabelSearchText"],
        [135, "ScheduledTaskGateScript"],
        [136, "DropUnusedNodeAndTurnItemIndexes"],
        [137, "EffectClaimIndex"],
        [138, "ActiveShellIndexDelegatedFrom"],
        [139, "TurnItemFoldPlanningIndexes"],
        [140, "LimitRecoveryWakeIndex"],
        [141, "PendingHandoffIndex"],
        [142, "ThreadWorktreeLookupIndex"],
        [143, "IssueThreadIndex"],
        [144, "ScheduledTaskSendMode"],
        [145, "SubagentResultTransferIndex"],
        [146, "EffectOutboxPruneIndex"],
        [147, "WorkflowStepThreadIndex"],
        [148, "HomeWidgets"],
        [149, "HomeWidgetInlineWorkOutput"],
        [150, "ThreadCallNames"],
      ]);
      assert.deepStrictEqual(yield* sql`SELECT thread_id, call_name FROM thread_call_names`, [
        { thread_id: "thread-1", call_name: "Mike" },
      ]);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("keeps call names from a build that used migration 127", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 126 });
      yield* Migrator.make({})({
        loader: Migrator.fromRecord({ "127_ThreadCallNames": ThreadCallNames }),
      });
      yield* sql`INSERT INTO thread_call_names (thread_id, call_name) VALUES ('thread-1', 'Mike')`;

      assert.deepStrictEqual(yield* runMigrations(), [
        [127, "ScheduledRunPromptIndex"],
        [128, "RunRestartContinuationIndex"],
        [129, "PendingSettleScripts"],
        [130, "CleanMessageSearchIndex"],
        [131, "WorkflowRunResultPreviews"],
        [132, "DropCommandReceiptSequenceIndex"],
        [133, "StripStoredToolOutputImageBytes"],
        [134, "RefreshLinkLabelSearchText"],
        [135, "ScheduledTaskGateScript"],
        [136, "DropUnusedNodeAndTurnItemIndexes"],
        [137, "EffectClaimIndex"],
        [138, "ActiveShellIndexDelegatedFrom"],
        [139, "TurnItemFoldPlanningIndexes"],
        [140, "LimitRecoveryWakeIndex"],
        [141, "PendingHandoffIndex"],
        [142, "ThreadWorktreeLookupIndex"],
        [143, "IssueThreadIndex"],
        [144, "ScheduledTaskSendMode"],
        [145, "SubagentResultTransferIndex"],
        [146, "EffectOutboxPruneIndex"],
        [147, "WorkflowStepThreadIndex"],
        [148, "HomeWidgets"],
        [149, "HomeWidgetInlineWorkOutput"],
        [150, "ThreadCallNames"],
      ]);
      assert.deepStrictEqual(yield* sql`SELECT thread_id, call_name FROM thread_call_names`, [
        { thread_id: "thread-1", call_name: "Mike" },
      ]);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("keeps call names from a build that used migration 128", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 127 });
      yield* Migrator.make({})({
        loader: Migrator.fromRecord({ "128_ThreadCallNames": ThreadCallNames }),
      });
      yield* sql`INSERT INTO thread_call_names (thread_id, call_name) VALUES ('thread-1', 'Mike')`;

      assert.deepStrictEqual(yield* runMigrations(), [
        [128, "RunRestartContinuationIndex"],
        [129, "PendingSettleScripts"],
        [130, "CleanMessageSearchIndex"],
        [131, "WorkflowRunResultPreviews"],
        [132, "DropCommandReceiptSequenceIndex"],
        [133, "StripStoredToolOutputImageBytes"],
        [134, "RefreshLinkLabelSearchText"],
        [135, "ScheduledTaskGateScript"],
        [136, "DropUnusedNodeAndTurnItemIndexes"],
        [137, "EffectClaimIndex"],
        [138, "ActiveShellIndexDelegatedFrom"],
        [139, "TurnItemFoldPlanningIndexes"],
        [140, "LimitRecoveryWakeIndex"],
        [141, "PendingHandoffIndex"],
        [142, "ThreadWorktreeLookupIndex"],
        [143, "IssueThreadIndex"],
        [144, "ScheduledTaskSendMode"],
        [145, "SubagentResultTransferIndex"],
        [146, "EffectOutboxPruneIndex"],
        [147, "WorkflowStepThreadIndex"],
        [148, "HomeWidgets"],
        [149, "HomeWidgetInlineWorkOutput"],
        [150, "ThreadCallNames"],
      ]);
      assert.deepStrictEqual(yield* sql`SELECT thread_id, call_name FROM thread_call_names`, [
        { thread_id: "thread-1", call_name: "Mike" },
      ]);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("keeps call names from a build that used migration 131", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 130 });
      yield* Migrator.make({})({
        loader: Migrator.fromRecord({ "131_ThreadCallNames": ThreadCallNames }),
      });
      yield* sql`INSERT INTO thread_call_names (thread_id, call_name) VALUES ('thread-1', 'Mike')`;

      assert.deepStrictEqual(yield* runMigrations(), [
        [131, "WorkflowRunResultPreviews"],
        [132, "DropCommandReceiptSequenceIndex"],
        [133, "StripStoredToolOutputImageBytes"],
        [134, "RefreshLinkLabelSearchText"],
        [135, "ScheduledTaskGateScript"],
        [136, "DropUnusedNodeAndTurnItemIndexes"],
        [137, "EffectClaimIndex"],
        [138, "ActiveShellIndexDelegatedFrom"],
        [139, "TurnItemFoldPlanningIndexes"],
        [140, "LimitRecoveryWakeIndex"],
        [141, "PendingHandoffIndex"],
        [142, "ThreadWorktreeLookupIndex"],
        [143, "IssueThreadIndex"],
        [144, "ScheduledTaskSendMode"],
        [145, "SubagentResultTransferIndex"],
        [146, "EffectOutboxPruneIndex"],
        [147, "WorkflowStepThreadIndex"],
        [148, "HomeWidgets"],
        [149, "HomeWidgetInlineWorkOutput"],
        [150, "ThreadCallNames"],
      ]);
      assert.deepStrictEqual(yield* sql`SELECT thread_id, call_name FROM thread_call_names`, [
        { thread_id: "thread-1", call_name: "Mike" },
      ]);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("keeps call names from a build that used migration 134", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 133 });
      yield* Migrator.make({})({
        loader: Migrator.fromRecord({ "134_ThreadCallNames": ThreadCallNames }),
      });
      yield* sql`INSERT INTO thread_call_names (thread_id, call_name) VALUES ('thread-1', 'Mike')`;

      assert.deepStrictEqual(yield* runMigrations(), [
        [134, "RefreshLinkLabelSearchText"],
        [135, "ScheduledTaskGateScript"],
        [136, "DropUnusedNodeAndTurnItemIndexes"],
        [137, "EffectClaimIndex"],
        [138, "ActiveShellIndexDelegatedFrom"],
        [139, "TurnItemFoldPlanningIndexes"],
        [140, "LimitRecoveryWakeIndex"],
        [141, "PendingHandoffIndex"],
        [142, "ThreadWorktreeLookupIndex"],
        [143, "IssueThreadIndex"],
        [144, "ScheduledTaskSendMode"],
        [145, "SubagentResultTransferIndex"],
        [146, "EffectOutboxPruneIndex"],
        [147, "WorkflowStepThreadIndex"],
        [148, "HomeWidgets"],
        [149, "HomeWidgetInlineWorkOutput"],
        [150, "ThreadCallNames"],
      ]);
      assert.deepStrictEqual(yield* sql`SELECT thread_id, call_name FROM thread_call_names`, [
        { thread_id: "thread-1", call_name: "Mike" },
      ]);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("upgrades the installed custom build that recorded ThreadCallNames at 136", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 135 });
      yield* Migrator.make({})({
        loader: Migrator.fromRecord({ "136_ThreadCallNames": ThreadCallNames }),
      });
      yield* sql`INSERT INTO thread_call_names (thread_id, call_name) VALUES ('thread-1', 'Mike')`;

      assert.deepStrictEqual(yield* checkMigrations(), {
        latest: 135,
        preview: false,
        callNames: true,
      });
      assert.deepStrictEqual(yield* runMigrations(), [
        [136, "DropUnusedNodeAndTurnItemIndexes"],
        [137, "EffectClaimIndex"],
        [138, "ActiveShellIndexDelegatedFrom"],
        [139, "TurnItemFoldPlanningIndexes"],
        [140, "LimitRecoveryWakeIndex"],
        [141, "PendingHandoffIndex"],
        [142, "ThreadWorktreeLookupIndex"],
        [143, "IssueThreadIndex"],
        [144, "ScheduledTaskSendMode"],
        [145, "SubagentResultTransferIndex"],
        [146, "EffectOutboxPruneIndex"],
        [147, "WorkflowStepThreadIndex"],
        [148, "HomeWidgets"],
        [149, "HomeWidgetInlineWorkOutput"],
        [150, "ThreadCallNames"],
      ]);
      assert.deepStrictEqual(yield* history, migrationManifest);
      assert.deepStrictEqual(yield* sql`SELECT thread_id, call_name FROM thread_call_names`, [
        { thread_id: "thread-1", call_name: "Mike" },
      ]);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("leaves history alone when a newer build moved the migration later", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 121 });
      yield* sql`
        INSERT INTO effect_sql_migrations (migration_id, name)
        VALUES (122, 'FutureMainMigration'), (137, 'ThreadCallNames')
      `;
      const before = yield* history;

      const exit = yield* Effect.exit(runMigrations());

      assert.isTrue(Exit.isFailure(exit));
      assert.include(String(exit), "122_WorkflowOpenedRunReceipts (recorded: FutureMainMigration)");
      assert.deepStrictEqual(yield* history, before);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );
});
