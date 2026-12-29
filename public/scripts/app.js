// Ask in a dialog of our own instead of the browser's for hx-confirm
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
      if (dialog.returnValue === "ok") event.detail.issueRequest(true);
    },
    { once: true }
  );
  dialog.showModal();
});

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
