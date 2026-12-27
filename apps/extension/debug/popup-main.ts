// `debug/build.ts` resolves the popup's `main.ts` here.
import { mount } from "svelte";
import { browser } from "wxt/browser";
import "../assets/fonts-popup.css";
import "../assets/base.css";
import Popup from "../entrypoints/popup/Popup.svelte";
import DebugStrip from "./DebugStrip.svelte";
import { DEBUG_PORT, type DebugJob } from "./protocol.ts";
import { onReply } from "./request.ts";

const jobs = browser.runtime.connect({ name: DEBUG_PORT });

// Only a save of the popup's tab and Update from page capture; Save all tabs and the other requests never do.
onReply((message, result) => {
  const reply = result as { status?: unknown; bookmark?: { id?: unknown } } | undefined;
  let job: DebugJob | undefined;
  if (message.type === "save" && message.tab !== undefined && (reply?.status === "created" || reply?.status === "existing") && typeof reply.bookmark?.id === "string") {
    job = { trigger: "save", tab: message.tab, id: reply.bookmark.id, outcome: reply.status };
  } else if (message.type === "capture") {
    job = { trigger: "update", tab: message.tab, id: message.id, outcome: String(reply?.status) };
  }
  if (job !== undefined) jobs.postMessage(job);
});

const strip = document.createElement("div");
document.body.append(strip);
mount(DebugStrip, { target: strip });
mount(Popup, { target: document.body });
