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
const markdown = resolve(dir, "ChatMarkdown.tsx");
code = readFileSync(markdown, "utf8");
if (!code.includes("t3-slack-open-message")) {
  const anchor = "            if (isSameDocumentLink && href) {";
  insert(
    anchor,
    `            if (href && href.includes(".slack.com/archives/") && !event.defaultPrevented && event.button===0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
              const request=new CustomEvent("t3-slack-open-message",{cancelable:true,detail:{href,fallback:()=>void openExternalLink(href)}});
              if(!event.currentTarget.ownerDocument.defaultView?.dispatchEvent(request) && request.defaultPrevented){
                event.preventDefault();
                event.stopPropagation();
                return;
              }
            }
` + anchor,
  );
  writeFileSync(markdown, code);
}
const layout = resolve(dir, "AppSidebarLayout.tsx");
code = readFileSync(layout, "utf8");
if (!code.includes('from "./SlackInbox.js"')) {
  insert(
    "        {children}\n        <BackgroundThreadAnnouncer",
    "        <SlackContent>{children}</SlackContent>\n        <BackgroundThreadAnnouncer",
  );
  code = 'import {SlackContent} from "./SlackInbox.js";\n' + code;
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
  'import type {ReactNode} from "react"; export function SlackForward(props:{text:string}):ReactNode; export function useSlackLinkSettings():{linear:boolean;setLinear:(enabled:boolean)=>void;external:boolean;setExternal:((enabled:boolean)=>void)|undefined;connected:boolean;enabled:boolean;setEnabled:((enabled:boolean)=>void)|undefined}; export function useSlackPalette(query:string):Array<{id:string;title:string;description:string;keepOpen?:boolean;run:()=>Promise<void>}>; export function SlackSearch(props:{query:string;clear:()=>void}):ReactNode; export function SlackContent(props:{children:ReactNode}):ReactNode; export function appendSlackPrompt(previous:string,forward:string):string; export function SlackProvider(props:{children:ReactNode;pickSession:(prompt:string,leave:()=>void)=>void}):ReactNode; export function useSlackSnoozedCount():number; export function SlackList(props:{sleepingExpanded:boolean;items:ReactNode[];expanded:boolean}):ReactNode;',
);
writeFileSync(file, sidebar);
writeFileSync(
  layout,
  code
    .replace("<SlackProvider><SidebarProvider", "<SidebarProvider")
    .replace("</SidebarProvider></SlackProvider>", "</SidebarProvider>")
    .replace("import {SlackProvider, SlackContent}", "import {SlackContent}"),
);
const palette = resolve(dir, "CommandPalette.tsx");
code = readFileSync(palette, "utf8");
if (!code.includes("useSlackPalette(")) {
  insert(
    "<ComposerHandleContext value={composerHandleRef}>",
    "<SlackProvider><ComposerHandleContext value={composerHandleRef}>",
  );
  insert("</ComposerHandleContext>", "</ComposerHandleContext></SlackProvider>");
  insert(
    "  const resultRows = buildCommandPaletteRows(displayedGroups);",
    `  const slackResults = useSlackPalette(!isBrowsing && !newProjectFlow && !addProjectCloneFlow && !workspaceFolder && !isLinkedThreadSearch ? threadSearchQuery : "");
 if(slackResults.length){
 const slackGroup={value:"slack-threads",label:"Slack",items:slackResults.map(item=>({
 kind:"action" as const,value:"slack:"+item.id,title:item.title,description:item.description,descriptionBelow:true,searchTerms:[],icon:<MessageSquareIcon className={ITEM_ICON_CLASS}/>,keepOpen:item.keepOpen??false,run:item.run
 }))};
 displayedGroups = [...displayedGroups,slackGroup];
 }
 const resultRows = buildCommandPaletteRows(displayedGroups);`,
  );
  writeFileSync(palette, 'import {SlackProvider,useSlackPalette} from "./SlackInbox.js";\n' + code);
}

