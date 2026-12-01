import test from "node:test";
import assert from "node:assert/strict";
import { buildEgoScript } from "../mac-collector/collect.mjs";

test("generated ego-browser script uses TaskSpace p1 reuse and absolute screenshot paths", () => {
  const script = buildEgoScript([
    { fullName: "owner/repo", targetUrl: "https://github.com/owner/repo", outPath: "/tmp/owner__repo.png" },
  ]);
  assert.match(script, /taskSpace\("gitpulse-daily"\)/);
  assert.match(script, /task\.page\("p1"\)/);
  assert.match(script, /task\.finish\(\{\s*keep:\s*\[\]\s*\}\)/);
  assert.match(script, /\/tmp\/owner__repo\.png/);
});
