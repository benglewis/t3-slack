import { useState, useEffect, useEffectEvent, useLayoutEffect } from "react";
import { useRouter, useLocation } from "@tanstack/react-router";
import { LegendList } from "@legendapp/list/react";
import {
  RotateCw,
  Bell,
  BellOff,
  ArrowUp,
  AtSign,
  Bold,
  CalendarClock,
  Check,
  Code,
  Forward,
  Italic,
  Link,
  Undo2,
  Mail,
  MailOpen,
  MessageSquareReply,
  Pilcrow,
  TextQuote,
  Paperclip,
  Pencil,
  Trash2,
  UserPlus,
  Plug,
  PlugZap,
  Smile,
  SmilePlus,
  Star,
  Strikethrough,
  X,
  ChevronsDown,
  Search,
  SearchCheck,
  History as HistoryIcon,
} from "lucide-react";
import { Popover, PopoverTrigger, PopoverPopup } from "./ui/popover";
import { Button } from "./ui/button";
import { SharedTooltipTrigger } from "./ui/shared-tooltip";
import { ComposerPromptEditorTiptap, SlackMentionContext } from "./ComposerPromptEditorTiptap";
import { EMPTY_COMPOSER_CONTEXT_RECORDS } from "./composerContextPresentation";
export { SidebarInset } from "./ui/sidebar";
export { MessageAuthorHeading, TimelineRowTimestamp } from "./chat/TimelineRowParts";

const icons = {
  "Find in conversation": Search,
  "Search Slack": SearchCheck,
  "Load more results": SearchCheck,
  "Forward to Slack": Forward,
  "Mute in T3": Bell,
  "Unmute in T3": BellOff,
  "Load older messages": HistoryIcon,
  Send: ArrowUp,
  "Retry send": RotateCw,
  "Dismiss message": X,
  Mention: AtSign,
  "Paragraph styles": Pilcrow,
  "Block quote": TextQuote,
  Bold,
  Schedule: CalendarClock,
  Save: Check,
  "Attach files": Paperclip,
  "Remove attachment": X,
  "Close preview": X,
  "Settle thread": Check,
  "Un-settle thread": Undo2,
  Code,
  Forward,
  Italic,
  Link,
  "Mark unread": Mail,
  "Mark read": MailOpen,
  "Earlier unread message": MailOpen,
  "Reply in thread": MessageSquareReply,
  Edit: Pencil,
  Delete: Trash2,
  "Add people": UserPlus,
  Connect: Plug,
  "Disconnect Slack": PlugZap,
  Emoji: Smile,
  React: SmilePlus,
  "Toggle VIP": Star,
  Strike: Strikethrough,
  Cancel: X,
  Unsnooze: X,
  "Show more Slack conversations": ChevronsDown,
};
export function Action({ label, ...props }) {
  const Icon = icons[label];
  return (
    <SharedTooltipTrigger
      label={label}
      render={
        <Button
          type="button"
          size="icon-sm"
          variant={label === "Send" ? "default" : "ghost"}
          aria-label={label}
          data-sl-dismiss={Icon === X ? "" : undefined}
          {...props}
        />
      }
    >
      <Icon fill={Icon === Star && props["aria-pressed"] ? "currentColor" : "none"} />
    </SharedTooltipTrigger>
  );
}
export function useNavigation(account) {
  const router = useRouter();
  const location = useLocation();
  const entry = location.state.slackThread;
  const current = entry?.account === account ? entry : undefined;
  function select(id, ts) {
    if (!id) {
      if (current)
        router.history.replace(location.href, { ...location.state, slackThread: undefined });
      return;
    }
    if (current?.id === id && current?.ts === ts) return;
    router.history.push(location.href, { slackThread: { account, id, ts } });
  }
  return { selected: current?.id ?? "", match: current, select };
}
export function History({ listRef, messages, unread, renderRow, match }) {
  const [initial] = useState(() => messages.findIndex((m) => unread(m.ts)));
  const index = match ? messages.findIndex((m) => m.ts === match) : initial;
  return (
    <LegendList
      ref={listRef}
      data={messages}
      keyExtractor={(m) => m.ts}
      renderItem={({ item }) => renderRow(item)}
      extraData={renderRow}
      estimatedItemSize={110}
      initialScrollAtEnd={index < 0}
      {...(index >= 0 ? { initialScrollIndex: { index } } : {})}
      maintainScrollAtEnd
      style={{ flex: 1, minHeight: 0 }}
    />
  );
}
export function Editor({
  hasFiles,
  avatars,
  editorRef,
  value,
  disabled,
  placeholder,
  change,
  send,
}) {
  const [cursor, setCursor] = useState(value.length);
  return (
    <SlackMentionContext.Provider value={true}>
      <ComposerPromptEditorTiptap
        slackAvatars={avatars}
        editorRef={editorRef}
        value={value}
        cursor={Math.min(value.length, cursor)}
        richTextEnabled
        contextRecords={EMPTY_COMPOSER_CONTEXT_RECORDS}
        skills={[]}
        disabled={disabled}
        ariaLabel={placeholder}
        placeholder={placeholder}
        onPaste={() => {}}
        onChange={(text, position, expanded) => {
          setCursor(position);
          change(text, expanded);
        }}
        onCommandKeyDown={(key, event, list) => {
          if (
            key !== "Enter" ||
            event.shiftKey ||
            event.isComposing ||
            (list && !event.metaKey && !event.ctrlKey)
          )
            return false;
          if (!disabled && (hasFiles || value.trim())) send();
          return true;
        }}
      />
    </SlackMentionContext.Provider>
  );
}

