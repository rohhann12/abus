import { openBus } from "../src/store.js";

const dbPath = process.argv[2];
const workerId = process.argv[3];
const count = Number(process.argv[4] ?? "25");

if (!dbPath || !workerId) {
  process.stderr.write("usage: wal-worker <dbPath> <workerId> <count>\n");
  process.exit(2);
}

process.env.ABUS_DB_PATH = dbPath;
const bus = openBus(dbPath);

try {
  bus.register({
    name: `worker-${workerId}`,
    kind: "test",
    capabilities: ["wal"],
  });

  for (let i = 0; i < count; i += 1) {
    bus.setState({
      project: "wal",
      key: `w${workerId}-${i}`,
      value: `value-${workerId}-${i}`,
      updated_by: `worker-${workerId}`,
    });
    bus.send({
      from_agent: `worker-${workerId}`,
      to_agent: "collector",
      project: "wal",
      type: "status",
      subject: `tick-${workerId}-${i}`,
      body: `worker ${workerId} write ${i}`,
    });
    bus.listState("wal");
    bus.inbox({ agent: "collector", status: "all", project: "wal" });
  }
} finally {
  bus.close();
}
