// A files application for the browser tests of the files-menu model: a store of files that a page lists, each with a menu of
// options, one of which renames the file in a dialog. It is served over HTTP, so that what a rename did is what the store
// holds, and an environment can verify it from there. What the page does is chosen per request, so that one application
// can be broken and fixed between preparing a document and performing it.
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { TestContext } from "node:test";

export type FileRecord = Readonly<{ id: string; name: string }>;

/** How the files are laid out: the roles of what is shown are the same, and the order and the number of its controls are not. */
export type Layout = "table" | "cards";

/** What the application does, besides what it is meant to do. */
export type Behaviour = Readonly<{
  layout?: Layout;
  /** Whether the arrow keys move between the items of a menu. */
  arrows?: "works" | "ignored";
  /** What Escape does in the dialog: closes it, does nothing, or closes it without the page saying so. */
  escape?: "works" | "ignored" | "unadvertised";
  /** Where the dialog returns to when it closes: the menu it was opened from, the menu of the other file, or both menus with focus in the other. */
  returnsTo?: "source" | "other" | "focus-elsewhere";
  /** What the menu of each file offers as Rename: one item, none, or two. */
  rename?: "present" | "missing" | "twice";
  /** The files whose menu is already open when the page is shown, with the menu of any other closed. */
  open?: readonly string[];
  /** Files that the page lists twice under the same identity, or not at all. */
  listing?: "every-file" | "without-notes" | "notes-twice";
  /** Whether a rename that the page was told of is kept. */
  store?: "keeps" | "forgets";
}>;

const seed: readonly FileRecord[] = [{ id: "report", name: "report.txt" }, { id: "notes", name: "notes.txt" }];

/** The items of a menu: the first holds focus when it opens, and the Rename item declares the entry of the dialog that it selects. */
const items = ({ rename = "present" }: Behaviour): string => ["Open", "Share", ...(rename === "missing" ? [] : rename === "twice" ? ["Rename", "Rename"] : ["Rename"]), "Delete"]
  .map((item, index) => `<button role="menuitem" tabindex="${index ? -1 : 0}"${item === "Rename" ? ' data-entry="rename"' : ""}>${item}</button>`).join("");

/** One file as the page lists it: a member that is found by its persistent identity, and named by its name. */
function row(file: FileRecord, behaviour: Behaviour): string {
  const { layout = "table", open = [] } = behaviour;
  const menu = `<div role="menu" aria-label="Options"${open.includes(file.id) ? "" : " hidden"}>${items(behaviour)}</div>`;
  const actions = `<button aria-label="File actions" aria-haspopup="menu">…</button>`;
  if (layout === "cards") return `  <article role="listitem" aria-label="${file.name}" data-file-id="${file.id}" tabindex="0" class="card">${actions}<h3>${file.name}</h3><button>Preview</button>${menu}</article>`;
  return `  <tr role="listitem" aria-label="${file.name}" data-file-id="${file.id}" tabindex="0"><td>${file.name}</td><td><a href="#${file.id}">Details</a>${actions}${menu}</td></tr>`;
}

/** The page: the files, and a dialog that the Rename item of the menu of any of them opens. */
export function page(files: readonly FileRecord[], behaviour: Behaviour = {}): string {
  const { layout = "table", escape = "works", returnsTo = "source", listing = "every-file" } = behaviour;
  const shown = listing === "without-notes" ? files.filter(({ id }) => id !== "notes") : listing === "notes-twice" ? [...files, ...files.filter(({ id }) => id === "notes")] : files;
  const rows = shown.map((file) => row(file, behaviour)).join("\n");
  // The middle of a file is its name, which no control is at: a pointer that points at the file does not press one.
  return `<title>Files</title>
<style>
  [data-file-id] { height: 40px; width: 480px; box-sizing: border-box }
  article[data-file-id] { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; height: auto; min-height: 40px }
  article h3 { flex: 1; margin: 0 }
  article [role=menu] { flex-basis: 100% }
  td:first-child { width: 70% }
</style>
${layout === "cards" ? `<div role="list" aria-label="Files">\n${rows}\n</div>` : `<table role="list" aria-label="Files"><tbody>\n${rows}\n</tbody></table>`}
<div role="dialog" aria-modal="true" aria-label="Rename file" id="dialog" hidden><input aria-label="Name"><button id="save">Save</button><button id="cancel"${escape === "unadvertised" ? "" : ' aria-keyshortcuts="Escape"'}>Cancel</button></div>
<script>
  const rows = [...document.querySelectorAll("[data-file-id]")].filter((row) => row.querySelector("[role=menu]")), menuOf = (row) => row.querySelector("[role=menu]");
  const renameOf = (row) => [...menuOf(row).children].find((item) => item.textContent === "Rename");
  const input = dialog.querySelector("input");
  let source;
  const show = (row, item) => { menuOf(row).hidden = false; item?.focus(); };
  const choose = (row) => {
    source = row; menuOf(row).hidden = true; dialog.hidden = false;
    input.value = row.getAttribute("aria-label"); input.focus(); input.select();
  };
  const close = () => {
    dialog.hidden = true;
    const other = rows.find((row) => row !== source);
    if (${returnsTo === "other"}) return show(other, renameOf(other));
    show(source, renameOf(source));
    if (${returnsTo === "focus-elsewhere"}) show(other, renameOf(other));
  };
  for (const row of rows) {
    const items = [...menuOf(row).children];
    row.querySelector("[aria-haspopup]").addEventListener("click", () => show(row, items[0]));
    renameOf(row)?.addEventListener("click", () => choose(row));
    items.forEach((item) => item.addEventListener("keydown", (event) => {
      const next = items[items.indexOf(item) + 1];
      if (event.key === "ArrowDown" && next && ${(behaviour.arrows ?? "works") === "works"}) next.focus();
    }));
  }
  // The store is told before the dialog closes, and the dialog closes in the same task as the click, as the page that is checked for where it returns to.
  save.addEventListener("click", () => {
    const request = new XMLHttpRequest();
    request.open("POST", "/api/files/" + source.dataset.fileId, false);
    request.send(JSON.stringify({ name: input.value }));
    source.setAttribute("aria-label", input.value);
    close();
  });
  cancel.addEventListener("click", close);
  ${escape === "works" ? 'dialog.addEventListener("keydown", (event) => { if (event.key === "Escape") close(); });' : ""}
</script>`;
}