export function Picker({ label, open, onOpenChange, children }) {
  useLayoutEffect(() => {
    if (!open) return;
    openPickers++;
    return () => {
      openPickers--;
      queueMicrotask(() => {
        if (!overlayOpen()) for (const flush of listeners) flush();
      });
    };
  }, [open]);
  const Icon = icons[label];
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger
        render={<Button type="button" size="icon-sm" variant="ghost" aria-label={label} />}
      >
        <Icon />
      </PopoverTrigger>
      <PopoverPopup side="top" width="md" align="start" padding="compact" aria-label={label}>
        {children}
      </PopoverPopup>
    </Popover>
  );
}
export { resolveThreadActivityTimestamp as activityTime } from "@t3tools/client-runtime/state/thread-sort";
export { RelativeTimeLabel } from "./sidebar/SidebarThreadRow";

import { SnoozeMenuButton } from "./sidebar/SidebarThreadRow";
import { usePrimaryEnvironmentId } from "../state/environments";
import { useClientSettings } from "../hooks/useSettings";
export function Snooze({ schedule, dismiss }) {
  const [open, setOpen] = useState(false);
  const environmentId = usePrimaryEnvironmentId();
  const timestampFormat = useClientSettings((s) => s.timestampFormat);
  return (
    <SnoozeMenuButton
      open={open}
      onOpenChange={setOpen}
      environmentId={environmentId}
      timestampFormat={timestampFormat}
      onSnooze={({ snoozedUntil }) => schedule(Date.parse(snoozedUntil))}
      onDismissWoke={dismiss ?? null}
    />
  );
}

