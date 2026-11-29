import { bindControls } from "./app/controls.js";
import { applyStaticI18n } from "./app/language.js";
import { connectSse, fetchInitialSnapshotFallback, renderLoadingState } from "./app/live.js";
import { refreshRelativeTimes } from "./features/header.js";
import { fetchDetectedIdes } from "./features/ide.js";
import { syncAgentScopeUI } from "./features/swarm-pane.js";
import { syncAllFullscreenUI } from "./layout/fullscreen.js";

syncAgentScopeUI();
bindControls();
applyStaticI18n();
syncAllFullscreenUI();
renderLoadingState();
fetchDetectedIdes();
fetchInitialSnapshotFallback();
connectSse();
window.setInterval(refreshRelativeTimes, 1000);
