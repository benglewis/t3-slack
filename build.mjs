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
  insert(
    "{(() => {\n                    const draggedOutline",
    '<SlackPane pane="regular" />{(() => {\n                    const draggedOutline',
  );
  insert(
    "{settledShelfExpanded && hiddenSettledCount",
    '{settledShelfExpanded && <SlackPane pane="settled" />}{settledShelfExpanded && hiddenSettledCount',
  );
  code = 'import {SlackPane} from "./SlackInbox.js";\nimport "./SlackInbox.css";\n' + code;
}
code = code
  .replace(/<SlackProvider>\s*<SidebarContent/, "<SidebarContent")
  .replace(/<\/SidebarContent>\s*<\/SlackProvider>/, "</SidebarContent>")
  .replace("SlackProvider, SlackPane", "SlackPane");
const sidebar = code;
const layout = resolve(dir, "AppSidebarLayout.tsx");
code = readFileSync(layout, "utf8");
if (!code.includes('from "./SlackInbox.js"')) {
  insert("<SidebarProvider", "<SlackProvider><SidebarProvider");
  insert("</SidebarProvider>", "</SidebarProvider></SlackProvider>");
  insert(
    "        {children}\n        <BackgroundThreadAnnouncer",
    "        <SlackContent>{children}</SlackContent>\n        <BackgroundThreadAnnouncer",
  );
  code = 'import {SlackProvider, SlackContent} from "./SlackInbox.js";\n' + code;
}
await build({
  entryPoints: ["Native.tsx"],
  outfile: resolve(dir, "SlackNative.js"),
  jsx: "automatic",
  format: "esm",
});
await build({
  entryPoints: ["src/Sidebar.tsx"],
  outfile: resolve(dir, "SlackInbox.js"),
  bundle: true,
  format: "esm",
  external: ["react", "react-dom", "./SlackNative"],
  jsx: "automatic",
  minify: true,
});
writeFileSync(
  resolve(dir, "SlackInbox.d.ts"),
  'import type {ReactNode} from "react"; export function SlackContent(props:{children:ReactNode}):ReactNode; export function SlackProvider(props:{children:ReactNode}):ReactNode; export function SlackPane(props:{pane:"regular"|"settled"}):ReactNode;',
);
writeFileSync(file, sidebar);
writeFileSync(layout, code);
