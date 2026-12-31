import { app } from "../../scripts/app.js";
import { api } from "../../scripts/api.js";

const CATEGORIES = [
  ["0", "#0 general"],
  ["1", "#1 artist"],
  ["3", "#3 copyright"],
  ["4", "#4 characters"],
  ["5", "#5 meta"],
];
const ARTIST_CATEGORY = "1";
const ARTIST_PREFIX = "";
const CHUNK_SIZE = 200;
const NODE_MIN_WIDTH = 440;
const WIDGET_MIN_HEIGHT = 220;
const RAW_TAG_MAX_LENGTH = 3;
const RETRY_DELAYS = [500, 1000, 2000, 4000, 8000];
const QUERY_PREFIX = /^(\s*)(?:(#[01345])(?=\s|$))?(\s*)(\*(?=\s|$))?/;
const NODE_COLOR = "#1e1e2c";
const SCORE_TIERS = [
  { value: 1e9, suffix: "b" },
  { value: 1e6, suffix: "m" },
  { value: 1e3, suffix: "k" },
];

const stylesheet = document.createElement("link");
stylesheet.rel = "stylesheet";
stylesheet.href = new URL("./PromptWithTags.css", import.meta.url);
document.head.append(stylesheet);

const sizeStyle = document.createElement("style");
sizeStyle.textContent = ".lg-node[data-prompt-with-tags][data-collapsed] { min-width: 0 !important; }";
document.head.append(sizeStyle);

function truncateToSigFigs(value, sigFigs) {
  if (value <= 0) return 0;
  const magnitude = Math.floor(Math.log10(value));
  const factor = Math.pow(10, sigFigs - 1 - magnitude);
  return Math.floor(value * factor) / factor;
}

function formatCount(value) {
  const tier = SCORE_TIERS.find((t) => value >= t.value);
  if (!tier) return Math.trunc(value).toString();

  const scaled = truncateToSigFigs(value / tier.value, 2);
  const magnitude = scaled === 0 ? 0 : Math.floor(Math.log10(scaled));
  const decimals = Math.max(0, 1 - magnitude);
  return `${scaled.toFixed(decimals).replace(/\.0+$/, "")}${tier.suffix}`;
}

function formatTag(name, category) {
  const text = name.length > RAW_TAG_MAX_LENGTH ? name.replace(/_/g, " ").replace(/[()]/g, "\\$&") : name;
  return category === ARTIST_CATEGORY ? `${ARTIST_PREFIX}${text}` : text;
}

function parseLine(line) {
  if (!line.includes('"')) return line.split(",");
  const pattern = /(?:^|,)(?:"((?:[^"]|"")*)"|([^,]*))/g;
  return Array.from(line.matchAll(pattern), (m) => m[1]?.replace(/""/g, '"') ?? m[2]);
}

function createEntry(name, count, category) {
  const lower = name.toLowerCase();
  const search = name.length > RAW_TAG_MAX_LENGTH ? lower.replace(/_/g, " ") : lower;
  return { name, count, category, search, aliases: [], implied: [] };
}

function parseCsv(text) {
  return text
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/)
    .slice(1)
    .map((line) => parseLine(line).map((cell) => cell.trim()));
}

function buildRows(files, aliases, implications) {
  const tags = new Map();
  const groups = files.map((lines, index) => {
    const group = [];
    for (const [name, , count] of lines) {
      if (!name) continue;
      const tag = createEntry(name, Number(count) || 0, CATEGORIES[index][0]);
      tags.set(name, tag);
      group.push(tag);
    }
    return group;
  });

  for (const [name, parentName] of aliases) {
    const parent = tags.get(parentName);
    if (name && parent) parent.aliases.push(createEntry(name, 0, parent.category));
  }

  const dependent = new Set();
  for (const [name, parentName] of implications) {
    const child = tags.get(name);
    const parent = tags.get(parentName);
    if (!child || !parent || child === parent || child.category !== parent.category) continue;
    parent.implied.push(child);
    dependent.add(child);
  }

  const listed = new Set();
  const path = new Set();

  function addRows(rows, tag, type, parent, level) {
    const row = { tag, type, parent, level };
    rows.push(row);
    listed.add(tag);
    path.add(tag);
    for (const alias of tag.aliases) rows.push({ tag: alias, type: "alias", parent: row, level: level + 1 });
    for (const child of tag.implied.sort((a, b) => b.count - a.count)) {
      if (!path.has(child)) addRows(rows, child, "implication", row, level + 1);
    }
    path.delete(tag);
  }

  const rows = groups.map(() => []);
  for (const skipped of [dependent, listed]) {
    groups.forEach((group, index) => {
      for (const tag of group) {
        if (!skipped.has(tag)) addRows(rows[index], tag, "", null, 0);
      }
    });
  }
  return rows;
}

let tagsPromise;

