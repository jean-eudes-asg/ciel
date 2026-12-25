// Encodes a picture as PNG here, off the page's thread (canvas.ts): for a
// photo on a full screen that takes a few hundred ms, every minute when the
// desktop shows a clock. Null back when it can't.

self.onmessage = async (e: MessageEvent<ImageBitmap>) => {
  try {
    const canvas = new OffscreenCanvas(e.data.width, e.data.height);
    canvas.getContext("2d")!.drawImage(e.data, 0, 0);
    const bytes = await (await canvas.convertToBlob({ type: "image/png" })).arrayBuffer();
    self.postMessage(bytes, { transfer: [bytes] });
  } catch {
    self.postMessage(null);
  } finally {
    e.data.close();
  }
};