import { Hash, UserRound, MessagesSquare } from "lucide-react";
import { resolveSidebarRowLayout } from "./sidebar/sidebarRowLayout";
import { RelativeTimeLabel as Time } from "./sidebar/SidebarThreadRow";
import { TimelineRowTimestamp as Timestamp } from "./chat/TimelineRowParts";
export function SlackTimestamp({ createdAt }) {
  const format = useClientSettings((s) => s.timestampFormat);
  return <Timestamp createdAt={createdAt} timestampFormat={format} alwaysVisible />;
}
export function ConversationRow({
  name,
  preview,
  content,
  direct,
  avatar,
  muted,
  replyCount,
  settle,
  active,
  read,
  reopen,
  open,
  disabled,
  time,
  status,
  children,
}) {
  const layout = resolveSidebarRowLayout(useClientSettings((s) => s.sidebarRowLayout));
  const Icon = muted ? BellOff : direct ? UserRound : Hash;
  const parts = {
    projectIcon: (!muted && avatar) || <Icon size={14} aria-hidden="true" />,
    projectName: (
      <span className="sl-room" dir="auto">
        {name}
      </span>
    ),
    title: (
      <span className="sl-title" dir="auto">
        {content ?? preview}
      </span>
    ),
    time: <span className="sl-time">{status ?? (time && <Time timestamp={time} />)}</span>,
  };
  const lines = ["top", "middle", "bottom"].map((line) => {
    const tokens = layout[line].filter((t) => parts[t.id]);
    if (line === "bottom" && replyCount) tokens.push({ id: "replies", key: "replies" });
    if (!tokens.length && !layout.keepLines.includes(line)) return null;
    return (
      <span key={line} className="sl-line" data-line={line}>
        {tokens.map((t) => (
          <span className="sl-item" data-part={t.id} data-wrap={t.form === "wrap"} key={t.key}>
            {t.id === "replies" ? (
              <>
                <MessagesSquare size={13} />
                {replyCount} {replyCount === 1 ? "reply" : "replies"}
              </>
            ) : (
              parts[t.id]
            )}
          </span>
        ))}
      </span>
    );
  });
  return (
    <div className="sl-thread" data-active={active} data-read={read}>
      <button
        type="button"
        className="sl-open"
        aria-current={active || undefined}
        aria-label={(muted ? "Muted in T3 · " : "") + name + " · " + preview}
        title={name + " · " + preview}
        disabled={disabled}
        onClick={open}
      >
        {lines}
      </button>
      {children && (
        <div className="sl-row-actions" data-status={!!status}>
          {children}
          {settle && (
            <SharedTooltipTrigger
              side="right"
              label={reopen ? "Un-settle thread" : "Settle thread"}
              render={
                <button
                  type="button"
                  aria-label={reopen ? "Un-settle thread" : "Settle thread"}
                  onClick={settle}
                  className="-mr-1 inline-flex cursor-pointer items-center gap-1 rounded-md bg-transparent px-1.5 text-xs text-muted-foreground hover:text-foreground"
                />
              }
            >
              {reopen ? <Undo2 className="size-3.5" /> : <Check className="size-3.5" />}
              {reopen ? "Reopen" : "Settle"}
            </SharedTooltipTrigger>
          )}
        </div>
      )}
    </div>
  );
}

import { CircleAlert } from "lucide-react";
export function RateNotice({ label }) {
  return (
    <SharedTooltipTrigger
      label={label}
      render={<button type="button" aria-label={label} className="sl-rate" />}
    >
      <CircleAlert size={15} />
    </SharedTooltipTrigger>
  );
}

export function ProfileTrigger({ name, label, children, open }) {
  return (
    <SharedTooltipTrigger
      label={label}
      align="start"
      render={
        <button
          type="button"
          aria-label={name}
          onClick={open ?? ((e) => e.currentTarget.focus())}
        />
      }
    >
      {children}
    </SharedTooltipTrigger>
  );
}

import { registerCommands } from "../shortcuts/dispatcher";
import { TYPE_TO_FOCUS_FLOATING_LAYER_SELECTOR } from "./chat/composerFocusRedirect";
export function useSlackSettle(enabled, settle) {
  const run = useEffectEvent(settle);
  useEffect(() => {
    if (!enabled) return;
    return registerCommands({
      "thread.settle": (event) => {
        if (document.querySelector(TYPE_TO_FOCUS_FLOATING_LAYER_SELECTOR)) return false;
        if (!event.repeat) run();
      },
    });
  }, [enabled]);
}

import { pullRequestEnvironment } from "../state/pullRequests";
import { useOpenChangeRequestLink } from "../lib/openPullRequestLink";
import { useOpenIssueLink } from "../lib/openIssueLink";
import { ISSUES_PANEL_REF } from "../rightPanelStore";
import { useAtomQueryRunner } from "../state/use-atom-query-runner";
import { issueTrackerEnvironment } from "../state/issueTrackers";
import { ensureLocalApi } from "../localApi";
import { toastManager } from "./ui/toast";

