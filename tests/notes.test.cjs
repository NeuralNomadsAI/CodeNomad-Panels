const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { test } = require("node:test");
const vm = require("node:vm");

test("switching conversations saves the pending note to its original conversation", async () => {
  const source = readFileSync(join(__dirname, "../notes/init.js"), "utf8");
  const locales = require("../notes/locales.json");
  const ui = {
    col: (props, children) => ({ props, children }),
    row: (props, children) => ({ props, children }),
    choice: (props) => ({ props }),
    field: (props) => ({ props }),
    spacer: () => ({}),
    text: () => ({}),
    button: () => ({}),
  };
  let context = { sessionId: "first" };
  let follow;
  const calls = [];
  const notes = new Map([
    ["first", { text: "First note", revision: 1 }],
    ["second", { text: "Second note", revision: 2 }],
  ]);
  const pending = new Set();
  const timers = new Set();
  const host = {
    context: () => context,
    contextChanged: { Connect(listener) { follow = listener; } },
    notes: {
      changed: { Connect() {} },
      get: async () => ({ note: notes.get(context.sessionId) }),
      list: async () => ({ notes: [] }),
      async set({ sessionID = context.sessionId, text, revision }) {
        calls.push({ sessionID, text, revision });
        const note = notes.get(sessionID);
        if (note.revision !== revision) return { status: "conflict", note };
        notes.set(sessionID, { text, revision: 3 });
        return { status: "saved", revision: 3 };
      },
    },
  };
  const module = { exports: {} };
  vm.runInNewContext(source, {
    require: (id) => ({ "@rune/ui": ui, "@codenomad": host, "@self/locales": locales })[id],
    module,
    task: { spawn(fn, ...args) {
      const promise = Promise.resolve(fn(...args));
      pending.add(promise);
      promise.then(() => pending.delete(promise));
    } },
    setTimeout: (fn) => { timers.add(fn); return fn; },
    clearTimeout: (fn) => timers.delete(fn),
  });
  const settle = async () => {
    while (pending.size) await Promise.all(pending);
  };
  const field = () => module.exports.render().children[1].props;
  await settle();
  field().onChange({ text: "First draft" });
  context = { sessionId: "second" };
  follow(context);
  for (const timer of timers) timer();
  await settle();
  assert.deepEqual(calls, [{ sessionID: "first", text: "First draft", revision: 1 }]);
  assert.equal(field().value, "Second note");
});