async function loadCsv(id) {
  for (const delay of [...RETRY_DELAYS, null]) {
    try {
      const response = await api.fetchApi(`/ComfyUI-PromptWithTags/csv/${id}`, { cache: "no-cache" });
      if (response.status === 404) return [];
      if (!response.ok) throw new Error(`${id}.csv: ${response.status}`);
      return parseCsv(await response.text());
    } catch (error) {
      console.error("[PromptWithTags]", error);
      if (delay !== null) await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
  tagsPromise = undefined;
  return [];
}

function loadTags() {
  tagsPromise ??= Promise.all([Promise.all(CATEGORIES.map(([id]) => loadCsv(id))), loadCsv("aliases"), loadCsv("implications")]).then(([files, aliases, implications]) => buildRows(files, aliases, implications));
  return tagsPromise;
}

function insertTag(textarea, tag) {
  const { value, selectionStart, selectionEnd, scrollTop } = textarea;
  let before = value.slice(0, selectionStart).replace(/[ \t]+$/, "");
  let after = value.slice(selectionEnd).replace(/^[ \t]+/, "");
  let lead = "";

  if (before.endsWith("\n")) {
    before = before.replace(/([^\s,.:;!?([{])[ \t]*(?=\n\s*$)/, "$1,");
  } else if (before.endsWith(",")) {
    lead = " ";
  } else if (before && !/(?<!\\)[([{]$/.test(before)) {
    lead = ", ";
  }

  const closing = after.match(/^(?:(?::[ \t]*-?[\d.]+)?[ \t]*[)\]}])+/)?.[0] ?? "";
  after = after.slice(closing.length).replace(/^[ \t]*,?[ \t]*/, "");
  const separator = after.startsWith("\n") ? "," : ", ";
  const head = `${before}${lead}${tag}${closing}${separator}`;

  const result = head + after;
  const limit = Math.min(value.length, result.length);
  let start = 0;
  while (start < limit && value[start] === result[start]) start++;
  let end = 0;
  while (end < limit - start && value[value.length - 1 - end] === result[result.length - 1 - end]) end++;

  textarea.focus({ preventScroll: true });
  textarea.setSelectionRange(start, value.length - end);
  document.execCommand("insertText", false, result.slice(start, result.length - end));
  textarea.setSelectionRange(head.length, head.length);
  textarea.scrollTop = after ? scrollTop : textarea.scrollHeight;
}

function highlight({ name, search }, words) {
  const marked = new Array(name.length).fill(false);
  for (const word of words) {
    for (let i = search.indexOf(word); i !== -1; i = search.indexOf(word, i + 1)) {
      marked.fill(true, i, i + word.length);
    }
  }

  const parts = [];
  let start = 0;
  for (let i = 1; i <= name.length; i++) {
    if (i < name.length && marked[i] === marked[start]) continue;
    const text = name.slice(start, i);
    if (marked[start]) {
      const mark = document.createElement("mark");
      mark.textContent = text;
      parts.push(mark);
    } else {
      parts.push(text);
    }
    start = i;
  }
  return parts;
}

function markBranches(rows) {
  const open = [];
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i];
    row.lines = Array.from({ length: row.level }, (_, level) => level)
      .filter((level) => level && open[level])
      .join(" ");
    row.next = Boolean(open[row.level]);
    open.length = row.level;
    open[row.level] = true;
  }
}

function createTag({ tag: entry, type, parent, level, lines, next }, words) {
  const tag = document.createElement("div");
  tag.className = type ? `tag ${type}` : "tag";
  tag.dataset.tag = entry.name;
  tag.dataset.category = entry.category;
  tag.dataset.level = level;
  tag.dataset.lines = lines;
  tag.toggleAttribute("data-next", next);
  const total = entry.count > 0 ? formatCount(entry.count) : "";
  tag.title = [type === "implication" ? "imp" : type, type === "alias" ? `${entry.name} → ${parent.tag.name}` : entry.name, total].filter(Boolean).join(" | ");

  if (words.length) {
    const name = document.createElement("span");
    name.append(...highlight(entry, words));
    tag.append(name);
  } else {
    tag.append(entry.name);
  }

  if (total) {
    const count = document.createElement("span");
    count.className = "count";
    count.textContent = total;
    count.title = entry.count;
    tag.append(count);
  }
  return tag;
}

function filterEntries(entries, words, literal) {
  const shown = new Set();
  for (const entry of entries) {
    if (literal ? !entry.tag.name.toLowerCase().startsWith(literal) : !words.every((word) => entry.tag.search.includes(word))) continue;
    for (let row = entry; row && !shown.has(row); row = row.parent) shown.add(row);
  }
  return entries.filter((entry) => shown.has(entry));
}

function createNodeElement() {
  const root = document.createElement("div");
  root.className = "node";
  root.id = "PromptWithTags";
  root.dataset.captureWheel = "true";
  root.innerHTML = `
    <article class="dataset">
      <div class="search">
        <input type="search" id="searchInput" placeholder="find tag" />
      </div>
      <div class="tags">
        ${CATEGORIES.map(([id, title]) => `<details class="category" data-csv="${id}"><summary>${title}</summary></details>`).join("")}
      </div>
    </article>
    <article class="prompt">
      <textarea type="prompt" id="positiveInput" placeholder="positive"></textarea>
      <textarea type="prompt" id="negativeInput" placeholder="negative"></textarea>
    </article>`;

  const searchInput = root.querySelector("#searchInput");
  const positive = root.querySelector("#positiveInput");
  const negative = root.querySelector("#negativeInput");
  let target = positive;
  const tags = root.querySelector(".tags");
  const categories = Array.from(tags.children, (details) => ({
    details,
    entries: [],
    visible: [],
    words: [],
    rendered: 0,
  }));
  let openState = null;
  let timer = null;

  const observer = new IntersectionObserver((records) => {
    for (const { target, isIntersecting } of records) {
      if (!isIntersecting) continue;
      observer.unobserve(target);
      const category = categories.find((c) => c.details === target.parentElement);
      if (category && target === category.details.lastElementChild) renderChunk(category);
    }
  });

  function clear(category) {
    category.rendered = 0;
    category.details.querySelectorAll(":scope > .tag").forEach((tag) => tag.remove());
  }

  function renderChunk(category) {
    const chunk = category.visible.slice(category.rendered, category.rendered + CHUNK_SIZE);
    if (!chunk.length) return;
    category.details.append(...chunk.map((entry) => createTag(entry, category.words)));
    category.rendered += chunk.length;
    if (category.rendered < category.visible.length) observer.observe(category.details.lastElementChild);
  }

  function update() {
    const query = searchInput.value.toLowerCase();
    const [prefix, , cat, , direct] = query.match(QUERY_PREFIX);
    const scope = cat?.slice(1);
    const rest = query.slice(prefix.length).trim();
    const literal = direct ? rest : null;
    const words = (
      literal === null
        ? rest
            .replace(/\\/g, "")
            .split(/\s+/)
            .flatMap((word) => (/^[^_]_[^_]$/.test(word) ? [word] : word.split("_")))
        : [literal, literal.replace(/_/g, " ")]
    ).filter(Boolean);
    const searching = Boolean(scope) || words.length > 0;
    if (searching) openState ??= categories.map((c) => c.details.open);
    observer.disconnect();

    categories.forEach((category, index) => {
      category.words = words;
      const skipped = scope && category.details.dataset.csv !== scope;
      category.visible = (skipped ? [] : words.length ? filterEntries(category.entries, words, literal) : category.entries).map((row) => ({ ...row }));
      markBranches(category.visible);
      clear(category);
      category.details.style.display = searching && !category.visible.length ? "none" : "";
      if (searching) category.details.open = category.visible.length > 0;
      else if (openState) category.details.open = openState[index];
      if (category.details.open) renderChunk(category);
    });

    if (!searching) openState = null;
  }

  for (const category of categories) {
    category.details.addEventListener("toggle", () => {
      if (!category.details.open) clear(category);
      else if (!category.rendered) renderChunk(category);
    });
  }

  searchInput.addEventListener("input", () => {
    clearTimeout(timer);
    timer = setTimeout(update, 150);
  });

  root.querySelector(".prompt").addEventListener("focusin", (event) => (target = event.target));

  tags.addEventListener("mousedown", (event) => {
    if (event.target.closest(".tag")) event.preventDefault();
  });

  tags.addEventListener("click", (event) => {
    const tag = event.target.closest(".tag");
    if (tag) insertTag(target, formatTag(tag.dataset.tag, tag.dataset.category));
  });

  root.addEventListener("wheel", (event) => {
    if (!event.ctrlKey) event.stopPropagation();
  });

  loadTags().then((data) => {
    categories.forEach((category, index) => (category.entries = data[index]));
    update();
  });

  return { root, positive, negative };
}

function limitSize(node, root) {
  const computeSize = node.computeSize;
  node.computeSize = function (...args) {
    const size = computeSize.apply(this, args);
    size[0] = Math.max(size[0], NODE_MIN_WIDTH);
    return size;
  };

  const onConfigure = node.onConfigure;
  node.onConfigure = function (...args) {
    onConfigure?.apply(this, args);
    const [width, height] = this.computeSize();
    this.setSize([Math.max(this.size[0], width), Math.max(this.size[1], height)]);
  };

  new ResizeObserver(() => {
    const host = root.closest(".lg-node");
    if (!host) return;
    host.dataset.promptWithTags = "";
    host.style.minWidth = `${NODE_MIN_WIDTH}px`;
  }).observe(root);
}

app.registerExtension({
  name: "PromptWithTags",
  getCustomWidgets() {
    return {
      PROMPT_WITH_TAGS(node, inputName) {
        const { root, positive, negative } = createNodeElement();
        const widget = node.addDOMWidget(inputName, "PROMPT_WITH_TAGS", root, {
          getValue: () => ({ positive: positive.value, negative: negative.value }),
          setValue: (value) => {
            const data = typeof value === "string" ? { positive: value } : value;
            positive.value = data?.positive ?? "";
            negative.value = data?.negative ?? "";
          },
          getMinHeight: () => WIDGET_MIN_HEIGHT,
          socketless: true,
        });
        limitSize(node, root);
        node.bgcolor = NODE_COLOR;
        return { widget, minWidth: 600, minHeight: 400 };
      },
    };
  },
});