code = readFileSync(palette, "utf8");
if (!code.includes("SlackTransferContext")) {
  const command = "export function CommandPalette({ children }: { children: ReactNode }) {";
  insert(
    command,
    `type SlackTransfer={prompt:string;leave:()=>void;session:number};
 const SlackTransferContext=createSlackContext<SlackTransfer|null>(null);
 ` + command,
  );
  const state = "  const state = useCommandPaletteStore();";
  insert(
    state,
    state +
      `
 const [transfer,setTransfer]=useState<SlackTransfer|null>(null);
 if(transfer && (!state.open || state.session!==transfer.session))setTransfer(null);
 function pickSession(prompt:string,leave:()=>void){
   dispatchCommandPalette({_tag:"SetOpen",open:true});
   setTransfer({session:useCommandPaletteStore.getState().session,prompt,leave});
 }`,
  );
  insert(
    "<SlackProvider><ComposerHandleContext",
    "<SlackProvider pickSession={pickSession}><SlackTransferContext.Provider value={transfer}><ComposerHandleContext",
  );
  insert(
    "</ComposerHandleContext></SlackProvider>",
    "</ComposerHandleContext></SlackTransferContext.Provider></SlackProvider>",
  );
  const dialog = "function OpenCommandPaletteDialog(props: {";
  const start = code.indexOf(dialog);
  if (start < 0) throw Error("Missing palette dialog");
  const at = code.indexOf("  const gt = useGT();", start);
  if (at < 0) throw Error("Missing palette dialog body");
  code =
    code.slice(0, at) +
    "  const transfer=useSlackContext(SlackTransferContext);\n" +
    code.slice(at);
  insert(
    "const isBrowsing = browsePath.isBrowsing;",
    "const isBrowsing = !transfer && browsePath.isBrowsing;",
  );
  insert(
    "const slackResults = useSlackPalette(!isBrowsing",
    "const slackResults = useSlackPalette(!transfer && !isBrowsing",
  );
  insert(
    "const inputPlaceholder =",
    'const inputPlaceholder = transfer ? "Choose a T3 Code session or project…" :',
  );
  insert(
    "scratchWorkspaceRootFor, startScratchThread } = useScratchProject();",
    "scratchWorkspaceRootFor, startScratchThread, openScratchProject } = useScratchProject();",
  );
  const rows = " const resultRows = buildCommandPaletteRows(displayedGroups);";
  insert(
    rows,
    ` if(transfer){
  function append(target:ComposerThreadTarget){
    const drafts=useComposerDraftStore.getState();
    const previous=drafts.getComposerDraft(target)?.prompt??"";
    drafts.setPrompt(target,appendSlackPrompt(previous,transfer!.prompt));
  }
  const projects=projectThreadItems.map(item=>({
    ...item,
    title:"New thread in "+item.title,
    run:async()=>{
      const project=item.value===NEW_THREAD_NO_PROJECT_VALUE && scratchTargetEnvironmentId
        ?await openScratchProject(scratchTargetEnvironmentId)
        :pickerProjects.find(p=>"new-thread-in:"+p.environmentId+":"+p.id===item.value);
      if(!project)throw Error("Could not open this project");
      transfer.leave();
      const opened=await handleNewThread(scopeProjectRef(project.environmentId,project.id));
      if(!opened)throw Error("Could not open a new thread");
      append(opened.draftId);
    }
  }));
  const destination=(item:CommandPaletteActionItem)=>({...item,run:async()=>{
    if(!item.threadRef)throw Error("Thread unavailable");
    append(item.threadRef);
    transfer.leave();
    await item.run();
  }});
  const threads=allThreadItems.map(destination).sort((a,b)=>(b.threadSearch?threadRecentUse(b.threadSearch):0)-(a.threadSearch?threadRecentUse(a.threadSearch):0));
  displayedGroups=filterCommandPaletteGroups({
    activeGroups:[{value:"new-thread-in",label:"New thread in…",items:projects},{value:"threads-search",label:"Threads",items:threads}],
    query:deferredQuery,isInSubmenu:false,projectSearchItems:[],threadSearchItems:[],
    threadMessageItems:threadMessageItems.map(destination),leadingMessageValue,now:searchNow
  },messages);
 }
` + rows,
  );
  writeFileSync(
    palette,
    'import {createContext as createSlackContext,useContext as useSlackContext} from "react";\nimport type {ComposerThreadTarget} from "../composerDraftStore";\nimport {appendSlackPrompt} from "./SlackInbox.js";\n' +
      code,
  );
}

