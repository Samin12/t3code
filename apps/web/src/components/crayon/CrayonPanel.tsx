import { DESKTOP_CRAYON } from "@t3tools/contracts/ipc";
import { T, useGT } from "gt-react";
import { useState } from "react";
import { isElectron } from "../../env";
import { Button } from "../ui/button";

export default function CrayonPanel({ visible }: { visible: boolean }) {
  const gt = useGT();
  const [status, setStatus] = useState<"loading" | "ready" | "failed">("loading");

  const attach = (guest: HTMLElement | null) => {
    if (!guest) return;
    const ready = () => setStatus("ready");
    const failed = () => setStatus("failed");
    const loadFailed = (event: Event) => {
      const { isMainFrame, errorCode } = event as Event & {
        isMainFrame: boolean;
        errorCode: number;
      };
      if (isMainFrame && errorCode !== -3) failed();
    };
    guest.addEventListener("did-finish-load", ready);
    guest.addEventListener("did-fail-load", loadFailed);
    guest.addEventListener("render-process-gone", failed);
    return () => {
      guest.removeEventListener("did-finish-load", ready);
      guest.removeEventListener("did-fail-load", loadFailed);
      guest.removeEventListener("render-process-gone", failed);
    };
  };

  return (
    <div className={visible ? "relative flex min-h-0 flex-1 flex-col" : "hidden"} inert={!visible}>
      {!isElectron ? (
        <p className="m-auto text-sm text-muted-foreground">{gt`Available in the desktop app.`}</p>
      ) : status === "failed" ? (
        <div role="alert" className="m-auto flex flex-col items-center gap-3 p-4 text-sm">
          <T>Couldn’t load Crayon.</T>
          <Button variant="outline" size="sm" onClick={() => setStatus("loading")}>
            <T>Retry</T>
          </Button>
        </div>
      ) : (
        <>
          <webview
            ref={attach}
            aria-label={gt`Crayon`}
            partition={DESKTOP_CRAYON.partition}
            src={DESKTOP_CRAYON.src}
            className="flex min-h-0 w-full flex-1"
          />
          {status === "loading" ? (
            <div
              role="status"
              className="pointer-events-none absolute inset-0 grid place-items-center bg-background text-sm text-muted-foreground"
            >
              <T>Loading Crayon…</T>
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}
