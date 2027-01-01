// What the pages do with scripts: the eye on a password, hints while typing, the mailed link, the waiting screen.
const eye = (off) =>
  `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 12s3.5-6.5 10-6.5S22 12 22 12s-3.5 6.5-10 6.5S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>${off ? '<path d="M4 4l16 16"/>' : ""}</svg>`;

// Passwords are shown unless hidden. The HTML says type="password" and gets it back before submit, so password managers still save and fill.
for (const input of document.querySelectorAll('input[type="password"]')) {
  let shown = true;
  const button = document.createElement("button");
  button.type = "button";
  button.className = "reveal-button";
  const set = () => {
    input.type = shown ? "text" : "password";
    button.title = shown ? "Hide password" : "Show password";
    button.setAttribute("aria-label", button.title);
    button.innerHTML = eye(shown);
  };
  button.onclick = () => { shown = !shown; set(); };
  input.autocapitalize = "none";
  input.spellcheck = false;
  input.setAttribute("autocorrect", "off");
  const box = document.createElement("div");
  box.className = "reveal";
  input.before(box);
  box.append(input, button);
  set();
  if (input.autofocus) input.focus(); // moving the field drops focus
  input.form.addEventListener("submit", () => (input.type = "password"));
  addEventListener("pageshow", set);
}

// What the login said of a field was about what stood there: typing takes it away. Set up at once, so that it also works
// where the hints below never arrive; their own listeners come after it and judge the new text.
for (const input of document.querySelectorAll("input[data-hint], input[data-email]")) {
  const note = document.getElementById(`${input.id}-note`);
  // The address the note speaks of: spaces around it are no change.
  if (input.hasAttribute("data-email") && note.textContent) input.dataset.about = input.value.trim();
  input.addEventListener("input", () => {
    if (input.hasAttribute("data-email")) {
      if (input.value.trim() === input.dataset.about) return;
      delete input.dataset.about;
    }
    note.textContent = "";
    input.removeAttribute("aria-invalid");
  });
}

// The hints come from the login, so the page holds no rule of its own (R-IN-4).
const hinted = document.querySelector("input[data-hint], input[data-email]")
  ? fetch("/login-assets/hints.json").then((r) => r.json()).catch(() => null)
  : Promise.resolve(null);

hinted.then((hints) => {
  if (!hints) return;
  const common = new Set(hints.password.common);
  for (const input of document.querySelectorAll("input[data-hint]")) {
    const note = document.getElementById(`${input.id}-note`);
    const judge = () => {
      const v = input.value.normalize("NFC");
      const text = !v ? "" : [...v].length <= 4 || common.has(v.toLowerCase()) ? hints.password.say_common : [...v].length < hints.password.short_below ? hints.password.say_short : "";
      if (note.textContent !== text) note.textContent = text;
      input.removeAttribute("aria-invalid");
    };
    input.addEventListener("input", judge);
    if (input.value && !note.textContent) judge();
  }
  const doubt = (address) => {
    const at = address.lastIndexOf("@"), domain = address.slice(at + 1).toLowerCase();
    const meant = at > 0 && Object.hasOwn(hints.email.slips, domain) ? hints.email.slips[domain] : undefined;
    if (meant) return { text: hints.email.say_slip.replace("{domain}", meant), use: address.slice(0, at + 1) + meant };
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(address)) return { text: hints.email.say_shape };
  };
  // An address is looked at as soon as its field is left. It only warns; nothing is held up.
  for (const input of document.querySelectorAll("input[data-email]")) {
    const note = document.getElementById(`${input.id}-note`);
    input.addEventListener("blur", () => {
      const address = input.value.trim();
      if (!address || address === input.dataset.about) return;
      input.dataset.about = address;
      const d = doubt(address);
      note.textContent = d?.use ? "" : d?.text ?? "";
      if (!d?.use) return;
      const use = document.createElement("button");
      use.type = "button";
      use.className = "as-link";
      use.dataset.use = d.use;
      use.textContent = d.text;
      note.append(use);
    });
  }
});

// The same for a code or a name.
for (const input of document.querySelectorAll("input[aria-invalid]:not([data-email]):not([data-hint])")) {
  input.addEventListener("input", () => {
    const note = document.getElementById(`${input.id}-note`);
    if (note) note.textContent = "";
    input.removeAttribute("aria-invalid");
  }, { once: true });
}

// The same for a warned password: changed, it gets the usual button back, and "Continue anyway" is not sent for it.
for (const accept of document.querySelectorAll("button.repick")) {
  const form = accept.form, input = form.querySelector("input[data-hint]");
  const choose = form.querySelector("button.button[name=choose]"), copy = form.querySelector("button.unseen[name=choose]");
  const also = accept.closest(".card")?.querySelector(".also");
  const was = input.value;
  const judge = () => {
    const stale = input.value !== was || (form.dataset.way ?? "password") !== "password";
    accept.classList.toggle("stale", stale);
    accept.classList.toggle("main", stale);
    accept.name = stale ? "" : "accept";
    // The copy Enter presses stays a plain send; without a copy "Choose another" is what Enter would press.
    if (copy) copy.name = stale ? "" : "choose";
    if (choose) {
      choose.hidden = stale;
      choose.type = stale && !copy ? "button" : "submit";
    }
    if (also) also.hidden = stale;
    if (stale && input.value !== was) input.removeAttribute("aria-invalid");
  };
  input.addEventListener("input", judge);
  form.addEventListener("change", judge);
}

