// MIT License — Copyright (c) 2026 NeuralNomadsAI
// Notes: one note per conversation, filed by project. The panel writes notes and, on request,
// offers one to the message box; it never sends a message.
const rune = require("@rune/ui");
const codenomad = require("@codenomad");
const locales = require("@self/locales");

function compact(children) {
  if (!Array.isArray(children)) return [];
  return children.filter((child) => child != null && child !== false);
}

const ui = Object.assign(Object.create(rune), {
  col(props, children) {
    return rune.col(props, compact(children));
  },
  row(props, children) {
    return rune.row(props, compact(children));
  },
});

const PREFILL_BYTES = 2048;
const SAVE_AFTER = 300;

let context = codenomad.context();
let words = locales.en;
// 0 Session, 1 Project, 2 Orphans.
let view = 0;

// The displayed conversation's note: `saved` is what the host holds at `revision`, `text` what the
// field shows. `epoch` counts edits and saves: a read started before either never replaces the
// field. `behind`: a read was skipped while typing; it runs once the field is clean again.
let loaded = false;
let revision = 0;
let saved = "";
let text = "";
let dirty = false;
let epoch = 0;
let behind = false;
let reads = 0;
let status = "";
let timer = null;
let saving = false;
let again = false;
// The conversation the draft was typed in: a save never lands in another one.
let draftSession = null;

// Project and Orphans: every note of the project, newest first; `null` until read.
let notes = null;
let listFailed = false;
let listing = 0;
let listStatus = "";
const unfolded = new Set();

// The armed delete button: { key, version, timer }. A second press within 3 s confirms, unless the
// note changed meanwhile.
let armed = null;
let changedTimer = null;

function say(key) {
  return words[key] || locales.en[key] || key;
}

function session() {
  const id = context.sessionId;
  return id && id !== "info" ? id : null;
}

function utf8(value) {
  let count = 0;
  for (const ch of value) {
    const code = ch.codePointAt(0);
    count += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
  }
  return count;
}

async function read() {
  if (!session()) return;
  const started = epoch;
  const ticket = ++reads;
  const answer = await codenomad.notes.get();
  if (ticket !== reads) return;
  // No answer is a failure, not an empty note: the field stays locked rather than let a draft
  // overwrite a note it never read.
  if (!answer) {
    status = "unavailable";
    return;
  }
  if (dirty || epoch !== started) {
    behind = true;
    return;
  }
  behind = false;
  if (status === "unavailable") status = "";
  const note = answer.note;
  revision = note ? note.revision : 0;
  saved = note ? note.text : "";
  text = saved;
  loaded = true;
}

function schedule() {
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => {
    timer = null;
    task.spawn(save);
  }, SAVE_AFTER);
}

async function save() {
  if (saving) {
    again = true;
    return;
  }
  saving = true;
  try {
    do {
      again = false;
      await write();
    } while (again);
  } finally {
    saving = false;
  }
}

async function write() {
  const draft = text;
  if (draft === saved) {
    dirty = false;
    status = saved ? "saved" : "";
    if (behind) await read();
    return;
  }
  if (draftSession !== session()) return;
  let result = await codenomad.notes.set({ text: draft, revision });
  if (result && result.status === "conflict") {
    if (!draft) {
      // A deletion never overrides a change it did not see: the newer note shows instead.
      revision = result.note ? result.note.revision : 0;
      saved = result.note ? result.note.text : "";
      epoch++;
      if (text === draft) {
        text = saved;
        dirty = false;
      }
      status = result.note ? "changedElsewhere" : "";
      return;
    }
    // Another window wrote meanwhile: the window being typed in wins, at the revision just read.
    for (let tries = 0; result && result.status === "conflict" && tries < 3; tries++) {
      result = await codenomad.notes.set({ text: draft, revision: result.note ? result.note.revision : 0 });
    }
  }
  if (!result) {
    status = "notSaved";
  } else if (result.status === "saved") {
    revision = result.revision;
    saved = draft;
    epoch++;
    if (notes) {
      const listed = notes.find((note) => note.sessionID === draftSession);
      if (listed && draft) Object.assign(listed, { text: draft, revision, updated: Date.now() });
      else if (listed) notes = notes.filter((note) => note !== listed);
    }
    if (text === draft) {
      dirty = false;
      status = draft ? "saved" : "";
      if (behind) await read();
    }
  } else if (result.status === "conflict") {
    revision = result.note ? result.note.revision : 0;
    epoch++;
    status = "notSaved";
  } else {
    status = result.status === "too-large" ? "tooLong" : result.status === "full" ? "full" : "notSaved";
  }
}

