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
const NOTE_BYTES = 32 * 1024;
const SAVE_AFTER = 300;

let context = codenomad.context();
let words = locales.en;
// 0 Session, 1 Project, 2 Orphans.
let view = 0;

// Keep unsaved drafts by conversation until the server acknowledges them.
const drafts = new Map();
let active = noteFor(session());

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

function noteFor(id) {
  return drafts.get(id) || { id, loaded: false, text: "", saved: "", revision: 0, version: 0, status: "" };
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
  const note = active;
  if (!note.id || drafts.has(note.id)) return;
  const version = ++note.version;
  const answer = await codenomad.notes.get();
  if (note !== active || version !== note.version || drafts.has(note.id)) return;
  if (!answer) {
    note.status = "unavailable";
    return;
  }
  note.saved = note.text = answer.note ? answer.note.text : "";
  note.revision = answer.note ? answer.note.revision : 0;
  if (note.status === "unavailable") note.status = "";
  note.loaded = true;
}

function edit(note, text) {
  note.text = text;
  note.version++;
  note.status = "saving";
  drafts.set(note.id, note);
  clearTimeout(note.timer);
  note.timer = setTimeout(() => task.spawn(save, note), SAVE_AFTER);
}

async function save(note) {
  clearTimeout(note.timer);
  if (note.saving) return note.saving;
  note.saving = write(note);
  try {
    await note.saving;
  } finally {
    note.saving = null;
  }
}

async function write(note) {
  while (note.text !== note.saved) {
    const text = note.text;
    if (utf8(text) > NOTE_BYTES) {
      note.status = "tooLong";
      return;
    }
    let result;
    for (let tries = 0; tries < 4; tries++) {
      result = await codenomad.notes.set({ sessionID: note.id, text, revision: note.revision });
      if (!result || result.status !== "conflict") break;
      note.revision = result.note ? result.note.revision : 0;
      note.saved = result.note ? result.note.text : "";
      if (note.text !== text) break;
      if (!text) {
        // Deleting never overrides a change it didn't see.
        note.text = note.saved;
        note.status = note.saved ? "changedElsewhere" : "";
        drafts.delete(note.id);
        return;
      }
    }
    if (result && result.status === "saved") {
      note.revision = result.revision;
      note.saved = text;
    } else if (note.text === text && note.text !== note.saved) {
      const code = result && result.status;
      note.status = code === "too-large" ? "tooLong" : code === "full" ? "full" : "notSaved";
      return;
    }
  }
  note.status = note.saved ? "saved" : "";
  drafts.delete(note.id);
}

async function insert() {
  const note = active;
  if (utf8(note.text) > PREFILL_BYTES) {
    note.status = "tooLongInsert";
    return;
  }
  // On a phone the host closes the panel after inserting: the note is saved first.
  if (drafts.has(note.id)) await save(note);
  if (active !== note || drafts.has(note.id)) return;
  const result = await codenomad.composer.prefill({ text: note.text });
  note.status = result === "added" ? "added" : result === "too-long" ? "tooLongInsert" : "cannotInsert";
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
  const previous = active;
  if (drafts.has(previous.id)) {
    await save(previous);
    if (active !== previous) return;
    if (drafts.has(previous.id)) {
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
  const note = active;
  if (!note.id) return [muted(say("noSession"))];
  return [
    ui.field({
      key: "note:" + note.id,
      value: note.text,
      label: say("notes"),
      placeholder: say("placeholder"),
      rows: 8,
      disabled: !note.loaded,
      onChange(event) {
        edit(note, event.text);
      },
    }),
    ui.row({ key: "bar", w: "full", gap: 8, align: "center", wrap: true }, [
      note.status ? ui.text(say(note.status), { key: "status", size: 12, color: "muted", role: "status" }) : null,
      ui.spacer(),
      codenomad.composer
        ? ui.button(say("insert"), {
            disabled: !note.text.trim(),
            onPress() {
              task.spawn(insert);
            },
          })
        : null,
      trash(
        "session",
        note.revision,
        "",
        !note.loaded || (!note.text && !note.revision),
        () => {
          edit(note, "");
          task.spawn(save, note);
        },
        () => {
          note.status = "changedElsewhere";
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
    task.spawn(read);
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
  const previous = active;
  context = value;
  words = language(value);
  if (changed) {
    active = noteFor(session());
    if (drafts.has(previous.id)) task.spawn(save, previous);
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
    for (const note of drafts.values()) {
      if (note.status === "notSaved") task.spawn(save, note);
    }
    task.spawn(read);
    task.spawn(list);
  }, 150);
});
task.spawn(read);
task.spawn(list);

module.exports = { render };