export type FilesApp = Readonly<{
  /** Where the page is. */
  url: string;
  /** Another behaviour from the next request on. */
  behave(behaviour: Behaviour): void;
  /** The files as the store holds them. */
  files(): readonly FileRecord[];
  /** Every file as it was seeded. */
  reset(): void;
}>;

const body = (request: IncomingMessage): Promise<string> => new Promise((resolve) => {
  let text = "";
  request.setEncoding("utf8").on("data", (chunk: string) => { text += chunk; }).on("end", () => resolve(text));
});

/** Serves the application until the test is over. */
export async function serveFiles(t: TestContext, initial: Behaviour = {}): Promise<FilesApp> {
  let behaviour = initial, files = [...seed];
  const server: Server = createServer(async (request, response) => {
    const { pathname } = new URL(request.url ?? "/", "http://localhost");
    if (pathname === "/api/files" && request.method === "GET") return void response.setHeader("content-type", "application/json").end(JSON.stringify(files));
    const [, , , id] = pathname.split("/");
    if (pathname.startsWith("/api/files/") && request.method === "POST") {
      const { name } = JSON.parse(await body(request)) as { name: string };
      if (behaviour.store !== "forgets") files = files.map((file) => file.id === id ? { id, name } : file);
      return void response.end("{}");
    }
    // The page names no type: it begins with a tag that a browser reads a document by.
    response.end(page(files, behaviour));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`,
    behave: (next) => { behaviour = next; },
    files: () => files,
    reset: () => { files = [...seed]; }
  };
}

/**
 * An environment that verifies the rename Effect from the store, and changes nothing: each time it is asked, one more
 * file than before carries the name that was entered, and every file still has the identity it was seeded with.
 */
export const filesEnvironment = (): string => `
export const journeyMeshPlugin = {
  kind: "environment", parse: (options) => options, structureInputs: () => ({}), verifiedEffects: ({ effects }) => effects,
  create: ({ url, renamed, identities }) => {
    let verified = 0;
    return {
      async setup() { verified = 0; },
      async teardown() {},
      async verifyEffect({ effect }) {
        const files = await (await fetch(new URL("/api/files", url))).json();
        const names = files.filter((file) => file.name === renamed).length;
        if (names !== ++verified) throw new Error(\`Effect \${effect.id}: \${names} files are named \${renamed}, and \${verified} were to be\`);
        if (JSON.stringify(files.map((file) => file.id).sort()) !== JSON.stringify(identities)) throw new Error(\`Effect \${effect.id}: the files are no longer the ones that were seeded\`);
      }
    };
  }
};`;

/** A web client that opens the application for every entry, and supplies the name that is entered. */
export const filesClient = (platformWeb: string): string => `
import { webClientContract } from ${JSON.stringify(platformWeb)};
export const journeyMeshPlugin = {
  kind: "client", clientContract: webClientContract, parse: (options) => options, structureInputs: () => ({}),
  create: ({ url, renamed }) => ({ name: "files", resolveEntry: () => ({ kind: "url", url }), resolveTransitionValue: ({ transition }) => transition.id === "urn:t:enter-name" ? renamed : undefined })
};`;
