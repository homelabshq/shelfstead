// Ask in a dialog of our own instead of the browser's for hx-confirm
let isAsking = false;

document.addEventListener("htmx:confirm", (event) => {
  if (!event.detail.question) return;
  event.preventDefault();

  const dialog = document.getElementById("confirm");
  dialog.querySelector("p").textContent = event.detail.question;
  dialog.querySelector("[value=ok]").textContent =
    event.detail.elt.dataset.confirmLabel || "OK";
  dialog.returnValue = "";
  dialog.addEventListener(
    "close",
    () => {
      isAsking = false;
      if (dialog.returnValue === "ok") event.detail.issueRequest(true);
    },
    { once: true }
  );
  isAsking = true;
  dialog.showModal();
});

// Lists that refresh themselves would replace the button that was pressed, and
// htmx ignores buttons that are no longer in the page
document.addEventListener("htmx:beforeSwap", (event) => {
  if (isAsking) event.detail.shouldSwap = false;
});

// Keep the keyboard focus when the focused element is replaced: move it to the
// element with the same id, or else to the first control in the new content
let focused = null;

document.addEventListener("htmx:beforeRequest", (event) => {
  const active = document.activeElement;
  focused = event.detail.elt.contains(active) ? active : null;
});

document.addEventListener("htmx:beforeSwap", (event) => {
  const active = document.activeElement;
  if (!active || active === document.body) return; // Disabled by the request
  focused = event.detail.target.contains(active) ? active : null;
});

document.addEventListener("htmx:afterSettle", (event) => {
  if (!focused || focused.isConnected) return;
  if (document.activeElement && document.activeElement !== document.body) return;
  const next =
    (focused.id && document.getElementById(focused.id)) ||
    event.target.querySelector("a[href], button, summary");
  if (!next) return;
  next.focus({ preventScroll: true });
  focused = null;
});

// On phones the topics are a row that scrolls sideways
function showSelectedTopic(container) {
  const topics = container.querySelector(".topics");
  const selected = topics?.querySelector("input:checked")?.closest(".topic");
  if (!selected) return;
  const left = selected.getBoundingClientRect().left;
  topics.scrollLeft += left - topics.getBoundingClientRect().left - 20;
}

showSelectedTopic(document);
document.addEventListener("htmx:afterSettle", (event) =>
  showSelectedTopic(event.target)
);

// htmx ignores failed requests, which would leave a click looking like nothing
// happened. Background polling (GET) stays quiet.
let hideToast;
function showError(message) {
  const toast = document.getElementById("toast");
  toast.textContent = message;
  toast.hidden = false;
  clearTimeout(hideToast);
  hideToast = setTimeout(() => (toast.hidden = true), 8000);
}

document.addEventListener("htmx:responseError", (event) => {
  if (event.detail.requestConfig.verb === "get") return;
  showError(event.detail.xhr.responseText || "Something went wrong.");
});

document.addEventListener("htmx:sendError", (event) => {
  if (event.detail.requestConfig.verb === "get") return;
  showError("The server can't be reached.");
});

// "/" jumps to the search field
document.addEventListener("keydown", (event) => {
  const search = document.getElementById("q");
  if (event.key !== "/" || !search || event.target.closest("input, select")) return;
  event.preventDefault();
  search.select();
});
