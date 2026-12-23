import { registerHooks } from "node:module";
import { installFakeDom } from "./fakedom.mjs";
import { installFakeCanvas, FakeCanvas } from "./fakecanvas.mjs";

export function petDom() {
  registerHooks({
    resolve(specifier, context, next) {
      if (specifier.endsWith(".css")) return { url: "data:text/javascript,", shortCircuit: true };
      return next(specifier, context);
    },
  });
  const { root } = installFakeDom();
  installFakeCanvas();
  globalThis.IntersectionObserver = class { observe() {} unobserve() {} disconnect() {} };
  const create = document.createElement;
  document.createElement = tag => {
    const el = create(tag);
    el.style.removeProperty = key => delete el.style[key];
    if (tag === "canvas") {
      const canvas = new FakeCanvas();
      el.getContext = () => canvas.getContext("2d");
    }
    return el;
  };
  Object.assign(Object.getPrototypeOf(root()), {
    querySelectorAll(selector) { return this.find(selector); },
    prepend(...nodes) { this.append(...nodes); }, animate() {},
  });
  return { root };
}
