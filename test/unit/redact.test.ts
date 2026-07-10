import * as assert from "node:assert";
import { redactSecrets } from "../../src/log/redact";

describe("secret redaction", () => {
  it("masks a registered secret wherever it appears", () => {
    const out = redactSecrets("connecting with s3cr3t now", ["s3cr3t"]);
    assert.strictEqual(out, "connecting with *** now");
  });

  it("masks every occurrence of a secret", () => {
    const out = redactSecrets("pw pw pw", ["pw"]);
    assert.strictEqual(out, "*** *** ***");
  });

  it("masks common credential patterns even without registration", () => {
    assert.match(redactSecrets("password=letmein", []), /password=\*\*\*/);
    assert.match(redactSecrets("token: abc123", []), /token=\*\*\*/);
  });

  it("treats regex metacharacters in secrets literally", () => {
    const out = redactSecrets("value a.b+c here", ["a.b+c"]);
    assert.strictEqual(out, "value *** here");
  });

  it("ignores empty secrets", () => {
    const out = redactSecrets("nothing to mask", [""]);
    assert.strictEqual(out, "nothing to mask");
  });
});
