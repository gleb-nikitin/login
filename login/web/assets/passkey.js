// The passkey buttons: one press asks the system, and what it answers goes back to this server, which asks the login.
// Without scripts, or in a browser without passkeys, the buttons stay hidden.
const bytes = (text) => Uint8Array.from(atob(text.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
const text = (buffer) => btoa(String.fromCharCode(...new Uint8Array(buffer))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const listed = (list) => list?.map((c) => ({ ...c, id: bytes(c.id) }));

/** The system's sheet for making a passkey, and what it made. */
export async function create(options) {
  const made = await navigator.credentials.create({ publicKey: {
    ...options, challenge: bytes(options.challenge), user: { ...options.user, id: bytes(options.user.id) },
    excludeCredentials: listed(options.excludeCredentials),
  } });
  return { id: made.id, rawId: text(made.rawId), type: made.type, clientExtensionResults: made.getClientExtensionResults(), response: {
    clientDataJSON: text(made.response.clientDataJSON), attestationObject: text(made.response.attestationObject),
    transports: made.response.getTransports?.() ?? [],
  } };
}
/** The system's sheet for signing with one, and what it signed. */
async function sign(options) {
  const made = await navigator.credentials.get({ publicKey: { ...options, challenge: bytes(options.challenge), allowCredentials: listed(options.allowCredentials) } });
  const { response } = made;
  return { id: made.id, rawId: text(made.rawId), type: made.type, clientExtensionResults: made.getClientExtensionResults(), response: {
    clientDataJSON: text(response.clientDataJSON), authenticatorData: text(response.authenticatorData), signature: text(response.signature),
    ...(response.userHandle ? { userHandle: text(response.userHandle) } : {}),
  } };
}

const WHY = { InvalidStateError: "This device has one already.", SecurityError: "Passkeys don’t work here." };

for (const button of document.querySelectorAll("button[data-passkey]")) {
  if (!window.PublicKeyCredential) continue;
  const { passkey: kind, form, as = "" } = button.dataset;
  const said = document.getElementById(button.dataset.said);
  const add = kind === "add";
  const post = async (body) => {
    const response = await fetch(`/passkey${location.search}`, { method: "POST", body: new URLSearchParams({ form, as, ...body }) });
    return response.json();
  };
  // On the sign-in form Passkey is a way like the others: the list marks it, and the pane beside is its own.
  const pane = button.dataset.pane && document.getElementById(button.dataset.pane);
  const retry = pane?.querySelector("[data-retry]"), waiting = pane?.querySelector(".quiet");
  const pick = () => {
    const picker = button.closest(".picker");
    for (const radio of picker.querySelectorAll(".ways input")) {
      radio.checked = false;
      radio.parentElement.classList.remove("selected");
    }
    button.classList.add("selected");
    button.setAttribute("aria-current", "true");
    picker.dataset.way = "passkey";
    // On a phone the pane stands above the list, as the form does.
    if (matchMedia("(max-width: 639px)").matches) document.querySelector("main").scrollIntoView();
  };
  // The button itself says it, where no pane beside it does.
  const label = button.dataset.usual ?? button.innerHTML;
  const failed = (text) => {
    said.textContent = text;
    button.disabled = false;
    button.classList.remove("busy");
    if (!pane) button.innerHTML = label;
    if (pane) {
      retry.hidden = false;
      waiting.hidden = true;
    }
  };
  button.hidden = false;
  const use = async () => {
    said.textContent = "";
    button.disabled = true;
    if (!pane) {
      button.textContent = add ? "Adding…" : "Waiting for your device…";
      button.classList.add("busy");
    }
    if (pane) {
      retry.hidden = true;
      waiting.hidden = false;
      pick();
    }
    try {
      let answer = await post({ do: add ? "add-begin" : "begin", kind });
      if (answer.options) {
        let credential;
        try {
          credential = await (add ? create : sign)(answer.options);
        } catch (error) {
          // Closed, timed out or refused by the system: in every browser that means none was used.
          return failed(WHY[error.name] ?? "No passkey used.");
        }
        answer = await post({ do: add ? "add" : "finish", credential: JSON.stringify(credential) });
      }
      if (answer.next) {
        if (add) sessionStorage.setItem("pressed-at", `${Date.now()} ${Math.round(scrollY)}`);
        return location.assign(answer.next);
      }
      failed(answer.say ?? "Something went wrong. Try again.");
    } catch {
      failed("Something went wrong. Try again.");
    }
  };
  button.onclick = use;
  if (retry) retry.onclick = use;
}
