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

// What was typed goes with the person to the other side, in the form itself and never in an address, and nothing is
// tried yet.
function carry(form, to) {
  const go = document.createElement("button");
  go.name = "carry";
  go.value = "1";
  go.formNoValidate = true;
  go.formAction = to;
  // This page is not to show them again either.
  form.dataset.carried = "";
  go.hidden = true;
  form.append(go);
  form.requestSubmit(go);
  go.remove();
}
// The Sign in / Sign up switch takes them too. With nothing typed it is a plain link, as it is without scripts.
const picker = document.querySelector("form.picker");
if (picker) {
  for (const link of document.querySelectorAll("nav.switch a:not([aria-current])")) {
    link.addEventListener("click", (e) => {
      const typed = [...picker.querySelectorAll('input[data-email], input[name="password"]')].some((i) => i.value);
      if (!typed || e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      e.preventDefault();
      working(link, "");
      carry(picker, link.getAttribute("href"));
    });
  }
}

// On the sign-up form, leaving a field asks what "Create account" would say of it, and says it under the field. What is
// typed stays as it is. No answer, no words.
const signUp = document.querySelector('form[action^="/sign-up"]');
if (signUp) {
  // The fields whose present text the login has judged already, and how often each was typed in.
  const asked = new WeakSet(), edits = new WeakMap();
  for (const input of signUp.querySelectorAll('input[data-email], input[data-hint]')) {
    const name = input.name, note = document.getElementById(`${input.id}-note`);
    input.addEventListener("input", () => {
      asked.delete(input);
      edits.set(input, (edits.get(input) ?? 0) + 1);
    });
    const ask = async () => {
      const value = name === "email" ? input.value.trim() : input.value;
      if (!value || asked.has(input) || (name === "password" && signUp.dataset.way === "link")) return;
      asked.add(input);
      const typed = edits.get(input);
      const answer = await fetch("/sign-up/check", { method: "POST", body: new URLSearchParams({ form: signUp.elements.form.value, [name]: value }) })
        .then((r) => (r.ok ? r.json() : null)).catch(() => null);
      if (!answer) return asked.delete(input);
      // The field has moved on since.
      if (edits.get(input) !== typed || !answer.say) return;
      note.textContent = answer.say;
      if (!answer.signIn) return;
      input.dataset.about = value;
      // A press that is answered with a warning about the password shows these words again, without asking again.
      signUp.elements.taken.value = value;
      const go = document.createElement("button");
      go.type = "button";
      go.className = "as-link";
      go.textContent = "Sign in";
      go.onclick = () => { working(go); carry(signUp, signUp.getAttribute("action").replace("/sign-up", "/sign-in")); };
      note.append(" ", go);
    };
    input.addEventListener("blur", ask);
    // An address that came with the page's link is asked about at once, and so is what was carried over from the other
    // side. What the page shows again was judged by the press before, and is not asked about until it changes.
    if ((name === "email" && signUp.hasAttribute("data-came")) || signUp.hasAttribute("data-from")) ask();
    else if (input.value) asked.add(input);
  }
}

// A field that shows what is saved: its button rests as "… saved" until the value differs (or rests as it is, with
// nothing saved), and the form sends nothing, whether by Enter or any button. Without scripts the button is always
// there to press, and says what a press does.
for (const input of document.querySelectorAll("input[data-saved]")) {
  const button = input.form.querySelector("button.save, button.kept");
  if (!button) continue;
  const saved = input.dataset.saved.trim(), usual = button.innerHTML;
  const unchanged = () => input.value.trim() === saved && !input.hasAttribute("aria-invalid");
  const judge = () => {
    if (button.dataset.pause) return;
    const rest = unchanged();
    button.disabled = rest;
    if (rest && (saved || button.dataset.done)) button.textContent = button.dataset.word;
    else button.innerHTML = usual;
  };
  input.form.addEventListener("submit", (e) => { if (unchanged()) e.preventDefault(); });
  input.addEventListener("input", judge);
  button.addEventListener("rested", judge);
  addEventListener("pageshow", judge);
  judge();
}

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

// A page that is left keeps no password, and one that was handed what was typed keeps neither field: "Back" would bring
// them back, after a sign-out too.
addEventListener("pagehide", () => {
  for (const input of document.querySelectorAll('input[name="password"], form[data-carried] input[name="email"]')) {
    input.value = "";
    input.removeAttribute("value");
  }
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
  const timer = setInterval(async () => {
    if (Date.now() > until) return clearInterval(timer);
    if (document.hidden) return;
    const answer = await fetch(`/waiting?for=${waiting.dataset.waiting}`).then((r) => r.text()).catch(() => "");
    if (answer !== "done") return;
    clearInterval(timer);
    location.assign(waiting.dataset.waiting === "address" ? "/account/profile" : "/continue");
  }, 3000);
}

// A mailed link: the token stands behind the "#", leaves the address bar at once and goes in by a request of this page (R-MAIL-3).
const link = document.querySelector("[data-link]");
if (link) {
  const token = location.hash.slice(1);
  history.replaceState(null, "", location.pathname);
  const lost = () => (link.textContent = "Something went wrong. Open the link from your mail again.");
  // `tap`: the press of "Sign in on ...", which signs in the app that asked (R-MAIL-2). Opening the page never does.
  // One request at a time: a second one would find the link spent and say so over the sign-in that worked.
  let asking = false;
  const hand = (tap) => !asking && (asking = true) && fetch(location.pathname, { method: "POST", body: new URLSearchParams({ form: link.dataset.link, token, ...(tap ? { tap: "1" } : {}) }) })
    .then((r) => r.json())
    .then((answer) => {
      if (answer.next) return location.replace(answer.next);
      asking = false;
      if (answer.panel) {
        link.className = "stack";
        link.innerHTML = answer.panel;
        const press = link.querySelector("[data-tap]");
        if (press) press.onclick = () => { working(press); hand(true); };
        return;
      }
      // Turned away for now: the token is only in this page's memory, so the next try is offered here.
      link.innerHTML = `<p class="notice" role="alert"></p><button type="button" class="button main">Try again</button>`;
      link.querySelector("p").textContent = answer.say;
      const again = link.querySelector("button");
      again.onclick = () => { working(again); hand(tap); };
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
    const reload = page.querySelector("button");
    reload.onclick = () => { working(reload); location.reload(); };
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
  const usual = button.textContent;
  const say = (word) => {
    button.textContent = word;
    button.disabled = true;
    setTimeout(() => { button.textContent = usual; button.disabled = false; }, 2000);
  };
  button.onclick = () => navigator.clipboard.writeText(button.dataset.copy).then(() => say("Copied"), () => say("Not copied"));
}

// The token of "Undo this change" stands behind the "#": it leaves the address bar and goes into the form.
const hashed = document.querySelector("input[data-hash]");
if (hashed) {
  hashed.value = location.hash.slice(1);
  history.replaceState(null, "", location.pathname);
}

// Every press is answered: what was pressed says what it is doing until the next page is here, and a second press
// sends nothing. Without scripts the next page says what happened.
const pressed = new Map();
// A screen reader hears what a button says of its press.
const voice = document.body?.appendChild(Object.assign(document.createElement("span"), { className: "unseen" }));
voice?.setAttribute("role", "status");
function heard(text) { if (voice) voice.textContent = text; }
function working(button, say) {
  if (pressed.has(button)) return;
  pressed.set(button, button.innerHTML);
  button.classList.add("busy");
  button.setAttribute("aria-busy", "true");
  if (say !== "") button.textContent = `${say ?? doing((button.innerText ?? button.textContent).trim())}…`;
  if (say !== "") heard(button.textContent);
}
function doing(label) {
  const words = [["Sign in", "Signing in"], ["Sign up", "Signing up"], ["Sign out", "Signing out"], ["Save", "Saving"], ["Change", "Saving"],
    ["Set password", "Saving"], ["Turn", "Saving"], ["Send", "Sending"], ["Email me", "Sending"], ["Remove", "Removing"], ["Delete", "Deleting"], ["Add", "Adding"],
    ["Connect", "Opening"], ["Create", "Creating"], ["Make the", "Creating"], ["Confirm", "Checking"], ["Search", "Searching"], ["Close", "Closing"]];
  return words.find(([first]) => label.startsWith(first))?.[1] ?? "One moment";
}
const rest = () => {
  for (const [button, was] of pressed) {
    button.innerHTML = was;
    button.classList.remove("busy");
    button.removeAttribute("aria-busy");
  }
  pressed.clear();
  for (const form of document.querySelectorAll("form[data-sent]")) delete form.dataset.sent;
};
// Back to this page from the next one.
addEventListener("pageshow", (e) => { if (e.persisted) rest(); });
// Last of all that hear a submit: one that a script has taken over is left to it.
addEventListener("submit", (e) => {
  if (e.defaultPrevented) return;
  const form = e.target;
  if (form.dataset.sent) return e.preventDefault();
  form.dataset.sent = "1";
  sessionStorage.setItem("pressed-at", `${Date.now()} ${Math.round(scrollY)}`);
  const button = e.submitter?.classList.contains("unseen") ? form.querySelector(".button.main") : e.submitter;
  if (button && button.name === "provider") working(button, `Opening ${button.innerText.trim().split(/\s+/).pop()}`);
  else if (button && !button.hidden) working(button);
  // A page that never came: the buttons are usable again.
  setTimeout(rest, 30_000);
});
// A button that leads to another page stays pressed until that page is here.
addEventListener("click", (e) => {
  const link = e.target.closest("a.button[href]");
  if (!link || e.defaultPrevented || e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || link.target) return;
  working(link, "");
  setTimeout(rest, 30_000);
});

// What the last press did is said on its button, after a moment of "Saving…". The press itself was sent at once: the
// wait is only this page's, counted from the press, so leaving early loses nothing.
function answered() {
  const buttons = document.querySelectorAll("button[data-done]");
  if (!buttons.length) return;
  const [at, y] = (sessionStorage.getItem("pressed-at") ?? "").split(" ").map(Number);
  sessionStorage.removeItem("pressed-at");
  const left = at ? Math.min(2000, Math.max(0, at + 2000 - Date.now())) : 0;
  // The page stands where it was pressed, so the button is in sight.
  if (left) scrollTo(0, y);
  for (const button of buttons) {
    const { done, usual } = button.dataset;
    const show = () => {
      delete button.dataset.pause;
      button.disabled = false;
      button.classList.remove("busy");
      button.removeAttribute("aria-busy");
      button.textContent = done;
      heard(done);
      // A save rests. Any other button cannot be pressed while it says what happened, then gets its own words back.
      if (button.classList.contains("save")) return button.dispatchEvent(new Event("rested"));
      button.disabled = true;
      setTimeout(() => { button.textContent = usual; button.disabled = false; }, 2000);
    };
    if (!left) { show(); continue; }
    button.dataset.pause = "1";
    button.disabled = true;
    working(button, doing(usual));
    pressed.delete(button);
    setTimeout(show, left);
  }
}
answered();
