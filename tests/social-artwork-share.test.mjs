import assert from "node:assert/strict";
import test from "node:test";
import {prepareArtworkShare} from "../lib/social/browser.ts";

test("prepares a PNG and caption with a short-lived approval", async t => {
  let completePng;
  const png = new Blob(["graphic"], {type: "image/png"});
  const previousImage = globalThis.Image;
  const previousDocument = globalThis.document;
  globalThis.Image = class {
    set src(_url) { this.onload(); }
  };
  globalThis.document = {
    createElement: () => ({
      getContext: () => ({drawImage() {}}),
      toBlob: callback => { completePng = () => callback(png); },
    }),
  };
  t.after(() => {
    globalThis.Image = previousImage;
    globalThis.document = previousDocument;
  });

  let now = 10_000;
  t.mock.method(Date, "now", () => now);
  let reviewed = true;
  const prepare = () => prepareArtworkShare("<svg/>", 1920, "result.png", "Confirmed result", () => reviewed);
  const pending = prepare();
  await Promise.resolve();
  completePng();

  const share = await pending;
  assert.equal(share.file.name, "result.png");
  assert.equal(share.file.type, "image/png");
  assert.equal(await share.file.text(), "graphic");
  assert.equal(share.caption, "Confirmed result");
  assert.equal(share.isCurrent(), true);
  reviewed = false;
  assert.equal(share.isCurrent(), false);
  reviewed = true;
  now += 30_000;
  assert.equal(share.isCurrent(), false);

  const changedDuringRender = prepare();
  await Promise.resolve();
  reviewed = false;
  completePng();
  await assert.rejects(changedDuringRender, /design changed/);
});
