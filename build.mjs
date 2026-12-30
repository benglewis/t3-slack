import { build } from "esbuild";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { execFileSync } from "node:child_process";
const cwd = resolve(process.argv[2] || ".t3code");
if (
  execFileSync("git", ["rev-parse", "HEAD"], { cwd, encoding: "utf8" }).trim() !==
  "54edf6af83e72fefa86c2977afdd762b9075101c"
)
  throw Error("Expected T3 Code v0.1.18");
const dir = resolve(cwd, "apps/web/src/components");
const file = resolve(dir, "Sidebar.tsx");
let code = readFileSync(file, "utf8");
function insert(anchor, value) {
  if (code.split(anchor).length !== 2) throw Error("Unexpected sidebar structure: " + anchor);
  code = code.replace(anchor, value);
}
if (!code.includes('from "./SlackInbox.js"')) {
  insert("<SidebarContent", "<SlackProvider><SidebarContent");
  insert("</SidebarContent>", "</SidebarContent></SlackProvider>");
  insert(
    "{(() => {\n                    const draggedOutline",
    '<SlackPane pane="regular" />{(() => {\n                    const draggedOutline',
  );
  insert(
    "{settledShelfExpanded && hiddenSettledCount",
    '{settledShelfExpanded && <SlackPane pane="settled" />}{settledShelfExpanded && hiddenSettledCount',
  );
  code =
    'import {SlackProvider, SlackPane} from "./SlackInbox.js";\nimport "./SlackInbox.css";\n' +
    code;
}
await build({
  entryPoints: ["src/Sidebar.tsx"],
  outfile: resolve(dir, "SlackInbox.js"),
  bundle: true,
  format: "esm",
  external: ["react", "react-dom"],
  jsx: "automatic",
  minify: true,
});
writeFileSync(
  resolve(dir, "SlackInbox.d.ts"),
  'import type {ReactNode} from "react"; export function SlackProvider(props:{children:ReactNode}):ReactNode; export function SlackPane(props:{pane:"regular"|"settled"}):ReactNode;',
);
writeFileSync(file, code);