export function MessageLinkRouter({ linear, classify, resolveFile }) {
  const router = useRouter();
  const primary = usePrimaryEnvironmentId();
  const github = useClientSettings((s) => s.pullRequestLinksOpenInApp);
  const openPr = useOpenChangeRequestLink();
  const list = useAtomQueryRunner(pullRequestEnvironment.list, { reportFailure: false });
  const activity = useAtomQueryRunner(pullRequestEnvironment.activity, { reportFailure: false });
  const openIssue = useOpenIssueLink(undefined, ISSUES_PANEL_REF);
  const connections = useAtomQueryRunner(issueTrackerEnvironment.connections, {
    reportFailure: false,
  });
  const follow = useEffectEvent(async (event, active) => {
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey
    )
      return;
    const anchor = event.target?.closest?.("a[href]");
    if (!anchor?.closest(".sl-messages,[data-message-id],.chat-markdown")) return;
    const href = anchor.href;
    const kind = classify(href);
    if (!kind) return;
    event.preventDefault();
    event.stopPropagation();
    const external = () =>
      ensureLocalApi()
        .shell.openExternal(href)
        .catch(() =>
          toastManager.add({ type: "error", title: "Couldn’t open the link externally" }),
        );
    const location = router.state.location;
    const environmentId = anchor.closest(".sl-messages")
      ? primary
      : (router.state.matches.at(-1)?.params?.environmentId ?? primary);
    let opened = false;
    try {
      if (kind === "github" && github) {
        const destination = await resolveFile(href, environmentId, list, activity);
        if (!active() || router.state.location !== location) return;
        if (destination) opened = openPr(event, destination, undefined, environmentId ?? undefined);
      }
      if (kind === "linear" && linear && environmentId) {
        const result = await connections({ environmentId, input: {} });
        if (!active() || router.state.location !== location) return;
        if (result._tag === "Success") opened = openIssue(event, href, environmentId, result.value);
      }
    } catch {
      opened = false;
    }
    if (!opened) return void external();
    const id = toastManager.add({
      title: kind === "github" ? "Opened in Pull Requests" : "Opened in Issues",
      timeout: 6500,
      actionProps: {
        children: kind === "github" ? "Open on GitHub" : "Open in Linear",
        onClick: () => {
          toastManager.close(id);
          void external();
        },
      },
    });
  });
  useEffect(() => {
    let revision = 0;
    function click(event) {
      const current = ++revision;
      void follow(event, () => current === revision);
    }
    document.addEventListener("click", click, true);
    return () => {
      revision++;
      document.removeEventListener("click", click, true);
    };
  }, []);
  return null;
}

export function useSlackFind(show) {
  const run = useEffectEvent(show);
  useEffect(
    () =>
      registerCommands(
        {
          "chat.find": (event) => {
            if (event.isComposing || document.querySelector(TYPE_TO_FOCUS_FLOATING_LAYER_SELECTOR))
              return false;
            event.preventDefault();
            event.stopPropagation();
            if (!event.repeat) run();
          },
        },
        { capture: true },
      ),
    [],
  );
}

export { ThreadFindBar } from "./chat/ThreadFindBar";
export { useThreadFindHighlights } from "./chat/threadFindHighlights";
export { findThreadSearchOccurrences } from "@t3tools/shared/threadSearch";

import { resolveIssueLinkTarget } from "@t3tools/client-runtime/issue-links";
import { readProjects } from "../state/entities";
import { issueEnvironment } from "../state/issues";
import { useEnvironmentQuery } from "../state/query";

export function LinearPreview({ url, children }) {
  const environmentId = usePrimaryEnvironmentId();
  const trackers = useEnvironmentQuery(
    environmentId ? issueTrackerEnvironment.connections({ environmentId, input: {} }) : null,
  ).data;
  const target =
    trackers && environmentId
      ? resolveIssueLinkTarget({
          url,
          trackers,
          projects: readProjects().filter((project) => project.environmentId === environmentId),
        })
      : null;
  const issue = useEnvironmentQuery(
    target ? issueEnvironment.detail({ environmentId, input: target.ref }) : null,
  ).data;
  return children(
    issue
      ? {
          heading: issue.displayKey + " · " + issue.title,
          status: issue.state.name,
          assignee:
            issue.assignees.map((person) => person.name || person.login).join(", ") || "Unassigned",
        }
      : null,
  );
}

import { useCommandPaletteStore } from "../commandPaletteStore";
let previewScrolling = false;
let openPickers = 0;
const listeners = new Set<() => void>();
export function overlayOpen() {
  return previewScrolling || openPickers > 0 || useCommandPaletteStore.getState().open;
}
export function onOverlayClose(flush) {
  listeners.add(flush);
  let idle;
  function onScroll(event) {
    if (!event.target?.closest?.("#file-preview-dialog")) return;
    previewScrolling = true;
    clearTimeout(idle);
    idle = setTimeout(() => {
      previewScrolling = false;
      if (!overlayOpen()) flush();
    }, 180);
  }
  document.addEventListener("scroll", onScroll, { capture: true, passive: true });
  const unsubscribe = useCommandPaletteStore.subscribe((next, previous) => {
    if (previous.open && !next.open && !overlayOpen()) flush();
  });
  return () => {
    document.removeEventListener("scroll", onScroll, true);
    clearTimeout(idle);
    previewScrolling = false;
    listeners.delete(flush);
    unsubscribe();
  };
}
