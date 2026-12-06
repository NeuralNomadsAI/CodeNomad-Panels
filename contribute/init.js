// MIT License — Copyright (c) 2026 NeuralNomadsAI
const ui = require("@rune/ui");
const codenomad = require("@codenomad");
const locales = require("@self/locales");
const kinds = ["issue", "pullRequest"];

let context = codenomad.context();
let selected = 0;
let search = "";
let page = 1;
let result;
let totals = {};
let status = "";
let generation = 0;
let pending;
let timer;

function say(key) {
  const locale = (context.locale || "en").split("-")[0];
  return (locales[locale] || locales.en)[key] || key;
}

async function load() {
  if (pending) return;
  const identity = generation;
  const kind = kinds[selected];
  const query = search.trim();
  pending = true;
  status = "loading";
  try {
    const response = await codenomad.workItems.list({ kind, query, page });
    if (identity !== generation) return;
    if (!response || response.status !== "ok") {
      status = response && response.reason ? response.reason : "unavailable";
      return;
    }
    result = response;
    status = response.items.length ? "" : "empty";
    if (!query && response.total != null) totals[kind] = response.total;
    const other = kinds[1 - selected];
    if (totals[other] == null) {
      const count = await codenomad.workItems.list({ kind: other, page: 1 });
      if (identity !== generation) return;
      if (count && count.status === "ok" && count.total != null) totals[other] = count.total;
    }
  } finally {
    pending = false;
    if (identity !== generation && !timer) task.spawn(load);
  }
}

function refresh(wait) {
  generation++;
  clearTimeout(timer);
  timer = null;
  if (wait) {
    timer = setTimeout(() => {
      timer = null;
      task.spawn(load);
    }, 350);
  } else {
    task.spawn(load);
  }
}

function itemRow(item, repository) {
  const number = (item.kind === "pullRequest" && repository.provider === "gitlab" ? "!" : "#") + item.number;
  const summary = number + " " + item.title;
  const time = Date.parse(item.updatedAt);
  const details = [
    item.draft ? say("draft") : item.state !== "open" ? say(item.state) : "",
    item.author,
    Number.isFinite(time) ? codenomad.formatTime(time, "medium") : "",
    item.labels.join(", "),
  ].filter(Boolean).join(" · ");
  return ui.col({
    key: item.kind + item.number, w: "full", gap: 2, py: 6, role: "button", label: say("open") + " — " + summary,
    onPress() {
      task.spawn(async () => {
        const identity = generation;
        const answer = await codenomad.workItems.open({
          kind: item.kind, number: item.number, repository: repository.host + "/" + repository.path,
        });
        if (identity === generation && answer !== "opened") status = "unavailable";
      });
    },
  }, [
    ui.text(summary, { w: "full", weight: "semibold", maxLines: 2 }),
    ...(details ? [ui.text(details, { size: 12, color: "muted" })] : []),
  ]);
}

function render() {
  const repository = result && result.repository;
  const tab = (kind) => say(kind) + (totals[kind] == null ? "" : " (" + totals[kind] + ")");
  return ui.col({ key: "contribute", w: "full", h: "full", fill: "background", scrollY: true, pad: 12, gap: 8 }, [
    ui.row({ key: "heading", w: "full", align: "center", gap: 8 }, [
      ui.text(repository ? repository.host + "/" + repository.path : "Contribute", { grow: 1, weight: "semibold" }),
      ui.button(say("refresh"), { onPress() { totals = {}; refresh(false); } }),
    ]),
    ...(repository && repository.access === "anonymous" ? [ui.text(say("anonymous"), { key: "access", color: "muted", size: 12 })] : []),
    ui.choice({
      label: "Contribute", options: kinds.map(tab), selected,
      onChange(event) {
        selected = event.index;
        result = null;
        page = 1;
        refresh(false);
      },
    }),
    ui.field({
      key: "search", label: say("search"), placeholder: say("search"), value: search, rows: 1,
      onChange(event) { search = event.text; page = 1; result = null; refresh(true); },
    }),
    ...(status ? [ui.text(say(status), { key: "status", role: "status", color: "muted", size: 12 })] : []),
    ui.col({ key: "items", w: "full", gap: 2 }, result ? result.items.map(item => itemRow(item, repository)) : []),
    ...(result && (result.page > 1 || result.hasMore) ? [ui.row({ key: "pages", gap: 8 }, [
      ui.button(say("previous"), { disabled: pending || result.page === 1, onPress() { page = result.page - 1; refresh(false); } }),
      ui.button(say("next"), { disabled: pending || !result.hasMore, onPress() { page = result.page + 1; refresh(false); } }),
    ])] : []),
  ]);
}

codenomad.contextChanged.Connect(value => {
  const changed = value.sessionId !== context.sessionId;
  context = value;
  if (changed) {
    result = null;
    totals = {};
    page = 1;
    refresh(false);
  }
});
task.spawn(load);

module.exports = { render };