async function insert() {
  if (utf8(text) > PREFILL_BYTES) {
    status = "tooLongInsert";
    return;
  }
  // On a phone the host closes the panel after inserting: the note is saved first.
  if (dirty) {
    await save();
    if (dirty) return;
  }
  const result = await codenomad.composer.prefill({ text });
  status = result === "added" ? "added" : result === "too-long" ? "tooLongInsert" : "cannotInsert";
}

// Every note of the project. A note that moves between pages (another window saved it) restarts the
// scan; after three, duplicates are dropped.
async function list() {
  const run = ++listing;
  let all = [];
  for (let attempt = 0; attempt < 3; attempt++) {
    const seen = new Set();
    let cursor;
    let repeated = false;
    all = [];
    do {
      const page = await codenomad.notes.list(cursor);
      if (run !== listing) return;
      if (!page || !Array.isArray(page.notes)) {
        listFailed = true;
        return;
      }
      for (const note of page.notes) {
        if (seen.has(note.sessionID)) repeated = true;
        else {
          seen.add(note.sessionID);
          all.push(note);
        }
      }
      cursor = page.cursor || undefined;
    } while (cursor && !repeated);
    if (!repeated) break;
  }
  notes = all;
  listFailed = false;
}

async function openNote(note) {
  // Opening a conversation can close this panel (always on a phone): a draft is saved first.
  if (dirty) {
    await save();
    if (dirty) {
      view = 0;
      return;
    }
  }
  const result = await codenomad.notes.open(note.sessionID);
  if (!result || !result.opened) {
    listStatus = "cannotOpen";
    unfolded.add(note.sessionID);
  } else if (note.sessionID === session()) {
    view = 0;
  }
}

async function remove(note) {
  const result = await codenomad.notes.delete({ sessionID: note.sessionID, revision: note.revision });
  if (note.sessionID === session()) await read();
  await list();
  listStatus = !result ? "unavailable" : result.status === "deleted" ? "" : "changedElsewhere";
}

function disarm() {
  if (!armed) return;
  clearTimeout(armed.timer);
  armed = null;
}

function trash(key, version, label, disabled, run, stale) {
  const isArmed = armed != null && armed.key === key;
  const name = say(isArmed ? "confirmDelete" : "delete");
  return ui.button(name, {
    label: label ? name + " — " + label : name,
    disabled,
    onPress() {
      if (armed && armed.key === key) {
        const current = armed.version === version;
        disarm();
        if (current) run();
        else stale();
        return;
      }
      disarm();
      armed = { key, version, timer: setTimeout(disarm, 3000) };
    },
  });
}

function muted(value) {
  return ui.text(value, { color: "muted", size: 12 });
}

function sessionView() {
  if (!session()) return [muted(say("noSession"))];
  return [
    ui.field({
      key: "note",
      value: text,
      label: say("notes"),
      placeholder: say("placeholder"),
      rows: 8,
      disabled: !loaded,
      onChange(event) {
        text = event.text;
        dirty = true;
        epoch++;
        draftSession = session();
        status = "saving";
        schedule();
      },
    }),
    ui.row({ key: "bar", w: "full", gap: 8, align: "center", wrap: true }, [
      status ? ui.text(say(status), { size: 12, color: "muted", role: "status" }) : null,
      ui.spacer(),
      codenomad.composer
        ? ui.button(say("insert"), {
            disabled: !text.trim(),
            onPress() {
              task.spawn(insert);
            },
          })
        : null,
      trash(
        "session",
        revision,
        "",
        !text && !revision,
        () => {
          text = "";
          dirty = true;
          epoch++;
          draftSession = session();
          task.spawn(save);
        },
        () => {
          status = "changedElsewhere";
        },
      ),
    ]),
  ];
}

