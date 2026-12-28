// One sign-in for the web apps, the part that runs in the browser: it asks the login, hands a pass to this app, and puts "Switch from A to B?".
const json = async (url, body, credentials) => {
  const response = await fetch(url, {
    method: "POST", credentials, body: JSON.stringify(body), headers: { "content-type": "application/json", "x-version": "1", ...(body.app ? { "x-app": body.app } : {}) },
  });
  return response.json();
};
/** A form post to this app's own server, with the token its page was given. */
const own = async (path, fields) => (await fetch(path, { method: "POST", body: new URLSearchParams(fields) })).json();

const say = (place, text) => {
  place.textContent = "";
  const note = document.createElement("p");
  note.className = "notice";
  note.setAttribute("role", "alert");
  note.textContent = text;
  place.append(note);
};

function question(place, from, to, answer) {
  place.textContent = "";
  const heading = document.createElement("h1");
  heading.className = "heading";
  heading.textContent = `Switch from ${from} to ${to}?`;
  const button = (text, go, main) => {
    const made = document.createElement("button");
    made.type = "button";
    made.className = main ? "button main" : "button";
    made.textContent = text;
    made.onclick = () => {
      for (const b of place.querySelectorAll("button")) b.disabled = true;
      answer(go).catch(() => say(place, "Something went wrong. Open the link again."));
    };
    return made;
  };
  const both = document.createElement("div");
  both.className = "stack";
  both.append(button(`Switch to ${to}`, true, true), button(`Stay as ${from}`, false));
  place.className = "stack";
  place.append(heading, both);
}

// The login's own page on the way to another listed domain.
const jump = document.querySelector("[data-jump]");
if (jump) {
  const trip = location.hash.slice(1);
  history.replaceState(null, "", location.pathname);
  const open = async (more) => {
    const answer = await json("/api/web/trip/open", { trip, ...more }, "same-origin");
    if (answer.done) return location.replace(answer.done.url);
    if (answer.ask === "switch") return question(jump, answer.from, answer.to, (go) => open({ go }));
    say(jump, answer.say ?? "Something went wrong.");
  };
  open().catch(() => say(jump, "Something went wrong. Go back and try again."));
}

// After a sign-in by form: the login learns which account this browser now has.
const join = document.querySelector("[data-join]");
if (join) {
  const { login, app, pass, next } = join.dataset;
  json(`${login}/api/web/browser/set`, { app, pass }, "include").catch(() => {}).then(() => location.replace(next));
}

// A pass that an app, or the login, sent this browser here with.
const arrival = document.querySelector("[data-arrive]");
if (arrival) {
  const { login, app, form, next, same } = arrival.dataset;
  const pass = location.hash.slice(1);
  history.replaceState(null, "", location.pathname);
  const take = async (fields) => {
    const answer = await own("/login-pass", { form, next, ...fields });
    if (answer.next) return location.replace(answer.next);
    if (answer.ask) return question(arrival, answer.ask.from, answer.ask.to, (go) => take({ switch: answer.ask.switch, go: go ? "1" : "" }));
    say(arrival, answer.say);
  };
  const start = async () => {
    if (!same) return take({ pass, trip: "1" });
    // The login is asked first: only it knows who else is signed in in this browser.
    const answer = await json(`${login}/api/web/browser/ask`, { app, pass }, "include").catch(() => null);
    if (answer?.ask === "switch") return question(arrival, answer.from, answer.to, (go) => take({ switch: answer.switch, go: go ? "1" : "" }));
    if (answer?.no) return say(arrival, answer.say);
    return take({ pass });
  };
  start().catch(() => say(arrival, "Something went wrong. Open the link again."));
}

// Back from the login's page on another domain.
const back = document.querySelector("[data-return]");
if (back) {
  const code = new URLSearchParams(location.search).get("code") ?? "";
  own("/login-trip", { form: back.dataset.return, code })
    .then((answer) => location.replace(answer.next))
    .catch(() => say(back, "Something went wrong. Go back and try again."));
}

// A page opened without a session asks in the background who is signed in in this browser. A public page is already shown.
if (document.querySelector("[data-ask]")) {
  (async () => {
    const config = await (await fetch("/login-config")).json();
    if (!config.ask) return;
    const answer = await json(`${config.login}/api/web/browser/ask`, { app: config.app }, "include");
    if (!answer.done?.pass) return;
    const next = document.querySelector("form") ? config.home : location.pathname + location.search;
    const taken = await own("/login-pass", { form: config.form, next: new URLSearchParams(location.search).get("next") ?? next, pass: answer.done.pass });
    if (taken.next) location.replace(taken.next);
  })().catch(() => {});
}
