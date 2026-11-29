import { el } from "./element.js";
import { dom } from "../core/dom.js";

export function showToast(kind, title, message, code) {
  const toast = el("div", `toast ${kind === "ok" ? "toast-ok" : "toast-err"}`);
  toast.setAttribute("role", kind === "err" ? "alert" : "status");
  toast.appendChild(el("span", "toast-dot"));

  const body = el("div", "toast-body");
  const titleRow = el("div", "toast-title-row");
  titleRow.appendChild(el("span", "toast-title", title));
  if (code) titleRow.appendChild(el("span", "toast-code mono", code));
  body.appendChild(titleRow);
  if (message) body.appendChild(el("div", "toast-msg mono", message));
  toast.appendChild(body);

  const closeBtn = el("button", "toast-close", "×");
  closeBtn.type = "button";
  closeBtn.setAttribute("aria-label", "Dismiss notification");

  let dismissed = false;
  function dismiss() {
    if (dismissed) return;
    dismissed = true;
    toast.remove();
  }
  closeBtn.addEventListener("click", dismiss);
  toast.appendChild(closeBtn);
  dom.toastRegion.appendChild(toast);

  while (dom.toastRegion.children.length > 5) {
    dom.toastRegion.firstElementChild.remove();
  }
  window.setTimeout(dismiss, kind === "err" ? 6500 : 3600);
}
