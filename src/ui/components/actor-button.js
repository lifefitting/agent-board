import { el } from "./element.js";
import { createRoleIconSvg } from "./role-icon.js";

export function createActorButton(actorName, memberByName, isTarget, onClick) {
  const btn = el("button", `ev-actor${isTarget ? " is-target" : ""}`);
  btn.type = "button";
  const cleanName = String(actorName || "?");
  if (cleanName !== "all" && cleanName !== "?") {
    const member = memberByName ? memberByName.get(cleanName) : null;
    btn.appendChild(createRoleIconSvg(member ? member.role : "worker", cleanName, member ? member.status : "idle", 12));
  }
  btn.appendChild(el("span", "", isTarget ? `@${cleanName}` : cleanName));
  if (typeof onClick === "function") btn.addEventListener("click", onClick);
  return btn;
}
