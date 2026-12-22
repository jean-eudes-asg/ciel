/** Stop drawing when a mounted element scrolls away or the window hides. */
export function watchVisibility(el: HTMLElement, change: (visible: boolean) => void) {
  let stopped = false;
  let inView = false;
  let active = false;
  const sync = () => {
    const next = inView && !document.hidden;
    if (active === next) return;
    active = next;
    change(next);
  };
  const observer = new IntersectionObserver(entries => {
    if (stopped) return;
    inView = entries[entries.length - 1].isIntersecting;
    sync();
  });
  observer.observe(el);
  document.addEventListener("visibilitychange", sync);
  return () => {
    stopped = true;
    observer.disconnect();
    document.removeEventListener("visibilitychange", sync);
    if (active) change(false);
  };
}