const previewPanel = resolve(dir, "files/FilePreviewPanel.tsx");
code = readFileSync(previewPanel, "utf8");
if (!code.includes("overscrollSize: 1600,")) {
  insert("overscrollSize: 600,", "overscrollSize: 1600,");
  insert("intersectionObserverMargin: 1200,", "intersectionObserverMargin: 2400,");
  writeFileSync(previewPanel, code);
}

const composer = resolve(dir, "ComposerPromptEditorTiptap.tsx");
code = readFileSync(composer, "utf8");
if (!code.includes("slackAvatars?")) {
  insert(
    "export interface ComposerPromptEditorProps {",
    `export interface ComposerPromptEditorProps {
 slackAvatars?: readonly { replace?:boolean; start:number; label:string; key:string; render:()=>HTMLElement }[];`,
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
          if (avatar.replace && state.selection.from > from && state.selection.from < to) continue;
          decorations.push(Decoration.widget(from, avatar.render, {key:avatar.key,side:-1,ignoreSelection:true}));
          decorations.push(Decoration.inline(from,to,avatar.replace ? {class:"sl-emoji-source"} : {class:"sl-bound-mention"}));
        }
        return DecorationSet.create(state.doc, decorations);
      }
    });
  }, [editor, props.slackAvatars, value]);
  const readSnapshot = () => {`,
  );
  writeFileSync(composer, code);
}

if (!code.includes("const SlackMentionContext =")) {
  const mentionView = "function ComposerMentionNodeView({ node }: NodeViewProps) {";
  insert(
    mentionView,
    `export const SlackMentionContext = createContext(false);

function ComposerMentionNodeView(props: NodeViewProps) {
  const slack = use(SlackMentionContext);
  if (!slack) return <FileMentionNodeView {...props} />;
  return (
    <NodeViewWrapper as="span" className={CHIP_NODE_SELECTION_CLASS_NAME}>
      <span className="sl-bound-mention" contentEditable={false}>{props.node.attrs.path}</span>
    </NodeViewWrapper>
  );
}

function FileMentionNodeView({ node }: NodeViewProps) {`,
  );
  writeFileSync(composer, code);
}

writeFileSync(resolve(dir, "SlackDirection.ts"), readFileSync("SlackDirection.ts"));
if (!code.includes('from "./SlackDirection"')) {
  insert(
    "const RICH_TEXT_EXTENSIONS = createComposerExtensions(true);",
    `const RICH_TEXT_EXTENSIONS = createComposerExtensions(true);
const SLACK_EXTENSIONS = RICH_TEXT_EXTENSIONS.map(extension => extension === ComposerTextDirectionExtension ? SlackDirection : extension);`,
  );
  insert(
    "extensions: richText ? RICH_TEXT_EXTENSIONS",
    "extensions: props.slackAvatars ? SLACK_EXTENSIONS : richText ? RICH_TEXT_EXTENSIONS",
  );
  insert(
    'caretLineDirection(view.state) === "rtl"',
    '(props.slackAvatars ? slackCaret(view.state) : caretLineDirection(view.state)) === "rtl"',
  );
  insert('class:"sl-bound-mention"', 'class:"sl-bound-mention",dir:"auto"');
  writeFileSync(composer, 'import {SlackDirection, slackCaret} from "./SlackDirection";\n' + code);
}

const search = resolve(dir, "settings/settingsSearch.ts");
code = readFileSync(search, "utf8");
const linkSettings = [
  {
    id: "linear-issue-links",
    title: "Open Linear tickets in Issues",
    description: "Open linked Linear tickets in T3 Code from chat and Slack messages.",
    terms: "Linear issues tickets links external Slack",
    value: "linear",
    setter: "setLinear",
    standalone: true,
  },
  {
    id: "slack-timestamp-links",
    title: "Slack timestamp links",
    description: "Open messages in the Slack app when you click a timestamp.",
    terms: "open Slack messages timestamp links desktop app",
    value: "enabled",
    setter: "setEnabled",
  },
  {
    id: "slack-thread-links",
    title: "Open Slack thread links in Slack",
    description: "By default, Slack message links open in T3. Turn this on to open them in Slack.",
    terms: "Slack message links threads permalinks forwarded desktop app",
    value: "external",
    setter: "setExternal",
  },
];
for (const item of linkSettings) {
  if (code.includes(`id: "${item.id}"`)) continue;
  const anchor = '    id: "time-format",';
  insert(
    anchor,
    `    id: "${item.id}",
    title: msg("${item.title}"),
    to: "/settings/general",
    searchTerms: [msg("${item.terms}")],
  },
  {
${anchor}`,
  );
}
writeFileSync(search, code);
const panels = resolve(dir, "settings/SettingsPanels.tsx");
code = readFileSync(panels, "utf8").replaceAll("useSlackTimestampLinks", "useSlackLinkSettings");
if (!code.includes("useSlackLinkSettings(")) {
  const general = "export function GeneralSettingsPanel() {";
  insert(general, general + "\n  const slackLinks=useSlackLinkSettings();");
  code = 'import {useSlackLinkSettings} from "../SlackInbox.js";\n' + code;
}
for (const item of linkSettings) {
  if (code.includes(`setting("${item.id}")`)) continue;
  const time = '        <SettingsRow\n          {...setting("time-format")}';
  insert(
    time,
    `        <SettingsRow
          {...setting("${item.id}")}
          devicePreference
          description={${item.standalone ? "true" : "slackLinks.connected"} ? "${item.description}" : "Connect Slack to configure links."}
          control={<Switch aria-label="${item.title}" disabled={${item.standalone ? "false" : "!slackLinks.connected"}} checked={slackLinks.${item.value}} onCheckedChange={slackLinks.${item.setter}} />}
        />
${time}`,
  );
}
writeFileSync(panels, code);

for (const name of ["TimelineUserMessageRow", "TimelineAssistantRows"]) {
  const path = resolve(dir, "chat/" + name + ".tsx");
  code = readFileSync(path, "utf8");
  if (code.includes("<SlackForward ")) continue;
  if (name === "TimelineUserMessageRow") {
    const short = '<MessageCopyButton text={text} variant="ghost" />';
    insert(short, "<SlackForward text={text} />\n              " + short);
    const full = "        {copyText && (";
    insert(
      full,
      "        {copyText && <SlackForward text={contextClipboardFragment ? copyText : plainText} />}\n" +
        full,
    );
  } else {
    const meta = "      <AssistantCopyButton";
    insert(
      meta,
      "      {!message.streaming && message.text?.trim() && <SlackForward text={message.text} />}\n" +
        meta,
    );
    const body = "        {row.showAssistantMeta ? (";
    insert(
      body,
      "        {!row.showAssistantMeta && !row.assistantMetaBelow && !row.message.streaming && row.message.text?.trim() && <SlackForward text={row.message.text} />}\n" +
        body,
    );
  }
  writeFileSync(path, 'import {SlackForward} from "../SlackInbox.js";\n' + code);
}
