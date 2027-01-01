// One sign-in for the web apps, the part that runs in the browser: it asks the login, hands a pass to this app, and puts "Switch from A to B?".
const json = async (url, body, credentials) => {
  const response = await fetch(url, {
    method: "POST", credentials, body: JSON.stringify(body), headers: { "content-type": "application/json", "x-version": "1", ...(body.app ? { "x-app": body.app } : {}) },
  });
  return response.json();
};
/** A form post to this app's own server, with the token its page was given. */
const own = async (path, fields) => (await fetch(path, { method: "POST", body: new URLSearchParams(fields) })).json();

/** What stops here: the sentence, a way to try again if there is one, and always a way back. */
const say = (place, text, again) => {
  place.textContent = "";
  place.className = "stack";
  const note = document.createElement("p");
  note.className = "notice";
  note.setAttribute("role", "alert");
  note.textContent = text;
  place.append(note);
  if (again) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "button main";
    button.textContent = "Try again";
    button.onclick = () => {
      button.disabled = true;
      button.textContent = "Trying";
      again();
    };
    place.append(button);
  }
  const back = document.createElement("a");
  back.className = "button back";
  // The login's own page knows the app's address; an app's page is already there.
  back.href = `${document.querySelector("[data-home]")?.dataset.home ?? ""}/sign-in`;
  back.textContent = "‹ Back to sign in";
  place.append(back);
};

/** The login is asked whether this browser kept its cookie; WebKit drops one that a page's request set on a first visit. */
const goOn = async (login, app, next) => {
  const seen = await json(`${login}/api/web/browser/ask`, { app }, "include").catch(() => null);
  location.replace(seen?.done?.pass ? next : `/login-join?top=1&next=${encodeURIComponent(next)}`);
};

function question(place, from, to, answer) {
  place.textContent = "";
  const heading = document.createElement("h1");
  heading.className = "heading";
  heading.textContent = "Switch from {from} to {to}?".replace("{from}", () => from).replace("{to}", () => to);
  const button = (text, go, main) => {
    const made = document.createElement("button");
    made.type = "button";
    made.className = main ? "button main" : "button";
    made.textContent = text;
    made.onclick = () => {
      for (const b of place.querySelectorAll("button")) b.disabled = true;
      made.textContent = "One moment";
      answer(go).catch(() => say(place, "Something went wrong. Open the link again."));
    };
    return made;
  };
  const both = document.createElement("div");
  both.className = "stack";
  both.append(button("Switch to {to}".replace("{to}", () => to), true, true), button("Stay as {from}".replace("{from}", () => from), false));
  place.className = "stack";
  place.append(heading, both);
}

// Back from Google, Apple or Facebook: the login takes the answer and sends the browser back to whoever asked.
const provider = document.querySelector("[data-provider]");
if (provider) {
  history.replaceState(null, "", location.pathname);
  json("/api/provider/answer", { params: JSON.parse(provider.dataset.params) }, "same-origin")
    .then((answer) => (answer.done ? location.replace(answer.done.url) : say(provider, answer.say)))
    .catch(() => say(provider, "Something went wrong. Go back and try again."));
}

// The web app's own page back from there: the code goes on as this page's form.
document.querySelector("[data-send]")?.requestSubmit();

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
  json(`${login}/api/web/browser/set`, { app, pass }, "include").catch(() => {}).then(() => goOn(login, app, next));
}

// A pass that an app, or the login, sent this browser here with.
const arrival = document.querySelector("[data-arrive]");
if (arrival) {
  const { login, app, form, next, same } = arrival.dataset;
  const pass = location.hash.slice(1);
  history.replaceState(null, "", location.pathname);
  const take = async (fields) => {
    const answer = await own("/login-pass", { form, next, ...fields });
    // "Stay" and another domain's redirect set nothing here.
    if (answer.next) return same && fields.go !== "" && !fields.trip ? goOn(login, app, answer.next) : location.replace(answer.next);
    if (answer.ask) return question(arrival, answer.ask.from, answer.ask.to, (go) => take({ switch: answer.ask.switch, go: go ? "1" : "" }));
    say(arrival, answer.say, () => take(fields).catch(failed));
  };
  const start = async () => {
    if (!same) return take({ pass, trip: "1" });
    // The login is asked first: only it knows who else is signed in in this browser.
    const answer = await json(`${login}/api/web/browser/ask`, { app, pass }, "include").catch(() => null);
    if (answer?.ask === "switch") return question(arrival, answer.from, answer.to, (go) => take({ switch: answer.switch, go: go ? "1" : "" }));
    if (answer?.no) return say(arrival, answer.say);
    // No answer is not permission: nothing opens until the login has said who else is here.
    if (!answer?.done?.pass) return say(arrival, "We can't check who is signed in here.", () => start().catch(failed));
    return take({ pass });
  };
  const failed = () => say(arrival, "Something went wrong. Open the link again.");
  start().catch(failed);
}

// Back from the login's page on another domain.
const back = document.querySelector("[data-return]");
if (back) {
  const code = new URLSearchParams(location.search).get("code") ?? "";
  const take = () => own("/login-trip", { form: back.dataset.return, code })
    .then((answer) => (answer.next ? location.replace(answer.next) : say(back, answer.say, take)))
    .catch(() => say(back, "Something went wrong. Go back and try again."));
  take();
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
