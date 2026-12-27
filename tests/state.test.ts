import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { openBus } from "../src/store.js";
import { makeTempDb } from "./helpers.js";

describe("shared project state across agents", () => {
  it("lets one agent write state that another agent can read", () => {
    const temp = makeTempDb();
    const writer = openBus(temp.dbPath);
    const reader = openBus(temp.dbPath);
    try {
      writer.register({ name: "grok-bot", kind: "grok" });
      reader.register({ name: "capy", kind: "capy" });

      writer.setState({
        project: "demo",
        key: "goal",
        value: "Align on the login flow",
        updated_by: "grok-bot",
      });
      writer.setState({
        project: "demo",
        key: "ui.rules",
        value: "Use 8px spacing and a single primary button",
        updated_by: "grok-bot",
      });
      writer.setState({
        project: "demo",
        key: "branch",
        value: "feat/login",
        updated_by: "capy",
      });

      const goal = reader.getState("demo", "goal");
      assert.equal(goal?.value, "Align on the login flow");
      assert.equal(goal?.updated_by, "grok-bot");

      const all = reader.listState("demo");
      assert.deepEqual(
        all.map((entry) => entry.key),
        ["branch", "goal", "ui.rules"],
      );

      reader.setState({
        project: "demo",
        key: "goal",
        value: "Ship login and session restore",
        updated_by: "capy",
      });

      const updated = writer.getState("demo", "goal");
      assert.equal(updated?.value, "Ship login and session restore");
      assert.equal(updated?.updated_by, "capy");
    } finally {
      writer.close();
      reader.close();
      temp.cleanup();
    }
  });
});