// "Continue anyway" was about the address as it stood.
for (const button of document.querySelectorAll("button.kept")) {
  const input = button.form.querySelector("input[data-email]");
  input?.addEventListener("input", () => button.classList.toggle("stale", input.value.trim().toLowerCase() !== button.dataset.kept.trim().toLowerCase()));
}
addEventListener("click", (e) => {
  const use = e.target.closest("[data-use]");
  if (!use) return;
  e.preventDefault();
  const input = use.closest(".fieldbox").querySelector("input[data-email]");
  input.value = use.dataset.use;
  input.dispatchEvent(new Event("input"));
  input.focus();
});

// The picked way is shown selected; the radio itself is then not needed on screen.
document.documentElement.classList.add("js");
for (const radio of document.querySelectorAll(".ways input"))
  radio.addEventListener("change", () => {
    radio.form.dataset.way = radio.value;
    for (const r of radio.form.querySelectorAll(".ways input")) r.parentElement.classList.toggle("selected", r.checked);
    const passkey = radio.form.querySelector(".ways [data-passkey]");
    passkey?.classList.remove("selected");
    passkey?.removeAttribute("aria-current");
    // On a phone the form stands above the list: back up to it, so that the press visibly does something.
    if (matchMedia("(max-width: 639px)").matches) document.querySelector("main").scrollIntoView();
  });

// The waiting screen moves on by itself once the mailed link is used in this browser.
const waiting = document.querySelector("[data-waiting]");
if (waiting) {
  // Asked only while the tab is seen, and no longer once the mailed code is over: a forgotten tab stays quiet.
  const until = Date.now() + Number(waiting.dataset.minutes || 10) * 60_000;
  // A sign-in also hears of a tap on the link's page in another browser: by POST, since that answer may sign in (R-MAIL-2).
  const step = waiting.dataset.waiting === "step";
  let asking = false, left = false;
  const ask = async () => {
    if (Date.now() > until) return clearInterval(timer);
    if (document.hidden || asking) return;
    asking = true;
    const answer = await fetch(`/waiting?for=${waiting.dataset.waiting}`, step ? { method: "POST", body: new URLSearchParams({ form: waiting.dataset.form }) } : undefined)
      .then((r) => (r.ok ? r.text() : "")).catch(() => "");
    asking = false;
    // A code sent meanwhile has its own answer.
    if (left) return;
    // The sign-in is over: said here, where "Back" is.
    if (answer.startsWith("over\n")) {
      waiting.textContent = answer.slice(5);
      return clearInterval(timer);
    }
    // "done": go on; an address: the next step of this sign-in.
    const next = answer === "done" ? (waiting.dataset.waiting === "address" ? "/account/profile" : "/continue") : answer.startsWith("/") ? answer : "";
    if (!next) return;
    clearInterval(timer);
    location.assign(next);
  };
  const timer = setInterval(ask, 3000);
  // At once: from its first question on, the link's page offers the tap.
  if (step) ask();
  document.addEventListener("visibilitychange", ask);
  document.addEventListener("submit", () => { left = true; clearInterval(timer); });
}

// A mailed link: the token stands behind the "#", leaves the address bar at once and goes in by a request of this page (R-MAIL-3).
const link = document.querySelector("[data-link]");
if (link) {
  const token = location.hash.slice(1);
  history.replaceState(null, "", location.pathname);
  const lost = () => (link.textContent = "Something went wrong. Open the link from your mail again.");
  // `tap`: the press of "Sign in on ...", which signs in the app that asked (R-MAIL-2). Opening the page never does.
  const hand = (tap) => fetch(location.pathname, { method: "POST", body: new URLSearchParams({ form: link.dataset.link, token, ...(tap ? { tap: "1" } : {}) }) })
    .then((r) => r.json())
    .then((answer) => {
      if (answer.next) return location.replace(answer.next);
      if (answer.panel) {
        link.className = "stack";
        link.innerHTML = answer.panel;
        const press = link.querySelector("[data-tap]");
        if (press) press.onclick = () => { press.disabled = true; hand(true); };
        return;
      }
      // Turned away for now: the token is only in this page's memory, so the next try is offered here.
      link.innerHTML = `<p class="notice" role="alert"></p><button type="button" class="button main">Try again</button>`;
      link.querySelector("p").textContent = answer.say;
      link.querySelector("button").onclick = () => hand(tap);
    })
    .catch(lost);
  hand();
}

// A tab that comes to the front asks in the background, and covers itself only if the account ended or changed (R-SES-9).
const shown = document.querySelector("[data-account]");
if (shown) {
  document.addEventListener("visibilitychange", async () => {
    if (document.visibilityState !== "visible") return;
    const now = await fetch("/waiting?for=account").then((r) => r.text()).catch(() => "unsure");
    if (now === "unsure" || now === shown.dataset.account) return;
    // The whole page: nothing of the earlier account stays on it or can be pressed.
    const page = document.querySelector("main");
    page.innerHTML = `<div class="card"><p class="notice" role="alert">${"You switched accounts. Reload this page."}</p><button class="button main">${"Reload"}</button></div>`;
    page.querySelector("button").onclick = () => location.reload();
  });
}

// "Try again" on the page one network gets for asking too often: an empty address would drop what stands behind the "#",
// which is a mailed link's token.
document.querySelector("[data-again]")?.addEventListener("click", (e) => {
  if (!location.hash) return;
  e.preventDefault();
  location.reload();
});

// A button that copies what it names; without scripts it stays hidden.
for (const button of document.querySelectorAll("button[data-copy]")) {
  if (!navigator.clipboard) continue;
  button.hidden = false;
  button.onclick = () => navigator.clipboard.writeText(button.dataset.copy).then(() => (button.textContent = "Copied"), () => {});
}

// The token of "Undo this change" stands behind the "#": it leaves the address bar and goes into the form.
const hashed = document.querySelector("input[data-hash]");
if (hashed) {
  hashed.value = location.hash.slice(1);
  history.replaceState(null, "", location.pathname);
}
