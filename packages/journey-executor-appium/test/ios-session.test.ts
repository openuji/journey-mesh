import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { createIosWebdriverIoSession } from "../src/ios-session.js";

test("iOS issues one tap on the bound element and rechecks cancellation after measuring it", async (t) => {
  const commands: unknown[] = [];
  const controller = new AbortController();
  const server = createServer(async (request, response) => {
    const path = request.url!;
    let value: unknown = null;
    if (path === "/session") value = { sessionId: "test", capabilities: { platformName: "iOS" } };
    else if (path.endsWith("/attribute/hittable")) value = "true";
    else if (path.endsWith("/window/rect")) {
      value = { x: 0, y: 0, width: 400, height: 800 };
      if (commands.length === 2) controller.abort(new Error("cancelled before tap"));
    } else if (path.endsWith("/rect")) {
      value = { x: path.includes("/clipped/") ? -10 : 10, y: 20, width: 100, height: 40 };
    } else if (path.endsWith("/execute/sync")) {
      let body = "";
      for await (const chunk of request) body += chunk;
      commands.push(JSON.parse(body));
    } else if (path.endsWith("/click")) commands.push(path);
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ value }));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  t.after(() => new Promise<void>((done) => server.close(() => done())));
  const session = await createIosWebdriverIoSession({ capabilities: {}, port: (server.address() as AddressInfo).port, signal: controller.signal });
  try {
    await session.tap("button");
    await session.tap("clipped");
    await assert.rejects(session.tap("cancel"), /cancelled before tap/);
    assert.deepEqual(commands, [
      { script: "mobile: tap", args: [{ elementId: "button", x: 50, y: 20 }] },
      "/session/test/element/clipped/click"
    ]);
  } finally { await session.close(); }
});
