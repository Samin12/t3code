import type {
  OrchestrationV2DispatchCommandResult,
  OrchestrationV2ThreadLaunchResult,
} from "@t3tools/contracts/orchestrationV2";
import { getMessages, msg } from "gt-react";
import { toastManager } from "../components/ui/toast";

export function showLibrarianFiling(
  result: OrchestrationV2DispatchCommandResult | OrchestrationV2ThreadLaunchResult,
) {
  if (!("librarian" in result) || !result.librarian) return;
  const filing = result.librarian;
  void getMessages().then((m) =>
    toastManager.add({
      type: "success",
      title: m(
        msg`Filed in ${{ projectTitle: filing.projectTitle }}: ${{ reason: filing.reason }}`,
      ),
    }),
  );
}
