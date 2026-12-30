import { build, transform } from "esbuild";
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
  code =
    'import {SlackList,SlackSearch} from "./SlackInbox.js";\nimport "./SlackInbox.css";\n' + code;
}
code = code
  .replace(/<SlackProvider>\s*<SidebarContent/, "<SidebarContent")
  .replace(/<\/SidebarContent>\s*<\/SlackProvider>/, "</SidebarContent>")
  .replace(
    /import \{[^}]*\} from "\.\/SlackInbox.js";/,
    'import {SlackList,SlackSearch} from "./SlackInbox.js";',
  )
  .replace('<SlackPane pane="regular" />', "")
  .replace('{settledShelfExpanded && <SlackPane pane="settled" />}', "");
if (!code.includes("<SlackSearch ")) {
  insert(
    "{isSearchingThreads ? (",
    "{isSearchingThreads && <SlackSearch key={threadSearchQuery} query={threadSearchQuery} clear={clearThreadSearch}/>}{isSearchingThreads ? (",
  );
  code = code.replace("No threads found", "No agent threads found");
}
if (!code.includes("<SlackList ")) {
  const end = code.lastIndexOf("return items;");
  if (end < code.indexOf("const renderThreadRow =")) throw Error("Missing sidebar rows");
  code =
    code.slice(0, end) +
    "return <SlackList items={items} expanded={settledShelfExpanded}/>;" +
    code.slice(end + 13);
}
const rowFile = resolve(dir, "sidebar/SidebarThreadRow.tsx");
const rowSource = readFileSync(rowFile, "utf8");
if (!rowSource.includes("export function SnoozeMenuButton("))
  writeFileSync(
    rowFile,
    rowSource.replace("function SnoozeMenuButton(", "export function SnoozeMenuButton("),
  );
code = code.replace(
  "import {SlackList,SlackSearch}",
  "import {SlackList,SlackSearch,useSlackSnoozedCount}",
);
const countDeclaration = "const slackSleeping = useSlackSnoozedCount();";
code = code.replace(countDeclaration + "\n  ", "");
const sidebarAnchor = "const timestampFormat = useClientSettings((s) => s.timestampFormat);";
insert(sidebarAnchor, countDeclaration + "\n  " + sidebarAnchor);
if (!code.includes("snoozedThreads.length + slackSleeping")) {
  code = code
    .replaceAll("snoozedThreads.length", "(snoozedThreads.length + slackSleeping)")
    .replace("<SlackList items=", "<SlackList sleepingExpanded={snoozedShelfExpanded} items=");
}
// esbuild only substitutes free identifiers. Catch scope mistakes in the patched host component.
const checked = await transform(code, {
  loader: "tsx",
  define: { slackSleeping: "__UNBOUND_SLACK_COUNT__" },
});
if (checked.code.includes("__UNBOUND_SLACK_COUNT__"))
  throw Error("Unbound Slack snooze count in Sidebar");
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
  'import type {ReactNode} from "react"; export function SlackSearch(props:{query:string;clear:()=>void}):ReactNode; export function SlackContent(props:{children:ReactNode}):ReactNode; export function SlackProvider(props:{children:ReactNode}):ReactNode; export function useSlackSnoozedCount():number; export function SlackList(props:{sleepingExpanded:boolean;items:ReactNode[];expanded:boolean}):ReactNode;',
);
writeFileSync(file, sidebar);
writeFileSync(layout, code);

const composer = resolve(dir, "ComposerPromptEditorTiptap.tsx");
code = readFileSync(composer, "utf8");
if (!code.includes("slackAvatars?")) {
  insert(
    "export interface ComposerPromptEditorProps {",
    `export interface ComposerPromptEditorProps {
 slackAvatars?: readonly { start:number; label:string; key:string; render:()=>HTMLElement }[];`,
  );
  insert(
    "  const readSnapshot = () => {",
    `  useLayoutEffect(() => {
    if (!editor?.isInitialized || !props.slackAvatars) return;
    const avatars = props.slackAvatars;
    editor.view.setProps({
      decorations(state) {
        if (!avatars.length) return null;
        const map = serializeEditorDoc(state.doc);
        const decorations: Decoration[] = [];
        for (const avatar of avatars) {
          const offset = serializedMarkdownOffset(value, map.value, avatar.start);
          if (!map.value.startsWith(avatar.label, offset)) continue;
          const from = flatToPm(map, markdownToFlat(map, offset));
          const to = flatToPm(map, markdownToFlat(map, offset + avatar.label.length));
          decorations.push(Decoration.widget(from, avatar.render, {key:avatar.key,side:-1,ignoreSelection:true}));
          decorations.push(Decoration.inline(from,to,{class:"sl-bound-mention"}));
        }
        return DecorationSet.create(state.doc, decorations);
      }
    });
  }, [editor, props.slackAvatars, value]);
  const readSnapshot = () => {`,
  );
  writeFileSync(composer, code);
}
