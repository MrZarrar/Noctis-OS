// The page says ready before React installs the window listeners.
let pendingLinks = [];
let maximized;
const add = window.addEventListener;
window.addEventListener = function (type, listener, options) {
  add.call(this, type, listener, options);
  if (this !== window || listener == null) return;
  if (type === "noctis:open" && pendingLinks !== undefined) {
    queueMicrotask(() => {
      const links = pendingLinks;
      pendingLinks = undefined;
      for (const url of links ?? []) window.__noctisDispatch(type, url);
    });
  } else if (type === "noctis:maximized" && maximized !== undefined) {
    // The login frame can be replaced by the signed-in frame without a navigation.
    queueMicrotask(() => window.__noctisDispatch(type, maximized));
  }
};
window.__noctisDispatch = (type, detail) => {
  if (type === "noctis:maximized") maximized = detail;
  if (type === "noctis:open" && pendingLinks !== undefined) pendingLinks.push(detail);
  else window.dispatchEvent(new CustomEvent(type, { detail }));
};
