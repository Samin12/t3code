import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { describe, expect, it } from "vite-plus/test";

import { customProviderInstanceIconKey } from "./ProviderInstanceIcon";

describe("customProviderInstanceIconKey", () => {
  it("gives every Claude instance named Voyager… the Voyager icon", () => {
    for (const name of ["Voyager · Claude 100", "Voyager · Claude 200", "  voyager  ", "VOYAGER"]) {
      expect(customProviderInstanceIconKey(ProviderDriverKind.make("claudeAgent"), name)).toBe(
        "voyager",
      );
    }
    expect(
      customProviderInstanceIconKey(ProviderDriverKind.make("claudeAgent"), "Claude · Voyager"),
    ).toBeNull();
    expect(
      customProviderInstanceIconKey(ProviderDriverKind.make("codex"), "Voyager · Codex"),
    ).toBeNull();
  });

  it("keeps the Hermes icon for the Grok instance named Hermes", () => {
    expect(customProviderInstanceIconKey(ProviderDriverKind.make("grok"), " Hermes ")).toBe(
      "hermes",
    );
    expect(customProviderInstanceIconKey(ProviderDriverKind.make("grok"), "Hermes 2")).toBeNull();
    expect(
      customProviderInstanceIconKey(ProviderDriverKind.make("claudeAgent"), "Hermes"),
    ).toBeNull();
  });
});
