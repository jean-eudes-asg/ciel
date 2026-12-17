import { test } from "node:test";
import assert from "node:assert/strict";
import { installFakeDom } from "./fakedom.mjs";

test("each shape click updates the latest settings after save replaces the object", async () => {
  installFakeDom();
  const { cloudShapes } = await import("../src/settings/cloud-shapes.ts");
  const { CLOUD_SHAPES } = await import("../src/cloud/render-cloud.ts");
  let settings = { cloudShape: "classic" };
  const saved = [];
  const picker = cloudShapes(() => settings, () => {
    saved.push(settings.cloudShape);
    settings = { ...settings };
  });
  for (const button of picker.el.children) button.onclick();
  assert.deepEqual(saved, Object.keys(CLOUD_SHAPES));
});
