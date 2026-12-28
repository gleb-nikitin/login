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
  button.hidden = false;
  button.onclick = async () => {
    said.textContent = "";
    button.disabled = true;
    try {
      let answer = await post({ do: add ? "add-begin" : "begin", kind });
      if (answer.options) {
        let credential;
        try {
          credential = await (add ? create : sign)(answer.options);
        } catch (error) {
          // Closed, timed out or refused by the system: in every browser that means none was used.
          said.textContent = WHY[error.name] ?? "No passkey used.";
          button.disabled = false;
          return;
        }
        answer = await post({ do: add ? "add" : "finish", credential: JSON.stringify(credential) });
      }
      if (answer.next) return location.assign(answer.next);
      said.textContent = answer.say ?? "Something went wrong. Try again.";
    } catch {
      said.textContent = "Something went wrong. Try again.";
    }
    button.disabled = false;
  };
}