function row(note, orphans) {
  const current = note.sessionID === session();
  const title = note.title || say("untitled");
  const open = unfolded.has(note.sessionID);
  const meta = [codenomad.formatTime(note.updated, "medium"), orphans ? say("deletedConversation") : current ? say("shown") : ""]
    .filter(Boolean)
    .join(" · ");
  return ui.row({ key: "row-" + note.sessionID, w: "full", gap: 6, align: "start", py: 6 }, [
    ui.col({ grow: 1, minW: 0, gap: 2 }, [
      orphans
        ? ui.text(title, { weight: "semibold", size: 13 })
        : ui.button(title, {
            label: say("openConversation") + " — " + title,
            onPress() {
              task.spawn(openNote, note);
            },
          }),
      muted(meta),
      ui.col(
        {
          w: "full",
          role: "button",
          label: say("wholeNote") + " — " + title,
          onPress() {
            if (unfolded.has(note.sessionID)) unfolded.delete(note.sessionID);
            else unfolded.add(note.sessionID);
          },
        },
        [open ? ui.text(note.text, { size: 12 }) : ui.text(note.text, { size: 12, maxLines: 3 })],
      ),
    ]),
    trash(
      "row:" + note.sessionID,
      note.revision,
      title,
      false,
      () => {
        task.spawn(remove, note);
      },
      () => {
        listStatus = "changedElsewhere";
        task.spawn(list);
      },
    ),
  ]);
}

function listView(orphans) {
  const visible = (notes || []).filter((note) => Boolean(note.orphan) === orphans);
  const line = listFailed ? "unavailable" : listStatus || (notes && visible.length === 0 ? (orphans ? "noOrphans" : "noNotes") : "");
  return [
    line ? ui.text(say(line), { size: 12, color: "muted", role: "status" }) : null,
    ui.col({ key: "list", w: "full", gap: 0 }, visible.map((note) => row(note, orphans))),
  ];
}

function select(index) {
  if (index === view) return;
  view = index;
  listStatus = "";
  disarm();
  // A clean field reads again (another backend may have written); a draft keeps its text.
  if (view === 0) {
    if (!dirty) task.spawn(read);
  } else {
    task.spawn(list);
  }
}

function render() {
  const counts = notes && {
    project: notes.filter((note) => !note.orphan).length,
    orphans: notes.filter((note) => note.orphan).length,
  };
  const options = [
    say("session"),
    say("project") + (counts ? " (" + counts.project + ")" : ""),
    say("orphans") + (counts ? " (" + counts.orphans + ")" : ""),
  ];
  return ui.col({ key: "notes", w: "full", h: "full", fill: "background", scrollY: true, pad: 12, gap: 10 }, [
    ui.choice({
      label: say("notes"),
      options,
      selected: view,
      onChange(event) {
        select(event.index);
      },
    }),
    ...(view === 0 ? sessionView() : listView(view === 2)),
  ]);
}

function language(value) {
  const code = ((value.locale || "en").match(/^[A-Za-z]+/) || ["en"])[0];
  return locales[code] || locales.en;
}

function follow(value) {
  const changed = context.sessionId !== value.sessionId;
  context = value;
  words = language(value);
  if (changed) {
    // A draft typed within the last moment of the previous conversation stays unsaved: it never
    // lands in the newly displayed one.
    if (timer) clearTimeout(timer);
    timer = null;
    dirty = false;
    loaded = false;
    text = "";
    saved = "";
    revision = 0;
    status = "";
    epoch++;
    disarm();
    task.spawn(read);
    task.spawn(list);
  }
}

words = language(context);
codenomad.contextChanged.Connect(follow);
// Another window, a deleted conversation or a reconnect: read both again. A draft that could not be
// saved (a connection outage) is saved again then.
codenomad.notes.changed.Connect(() => {
  if (changedTimer) clearTimeout(changedTimer);
  changedTimer = setTimeout(() => {
    changedTimer = null;
    if (dirty) {
      behind = true;
      task.spawn(save);
    } else {
      task.spawn(read);
    }
    task.spawn(list);
  }, 150);
});
task.spawn(read);
task.spawn(list);

module.exports = { render };
