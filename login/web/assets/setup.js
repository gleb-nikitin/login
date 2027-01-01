// The page behind a setup link: the token stays after the # and in this script; each step is asked for with it.
import { create } from "./passkey.js";

const place = document.querySelector("[data-setup-page]");
const token = location.hash.slice(1);
const post = async (fields) => (await fetch("/setup", { method: "POST", body: new URLSearchParams({ token, ...fields }) })).json();
const wrong = "Something went wrong. Open the link again.";

async function step(fields) {
  try {
    const answer = await post(fields);
    if (answer.panel) show(answer.panel);
    return answer;
  } catch {
    show("");
    place.textContent = wrong;
    return {};
  }
}

function show(panel) {
  place.innerHTML = panel;
  place.className = "stack";
  const copy = place.querySelector("button[data-copy]");
  if (copy && navigator.clipboard) {
    copy.hidden = false;
    copy.onclick = () => navigator.clipboard.writeText(copy.dataset.copy).then(() => (copy.textContent = "Copied"), () => {});
  }
  const app = place.querySelector("button[data-setup=app]");
  // Pressed once, and saying so until the next panel is here.
  const busy = (button, say) => {
    button.disabled = true;
    button.setAttribute("aria-busy", "true");
    button.textContent = say;
  };
  if (app) app.onclick = () => { busy(app, "One moment"); step({ do: "app" }); };
  const back = place.querySelector("button[data-setup=back]");
  if (back) back.onclick = () => { busy(back, "One moment"); step({ do: "open" }); };
  const form = place.querySelector("form[data-setup=confirm]");
  if (form) {
    form.onsubmit = (event) => {
      event.preventDefault();
      const send = form.querySelector("button");
      if (send.disabled) return;
      busy(send, "Checking");
      step({ do: "confirm", ...Object.fromEntries(new FormData(form)) });
    };
    form.querySelector("[autofocus]")?.focus();
  }
  const key = place.querySelector("button[data-setup=passkey]");
  if (key && window.PublicKeyCredential) {
    const said = place.querySelector("[data-said]");
    key.hidden = false;
    key.onclick = async () => {
      said.textContent = "";
      busy(key, "Waiting for your device");
      const begun = await step({ do: "passkey-begin" });
      if (begun.options) {
        try {
          const answer = await step({ do: "passkey", credential: JSON.stringify(await create(begun.options)) });
          if (answer.say) said.textContent = answer.say;
        } catch {
          said.textContent = "No passkey used.";
        }
      }
      key.disabled = false;
      key.textContent = "Add a passkey";
      key.removeAttribute("aria-busy");
    };
  }
}

step({ do: "open" });
